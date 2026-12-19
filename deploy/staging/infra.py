"""Only the exact versioned binary shown for review may be applied."""
import ipaddress,json,os,re,subprocess,sys,tempfile
from decimal import Decimal as D
from pathlib import Path
from registry import HERE,ACCOUNT,REGION,aws,need,identity,sha,NAMES,PIN
from roles import BUCKET,KEY
sys.path.insert(0,str(HERE.parent/'aws-components/planning'))
from review_plan import assess
HOST='aws-staging.matrixkeep.com'
TOPIC=f'arn:aws:sns:{REGION}:{ACCOUNT}:mk-aws-stg-alerts'
TF=HERE.parent/'aws'
def money(costs):
    quote=json.loads((HERE.parent/'aws-components/planning/london-50489148315.json').read_bytes(),parse_float=D)
    bases=quote['forecast90Seconds']['costs']
    need(set(costs)==set(bases)|{'tax','integration','overlap','recovery','ci'},'incomplete monthly estimate')
    amount=D(0)
    for k,v in costs.items():
        n=D(str(v))
        need(n.is_finite() and n>=0,'invalid estimate')
        amount+=max(n,D(str(bases.get(k,0))))
    return amount
def variables(req,digests):
    seconds=req['workerSeconds']
    need(type(seconds) is int and seconds>=60,'worker time')
    model=D('123.22')+(20865*seconds-5241*90)*D('0.02175')/3600+744*D('0.00402')+D('1.10')
    rate=money(req['monthlyUSD'])
    total=max(model,rate).quantize(D('0.01'),rounding='ROUND_CEILING')
    need(total*D('1.10')<=150,'monthly ceiling exceeded')
    cidr=ipaddress.IPv4Network(req['tester'])
    need(cidr.prefixlen==32 and cidr.network_address.is_global and not cidr.network_address.is_multicast,'tester')
    cert=req['certificate']
    need(re.fullmatch('arn:aws:acm:eu-west-2:093466102726:certificate/[a-f0-9-]{36}',cert),'certificate')
    phase=req['phase']
    need(phase in ('prepare','serve','accept') and sorted(digests)==NAMES,'phase or digest map')
    if phase!='prepare':
        need(re.fullmatch('[a-f0-9]{64}',req['migrationEvidence']),'verified DB ledger required')
    if phase=='accept':
        need(re.fullmatch('[a-f0-9]{64}',req['approvalC']),'DNS approval required')
    return dict(approved=True,account=ACCOUNT,certificate=cert,alarm_topic=TOPIC,tester_ipv4=str(cidr),worker_seconds=seconds,
      reviewed_monthly_usd=float(total),pilot_clock=False,continuous_stage=phase,digests=digests,
      accepted_jobs=['mail','connector','tick','retention','review'] if phase=='accept' else [])
def state():
    need(aws('s3api','get-bucket-versioning','--bucket',BUCKET)['Status']=='Enabled','versioning')
    head=aws('s3api','head-object','--bucket',BUCKET,'--key',KEY,'--expected-bucket-owner',ACCOUNT)
    need(head['ServerSideEncryption']=='AES256' and head.get('VersionId') not in (None,'null',''),'encrypted state')
    return head['VersionId']
def guard(plan,receipt,vars):
    need(plan['terraform_version']=='1.12.2' and plan['applyable'] and plan['complete'] and not plan['errored']
         and not plan.get('resource_drift') and not plan.get('deferred_changes') and not plan.get('action_invocations'),'drift')
    for k,v in vars.items():
        actual=plan['variables'][k]['value']
        need((sorted(actual)==sorted(v) if k=='accepted_jobs' else actual==v),'input '+k)
    changes={}
    for row in plan['resource_changes']:
        if row['mode']=='data':continue
        c=row['change']
        name=row['address']
        need(not row.get('previous_address') and not c.get('importing') and not row.get('deposed'),'state movement')
        if c['actions']==['no-op']:continue
        changes[name]=c['actions']
        obj=c['after']
        if name=='aws_db_instance.db':
            need(obj['allocated_storage']==20 and obj['instance_class']=='db.t4g.micro' and obj['storage_type']=='gp3' and not obj.get('multi_az') and not obj.get('max_allocated_storage'),'RDS capacity')
        if vars['continuous_stage']=='prepare':continue
        need(name.startswith(('aws_ecs_service.app[','aws_ecs_task_definition.task[','aws_scheduler_schedule.job[','aws_lb_listener_rule.callback[')),'scope '+name)
        if name.startswith('aws_ecs_task_definition.'):
            need(c['actions']==['create','delete'] and obj['family'] in ('mk-aws-stg-web','mk-aws-stg-storage'),'task replacement')
        elif name.startswith('aws_ecs_service.'):
            need(c['actions']==['update'] and obj['desired_count']==1 and obj['deployment_circuit_breaker'][0]['rollback'],'service')
        elif name.startswith('aws_scheduler'):
            need(c['actions']==['update'] and obj['state']==('ENABLED' if vars['continuous_stage']=='accept' else 'DISABLED'),'schedule')
        else:need(vars['continuous_stage']=='accept' and c['actions']==['create'] and name in ('aws_lb_listener_rule.callback["stripe"]','aws_lb_listener_rule.callback["nango"]'),'callback')
    if vars['continuous_stage']=='prepare':
        result=assess(plan,receipt,receipt['approvalHash'])
        need(result['actions']=={'create':129,'no-op':10},'initial scope')
    return changes
def tf(*args):
    return subprocess.check_output(['terraform',*args],cwd=TF,stderr=subprocess.DEVNULL)
def output(k,v):
    need('\n' not in v and '\r' not in v,'multiline output')
    with open(os.environ['GITHUB_OUTPUT'],'a') as out:print(k+'='+v,file=out)
def run(mode):
    need(mode in ('plan','apply'),'mode')
    identity(mode)
    req=json.loads((HERE/'request.json').read_bytes())
    raw=Path('publication.json').read_bytes()
    d=json.loads(raw)
    need(d['source']==os.environ['GITHUB_SHA'] and d['candidate']==PIN and d['run']==os.environ['GITHUB_RUN_ID'] and d['phase']==req['phase'],'publication')
    vars=variables(req,d['digests'])
    need(state()==req['stateVersion'],'state changed')
    key='matrixkeep/aws-staging/reviews/'+d['run']+'.tfplan'
    tf('init','-input=false','-lockfile=readonly','-no-color')
    with tempfile.TemporaryDirectory() as tmp:
        file=Path(tmp)/'staging.tfplan'
        if mode=='plan':
            cert=aws('acm','describe-certificate','--certificate-arn',vars['certificate'])['Certificate']
            need(cert['Status']=='ISSUED' and HOST in cert['SubjectAlternativeNames'],'ACM')
            subs=aws('sns','list-subscriptions-by-topic','--topic-arn',TOPIC)['Subscriptions']
            need(any(x['SubscriptionArn'].startswith(TOPIC+':') and x['Endpoint']=='aws-matrixkeep-staging@scalivora.com' for x in subs),'SNS unconfirmed')
            inputs=Path(tmp)/'vars.json'
            inputs.write_text(json.dumps(vars))
            tf('plan','-input=false','-lock=true','-lock-timeout=60s','-no-color','-var-file='+str(inputs),'-out='+str(file))
        else:
            aws('s3api','get-object','--bucket',BUCKET,'--key',key,'--version-id',os.environ['PLAN_VERSION'],str(file))
            need(sha(file.read_bytes())==os.environ['PLAN_SHA'],'plan changed')
        digest=sha(file.read_bytes())
        plan=json.loads(tf('show','-json',str(file)))
        changes=guard(plan,dict(digests=d['digests'],approvalHash='sha256:'+PIN,reportHash='sha256:'+sha(raw)),vars)
        need(sha(file.read_bytes())==digest and state()==req['stateVersion'],'drift after review')
        if mode=='plan':
            resp=aws('s3api','put-object','--bucket',BUCKET,'--key',key,'--body',str(file),'--server-side-encryption','AES256','--if-none-match','*')
            output('version',resp['VersionId'])
            output('digest',digest)
            with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as out:
                print('## Approval B review\n',d['phase'],'\n\nPlan SHA256',digest,'\n\nPublication SHA256',sha(raw),'\n\nPrivate plan',key,resp['VersionId'],'\n\nUSD with reserve',D(str(vars['reviewed_monthly_usd']))*D('1.10'),'\n\n',len(changes),'changes\n\n```json\n',json.dumps(changes,indent=2),'\n```',file=out)
        else:
            tf('apply','-input=false','-lock=true','-lock-timeout=60s','-no-color',str(file))
            print('Applied',digest,'new state version',state())
if __name__=='__main__':run(sys.argv[1])
