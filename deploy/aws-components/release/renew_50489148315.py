"""Mac only. Verify the administrator, archive the retired preview and create ONE unexecuted UPDATE."""
import os, sys, json, subprocess, hashlib, zipfile, tempfile
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import publication_review as p
import publication_packet as packet
import window_50489148315 as old
import administrator_50489148315 as admin
import audit_publication as audit
from preview_50489148315 import BASE,HEAD,RUN,OP,check,out
from check_decision_50335977929 import verify
ADMIN='arn:aws:sts::070786844541:assumed-role/AWSReservedSSO_MatrixKeepStagingAccessAdmin_5e9c8c365b16c4b4/matrixkeep-access-admin'
def now():return p.datetime.now(p.timezone.utc)
def save(folder,name,value):
    with (folder/(name+'.json')).open('xb') as f:f.write(p.raw(value))
def cf(action,*args):
    return p.aws('cloudformation',action,'--stack-name',p.EXACT_STACK,*args)
def template(*args):
    body=cf('get-template','--template-stage','Original',*args)['TemplateBody']
    return p.unpack(body) if isinstance(body,str) else body
def verify_inventory(start,change=None):
    check(p.aws('sts','get-caller-identity')['Arn']==OP,'Unexpected staging session')
    check(old.START+p.timedelta(minutes=5)<=now() and start>=old.START+p.timedelta(minutes=30)
        and start+p.timedelta(minutes=60)<p.EXPIRY and now()<start+p.timedelta(minutes=5),'Window mismatch')
    stack,=cf('describe-stacks')['Stacks']
    check(stack['StackId']==p.EXACT_STACK and stack['StackName']==p.STACK and stack['StackStatus']=='UPDATE_COMPLETE' and not stack.get('RoleARN'),'Stack changed')
    p.params(stack)
    check(template()==p.original(),'Baseline template drift')
    def inventory():
        listing=cf('list-change-sets')
        check(not listing.get('NextToken'),'Incomplete inventory')
        active=set()
        for item in listing['Summaries']:
            arn=item['ChangeSetId']
            if item.get('ExecutionStatus')=='EXECUTE_COMPLETE':
                check(arn not in p.HISTORY and arn not in (change,old.ARN),'Unexpected previous execution')
                continue
            if item['Status']=='DELETE_COMPLETE':
                check(arn!=change,'New preview was removed')
                continue
            check(arn not in active and item['Status']=='CREATE_COMPLETE' and item.get('ExecutionStatus')=='AVAILABLE','Unsettled change set')
            active.add(arn)
        return active
    active=inventory()
    expected={change} if change else set()
    check(active==expected or active==expected|{old.ARN},'Unreviewed pending preview')
    history={}
    for arn in sorted(active):
        t=old.START if arn==old.ARN else start
        label=p.name('open',t,RUN)
        check(p.re.fullmatch(p.re.escape(p.PREFIX+'changeSet/'+label+'/')+p.UUID,arn),'Invalid change ARN')
        cs=cf('describe-change-set','--change-set-name',arn)
        doc=template('--change-set-name',arn)
        p.validate(cs,doc,stack,arn,label,p.window(t,RUN))
        if arn==old.ARN:
            check(p.digest(doc)=='d67654ef2f3525ae2aa16d6aa2f43b7fb6a6a389156326740982d69233879440','Retired preview drift')
            history[arn]=dict(templateSHA256=p.digest(doc),execution=cs['ExecutionStatus'],retired=True)
    check(active==inventory(),'Inventory changed during inspection')
    return history
def admin_check():
    admin.profile='mk-admin'
    check(admin.api('sts','get-caller-identity')['Arn']==ADMIN,'Unexpected mk-admin ARN')
    admin.main('check')
    print('PASS mk-admin exact identity, executor policy and assignment reads. No write permissions tested.',flush=True)
def current():
    check(out('git','rev-parse','--verify',HEAD+'^')==BASE,'Request parent mismatch')
    check(packet.verify_request(BASE,RUN)==HEAD,'Request changed')
    check(p.aws('sts','get-caller-identity')['Arn']==OP,'Unexpected staging identity')
    old.p=p
    old.a=audit
    old.packet=packet
    old.check_packet()
    old.audit(False)
    check(not (old.D/'open-attempt.json').exists(),'Prior opening attempt requires reconciliation')
    old.signcheck()
def main():
    os.umask(0o077)
    for k in list(os.environ):
        if k.startswith('AWS_') or k in ('GH_DEBUG','GH_TOKEN','GITHUB_TOKEN'):del os.environ[k]
    os.environ.update(GH_HOST='github.com',AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',AWS_EC2_METADATA_DISABLED='true',AWS_MAX_ATTEMPTS='1')
    os.chdir(old.ROOT)
    admin_check()
    current()
    start=(now()+p.timedelta(minutes=30)).replace(second=0,microsecond=0)
    history=verify_inventory(start)
    print('Retired preview:', 'verified unexecuted and retained' if history else 'absent from active inventory',flush=True)
    opened=p.window(start,RUN)
    baseline=p.original()
    name=p.name('open',start,RUN)
    folder=Path.home()/('mk-publication-'+RUN+'-'+start.strftime('%Y%m%d%H%M%S'))
    folder.mkdir(mode=0o700)
    report=dict(historicalPreviews=history,stack=p.EXACT_STACK,expectedName=name,change=None,sourceSHA256=p.digest(baseline),
        targetSHA256=p.digest(opened),release=p.RELEASE,run=RUN,session='mk-publish-'+RUN,start=p.utc(start),
        end=p.utc(start+p.timedelta(minutes=30)),authorized=False,request=HEAD,client=BASE,
        restoreName=p.name('restore',start,RUN),path=folder.name,archiveSHA256=p.digest(history))
    for label,doc in [('review',report),('open',opened),('restore',baseline),('preview-history',history)]:save(folder,label,doc)
    print('Private packet:',folder,flush=True)
    check(packet.verify_request(BASE,RUN)==HEAD and now()+p.timedelta(minutes=15)<start,'Request or time changed')
    aws=['aws','--profile','mk-preview','--region',p.REGION,'--no-cli-pager','--output','json','cloudformation']
    data=p.unpack(out(*aws,'create-change-set','--stack-name',p.EXACT_STACK,'--change-set-name',name,
        '--change-set-type','UPDATE','--template-body',(folder/'open.json').as_uri(),
        '--parameters','ParameterKey=OperatorArn,UsePreviousValue=true','ParameterKey=AlertEmail,UsePreviousValue=true',
        '--capabilities','CAPABILITY_NAMED_IAM','--client-token',name))
    arn=data['Id']
    print('Preview ARN:',arn,flush=True)
    save(folder,'preview',data)
    check(data['StackId']==p.EXACT_STACK,'Stack mismatch')
    subprocess.run([*aws,'wait','change-set-create-complete','--stack-name',p.EXACT_STACK,'--change-set-name',arn],check=True,timeout=300)
    check(verify_inventory(start,arn)==history,'Retired evidence changed')
    fresh=start-p.timedelta(minutes=5)
    policy=p.executor_policy('open',RUN,start,arn,fresh,p.EXPIRY)
    result=dict(report,change=arn,executorSHA256=p.digest(policy),freshSessionUTC=p.utc(fresh),restoreBy=p.utc(start+p.timedelta(minutes=60)))
    save(folder,'opening-review',dict(result,executorPolicy=policy))
    save(folder,'opening-executor',policy)
    print(json.dumps(result,indent=2))
    print('STOP. New preview only. No assignment, execution or approval.')
if __name__=='__main__':
    try:main()
    except Exception as e:sys.exit('STOP. Do not retry or approve. '+(str(e) if type(e)==ValueError else type(e).__name__))
