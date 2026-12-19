"""Run the reviewed migrant once, or verify running service digests. No SQL shell or production credentials."""
from registry import ACCOUNT,REGION,REGISTRY,aws,identity,need,HERE
import json,sys,os,time,re,subprocess
from datetime import datetime,timezone
CLUSTER='mk-aws-stg'
ROOT=f'arn:aws:ecs:{REGION}:{ACCOUNT}:'
def ecs(op,*args):return aws('ecs',op,'--cluster',CLUSTER,*args)
def migrate(req,d):
    identity('migrate')
    db,=aws('rds','describe-db-instances','--db-instance-identifier',CLUSTER+'-db')['DBInstances']
    need(db['DBInstanceStatus']=='available' and db['StorageEncrypted'] and not db['PubliclyAccessible'] and db['Engine']=='postgres' and db['EngineVersion'].startswith('17.'),'private PostgreSQL')
    snap,=aws('rds','describe-db-snapshots','--db-snapshot-identifier',req['snapshot'])['DBSnapshots']
    age=time.time()-datetime.fromisoformat(snap['SnapshotCreateTime'].replace('Z','+00:00')).timestamp()
    need(snap['DBInstanceIdentifier']==db['DBInstanceIdentifier'] and snap['Status']=='available' and snap['Encrypted'] and 0<=age<86400,'fresh snapshot')
    arn=req['migrationTask']
    need(re.fullmatch(ROOT+'task-definition/mk-aws-stg-migrate:[0-9]+',arn),'task ARN')
    task=aws('ecs','describe-task-definition','--task-definition',arn)['taskDefinition']
    c,=task['containerDefinitions']
    need(c['image']==REGISTRY+'/mk-aws-stg/migrate@'+d['digests']['migrate'] and c['name']=='migrate' and not c.get('command') and not c.get('entryPoint'),'migrator binding')
    need({x['name']:x['value'] for x in c['environment']}=={'APP_ENV':'staging','AWS_DB_HOST':db['Endpoint']['Address']},'target')
    sec,=c['secrets']
    need(sec['name']=='DATABASE_MIGRATION_URL' and sec['valueFrom'].startswith(f'arn:aws:secretsmanager:{REGION}:{ACCOUNT}:secret:/mk-aws-stg/migrate-'),'secret scope')
    vpc=db['DBSubnetGroup']['VpcId']
    subs=aws('ec2','describe-subnets','--subnet-ids',*req['subnets'])['Subnets']
    group,=aws('ec2','describe-security-groups','--group-ids',req['jobsGroup'])['SecurityGroups']
    need(group['GroupName']=='mk-aws-stg-jobs' and group['VpcId']==vpc and len(subs)==2 and all(x['VpcId']==vpc for x in subs),'migration network')
    net=dict(awsvpcConfiguration=dict(subnets=req['subnets'],securityGroups=[req['jobsGroup']],assignPublicIp='ENABLED'))
    reply=ecs('run-task','--task-definition',arn,'--network-configuration',json.dumps(net),'--launch-type','FARGATE','--client-token',d['source'])
    need(not reply['failures'],'migration dispatch')
    job,=reply['tasks']
    for _ in range(80):
        row,=ecs('describe-tasks','--tasks',job['taskArn'])['tasks']
        if row['lastStatus']=='STOPPED':
            container,=row['containers']
            need(container['exitCode']==0 and container['imageDigest']==d['digests']['migrate'],'migration task failed')
            print('Migration task exited successfully',job['taskArn'],'Independent schema and tenant checks still required')
            return
        time.sleep(8)
    raise ValueError('Migration status uncertain. Inspect task before retry.')
def verify(req,d):
    identity('verify')
    for service,names in [('web',{'web','auth','rest','gateway'}),('storage',{'storage','files'})]:
        name=CLUSTER+'-'+service
        for _ in range(60):
            srv,=ecs('describe-services','--services',name)['services']
            if srv['desiredCount']==srv['runningCount']==1 and len(srv['deployments'])==1 and srv['deployments'][0].get('rolloutState')=='COMPLETED':break
            time.sleep(10)
        else:raise ValueError('service not stable '+name)
        tid,=ecs('list-tasks','--service-name',name)['taskArns']
        task,=ecs('describe-tasks','--tasks',tid)['tasks']
        need(task['taskDefinitionArn']==srv['taskDefinition'] and {x['name']:x.get('imageDigest') for x in task['containers']}=={n:d['digests'][n] for n in names},'task digest mismatch')
        need(len(srv['loadBalancers'])==2,'target groups')
        for entry in srv['loadBalancers']:
            targets=aws('elbv2','describe-target-health','--target-group-arn',entry['targetGroupArn'])['TargetHealthDescriptions']
            need(targets and all(t['TargetHealth']['State']=='healthy' for t in targets),'unhealthy targets')
    for job in ('mail','tick','connector','review','retention'):
        s=aws('scheduler','get-schedule','--group-name',CLUSTER,'--name',CLUSTER+'-'+job)
        need(s['State']==('ENABLED' if req['phase'] in ('accept','verify') else 'DISABLED'),'schedule mismatch')
    print('ECS service, digest, target and schedule checks passed. Application acceptance is separate.')
if __name__=='__main__':
    request=json.loads((HERE/'request.json').read_bytes())
    report=json.loads(open('publication.json').read())
    need(report['source']==os.environ['GITHUB_SHA'] and report['run']==os.environ['GITHUB_RUN_ID'] and report['phase']==request['phase'],'review binding')
    (migrate if request['phase']=='migrate' else verify)(request,report)
