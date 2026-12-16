"""Revalidate the owner preview. Default operation is read-only."""
import os,sys,subprocess,json,re,hashlib
from preview import ACCOUNT,REGION,STACK,SHA,TEMPLATE,verify
from executor_policy import cs,operator,stack,name
def require(ok,msg):
    if not ok:raise SystemExit(msg)
def validate(identity,desc,body,status):
    require(identity.get('Account')==ACCOUNT and re.fullmatch(
        f'arn:aws:sts::{ACCOUNT}:assumed-role/AWSReservedSSO_MatrixKeepBootstrapExecutor_[a-f0-9]{{16}}/[^/]+',identity.get('Arn','')),'Executor mismatch')
    require(hashlib.sha256(TEMPLATE.read_bytes()).hexdigest()==SHA,'Template checksum mismatch')
    template=json.loads(TEMPLATE.read_bytes())
    require((json.loads(body) if isinstance(body,str) else body)==template,'Remote template mismatch')
    require(desc['ChangeSetId']==cs and desc['ChangeSetName']==name and desc['StackName']==STACK and
            desc['StackId']==status['StackId'] and status['StackStatus']=='REVIEW_IN_PROGRESS'
            and not status.get('RoleARN') and not desc.get('IncludeNestedStacks')
            and desc.get('Capabilities')==['CAPABILITY_NAMED_IAM']
            and not desc.get('NotificationARNs') and not desc.get('Tags')
            and not desc.get('RollbackConfiguration',{}).get('RollbackTriggers')
            and not desc.get('OnStackFailure','ROLLBACK')=='DELETE','Unexpected change set or stack state')
    return verify(desc,template['Resources'],operator)
def main():
    require(sys.argv[1:] in ([],['--execute'],['--status']),'Use no args, --execute or --status')
    require(not any(k.startswith('AWS_ENDPOINT_URL') or k in ('AWS_ACCESS_KEY_ID','AWS_SECRET_ACCESS_KEY','AWS_SESSION_TOKEN','AWS_CA_BUNDLE') for k in os.environ),'Use a clean SSO terminal')
    os.environ['AWS_IGNORE_CONFIGURED_ENDPOINT_URLS']='true'
    def aws(*args):
        return json.loads(subprocess.check_output(['aws','--profile','mk-bootstrap','--region',REGION,'--no-cli-pager','--output','json',*args]) or '{}')
    def cf(*args):return aws('cloudformation',*args,'--stack-name',STACK)
    def check():
        who=aws('sts','get-caller-identity')
        require(who['Account']==ACCOUNT and re.fullmatch(f'arn:aws:sts::{ACCOUNT}:assumed-role/AWSReservedSSO_MatrixKeepBootstrapExecutor_[a-f0-9]{{16}}/[^/]+',who['Arn']),'Wrong SSO session')
        status=cf('describe-stacks')['Stacks'][0]
        require(status['StackId'].startswith(stack[:-1]),'Wrong stack')
        if sys.argv[1:]==['--status']:
            states={x['LogicalResourceId']:x['ResourceStatus'] for x in cf('list-stack-resources')['StackResourceSummaries']}
            print(json.dumps(dict(stack=status['StackStatus'],resources=states),indent=2))
            require(status['StackStatus']=='CREATE_COMPLETE' and set(states)==set(json.loads(TEMPLATE.read_bytes())['Resources']) and set(states.values())=={'CREATE_COMPLETE'},'Incomplete bootstrap')
            return
        desc=cf('describe-change-set','--change-set-name',cs)
        body=cf('get-template','--change-set-name',cs,'--template-stage','Original')['TemplateBody']
        additions=validate(who,desc,body,status)
        print(json.dumps(dict(account=ACCOUNT,region=REGION,changeSet=cs,templateSHA256=SHA,additions=additions),indent=2))
    check()
    if sys.argv[1:]==['--execute']:
        phrase='APPROVE '+ACCOUNT+' '+name
        require(sys.stdin.isatty() and input('After separate owner approval enter '+phrase+' > ')==phrase,'Cancelled')
        check()
        cf('execute-change-set','--change-set-name',cs,'--client-request-token','mk-'+SHA[:32])
        print('Execution submitted. Verify with --status before removing the temporary assignment.')
if __name__=='__main__':main()
