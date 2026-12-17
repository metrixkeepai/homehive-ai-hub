"""AWS-only SQS -> ECS wakeups. Business data and claims stay in PostgreSQL.
Invocation requires reviewed SQS event mapping with ReportBatchItemFailures.
No task, command, network configuration or secret comes from a message.
"""
import hashlib, json, os, re, time
ACCOUNT='093466102726'
REGION='eu-west-2'
PREFIX='mk-aws-stg'
ECS=f'arn:aws:ecs:{REGION}:{ACCOUNT}:'
QUEUES=('mail','connector')
def validate(body, now):
    data=json.loads(body)
    if type(data)!=dict or set(data)!={'slot'} or type(data['slot'])!=int:
        raise ValueError('Unexpected wakeup')
    slot=data['slot']
    if slot%300 or not 0<=now-slot<3300:raise ValueError('Stale or future wakeup')
    return slot

def prepare(records, now, env):
    batches={}
    for rec in records:
        if rec['eventSource']!='aws:sqs' or rec['awsRegion']!=REGION: raise ValueError('Wrong event')
        queue=next((k for k in QUEUES if rec['eventSourceARN']==f'arn:aws:sqs:{REGION}:{ACCOUNT}:{PREFIX}-{k}.fifo'),None)
        if queue is None:raise ValueError('Wrong queue')
        if rec['attributes']['MessageGroupId']!=queue:raise ValueError('Wrong message group')
        slot=validate(rec['body'],now)
        batches.setdefault((queue,slot),[]).append(rec['messageId'])
    result=[]
    for (q,slot),ids in batches.items():
        rev=env[q.upper()+'_TASK']
        if not re.fullmatch(ECS+'task-definition/'+PREFIX+'-'+q+':[1-9][0-9]*',rev):
            raise ValueError('Unapproved task family')
        subnets=env['PUBLIC_SUBNETS'].split(',')
        sg=env[q.upper()+'_SG']
        if len(set(subnets))!=2 or len(subnets)!=2 or not all(re.fullmatch('subnet-[0-9a-f]{17}',s) for s in subnets) or not re.fullmatch('sg-[0-9a-f]{17}',sg):
            raise ValueError('Network configuration')
        token=hashlib.sha256(f'{ACCOUNT}/{REGION}/{q}/{slot}'.encode()).hexdigest()
        result.append((q,ids,dict(cluster=ECS+'cluster/'+PREFIX,taskDefinition=rev,clientToken=token,
            launchType='FARGATE',count=1,startedBy='mk-'+token[:28],
            networkConfiguration={'awsvpcConfiguration':{'assignPublicIp':'ENABLED','subnets':subnets,'securityGroups':[sg]}})))
    return result

def handler(event,context):
    import boto3
    from botocore.config import Config
    if (context.invoked_function_arn!=f'arn:aws:lambda:{REGION}:{ACCOUNT}:function:{PREFIX}-dispatch:live'
        or os.environ['AWS_REGION']!=REGION or os.environ.get('DISPATCH_APPROVED')!='true'):
        raise RuntimeError('Dispatcher not activated')
    batches=prepare(event['Records'],int(time.time()),os.environ)
    if not batches:return {'batchItemFailures':[]}
    ecs=boto3.client('ecs',region_name=REGION,config=Config(retries={'total_max_attempts':1}))
    failed=[]
    for i,(q,ids,params) in enumerate(batches):
        if q=='connector' and os.environ.get('INTERNAL_API_READY')!='true':
            raise RuntimeError('Connector routing unverified')
        # Never change token after ambiguity. FIFO stops at first failure.
        result=ecs.run_task(**params)
        tasks=result.get('tasks',[])
        if result.get('failures') or len(tasks)!=1:
            failed=[{'itemIdentifier':mid} for _,rest,_ in batches[i:] for mid in rest]
            break
        task=tasks[0]
        if task['taskDefinitionArn']!=params['taskDefinition'] or task['clusterArn']!=params['cluster']:
            raise RuntimeError('Unexpected task response')
        print(json.dumps({'acceptedTask':task['taskArn'],'records':len(ids),'queue':q}))
    return {'batchItemFailures':failed}

def enqueue_due(sqs, queue, due_at):
    """Call after a committed outbox write or due-time sweep, never before it."""
    if queue not in QUEUES or type(due_at)!=int or due_at<0: raise ValueError('Invalid event')
    # Round up. Delay delivery to the next slot via the producer clock,
    # never wake early and consume an idempotency token before work arrives.
    slot=((due_at+299)//300)*300
    now=int(time.time())
    if not 0<=now-slot<300: raise ValueError('Sweep must use current slot')
    return sqs.send_message(
        QueueUrl=f'https://sqs.{REGION}.amazonaws.com/{ACCOUNT}/{PREFIX}-{queue}.fifo',
        MessageBody=json.dumps({'slot':slot}),MessageGroupId=queue,
        MessageDeduplicationId=f'{queue}-{slot}')

def sweep(conn, sqs):
    # Require a dedicated read-only transaction. A failed send is picked up
    # again by the next sweep because only a worker can claim or finish work.
    try:
        with conn.cursor() as cur:
            cur.execute('SET TRANSACTION READ ONLY')
            cur.execute("SELECT current_user, current_database(), current_setting('TimeZone')")
            if tuple(cur.fetchone())!=('mk_dispatch','matrixkeep','UTC'):
                raise RuntimeError('Wrong database identity')
            cur.execute('SELECT queue, slot FROM mk_worker.ready_queues()')
            rows=cur.fetchall()
    finally:
        conn.rollback()
    now=int(time.time())
    if (len(rows)>len(QUEUES) or len({q for q,_ in rows})!=len(rows)
        or any(q not in QUEUES or type(slot)!=int or slot!=now-now%300 for q,slot in rows)):
        raise ValueError('Invalid dispatch batch')
    sent=[]
    errors=[]
    for queue,slot in rows:
        try:
            sent.append(enqueue_due(sqs,queue,slot)['MessageId'])
        except Exception:
            # Never resend an ambiguous write here. Independent queues can
            # still progress, and a future sweep uses the same per-slot key.
            errors.append(queue)
    if errors:
        raise RuntimeError('Unconfirmed wakeup for '+','.join(errors))
    return sent
