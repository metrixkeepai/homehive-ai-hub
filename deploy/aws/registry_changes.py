"""Preview permission-only stack updates under mk-preview. No execute API here."""
import json,sys,os,re,tempfile
from pathlib import Path
from datetime import datetime,timezone,timedelta
from registry_window import (ACCOUNT,REGION,ROLE,require,hashof,private_plan,original,template,verify_changes,
    DIGEST,utc,unique)
from first_plan import command,BASE,STACK,operator,role,Stop
from executor_policy import iam

def change_scope(change_id):
    # IAM filters on ChangeSetName. Only a validated, version-bound name can be used for a write.
    prefix=f'arn:aws:cloudformation:{REGION}:{ACCOUNT}:changeSet/'
    pattern=re.escape(prefix)+r'((?:open|close)-registry-'+DIGEST[:12]+r'-[0-9]{14})/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
    match=re.fullmatch(pattern,change_id)
    require(match,'Change ARN scope')
    return {'aws:RequestedRegion':REGION,'cloudformation:ChangeSetName':[match[1],change_id]}

def named_request(call, arn, stack_id):
    # Names can be reused. Refuse any resolution other than the previously validated ID.
    require(re.fullmatch(re.escape(f'arn:aws:cloudformation:{REGION}:{ACCOUNT}:stack/{STACK}/')+
                         r'[a-f0-9-]{36}',stack_id),'Wrong stack ARN')
    name = change_scope(arn)['cloudformation:ChangeSetName'][0]
    args = ['--stack-name',stack_id,'--change-set-name',name]
    cs = call('cloudformation','describe-change-set',*args)
    require(cs['ChangeSetId']==arn and cs['ChangeSetName']==name and cs['StackId']==stack_id
            and cs['StackName']==STACK and cs['Status']=='CREATE_COMPLETE'
            and cs['ExecutionStatus']=='AVAILABLE' and not cs.get('RoleARN')
            and not cs.get('IncludeNestedStacks') and not cs.get('NextToken'),'Name binding failed')
    return args

def change_authority(stack_id,change_id,until):
    # Render a separate temporary Identity Center grant only after validating the live preview.
    require(re.fullmatch(re.escape(f'arn:aws:cloudformation:{REGION}:{ACCOUNT}:stack/{STACK}/')+r'[0-9a-f-]{36}',stack_id),'Stack ARN scope')
    region={'StringEquals':{'aws:RequestedRegion':REGION}}
    via={'StringEquals':{'aws:CalledViaFirst':'cloudformation.amazonaws.com'}}
    def allow(actions,scope,condition):
        return dict(Effect='Allow',Action=actions.split(),Resource=scope,
            Condition={**condition,'DateLessThan':{'aws:CurrentTime':until}})
    return dict(Version='2012-10-17',Statement=[
        allow('cloudformation:DescribeChangeSet cloudformation:DescribeStacks cloudformation:GetTemplate',stack_id,region),
        allow('cloudformation:ExecuteChangeSet',stack_id,{'StringEquals':change_scope(change_id)}),
        allow('iam:GetRole iam:GetRolePolicy iam:ListRolePolicies iam:ListAttachedRolePolicies iam:ListRoleTags iam:PutRolePolicy',
            iam+'role/'+ROLE,via),
        allow('iam:GetPolicy iam:GetPolicyVersion iam:ListPolicyVersions iam:ListPolicyTags iam:CreatePolicyVersion iam:SetDefaultPolicyVersion iam:DeletePolicyVersion',
            iam+'policy/mk-aws-stg-plan-boundary',via)])

def validate(cs,body,stack_id,start,restore):
    target=original() if restore else template(start)
    verify_changes(cs,body,target,stack_id)
    name=('close-' if restore else 'open-')+'registry-'+DIGEST[:12]+'-'+re.sub('[^0-9]','',start)
    require(cs['ChangeSetName']==name and re.fullmatch(
        f'arn:aws:cloudformation:{REGION}:{ACCOUNT}:changeSet/{name}/[0-9a-f-]{{36}}',cs['ChangeSetId']),'Change set identity')
    require({p['ParameterKey']:p['ParameterValue'] for p in cs['Parameters']}==
        {'OperatorArn':operator,'AlertEmail':'aws-matrixkeep-staging@scalivora.com'},'Parameters')
    return cs['ChangeSetId']

def preview(restore):
    os.umask(0o077)
    home=Path.home()
    if not restore:private_plan(home)
    env=dict(PATH=os.environ['PATH'],HOME=str(home),AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',AWS_EC2_METADATA_DISABLED='true')
    def aws(*args):
        return json.loads(command(['aws',*args,'--profile','mk-preview','--region',REGION,'--no-cli-pager','--output','json'],env,BASE) or '{}')
    require(role(aws('sts','get-caller-identity'))==operator,'Operator')
    def cf(*args):return aws('cloudformation',*args,'--stack-name',STACK)
    def get(*args):
        obj=cf('get-template','--template-stage','Original',*args)['TemplateBody']
        return json.loads(obj,object_pairs_hook=unique) if isinstance(obj,str) else obj
    stacks=cf('describe-stacks')['Stacks']
    require(len(stacks)==1 and not stacks[0].get('RoleARN') and stacks[0]['StackStatus'] in ('CREATE_COMPLETE','UPDATE_COMPLETE')
        and stacks[0]['StackId'].startswith(f'arn:aws:cloudformation:{REGION}:{ACCOUNT}:stack/{STACK}/')
        and {p['ParameterKey']:p['ParameterValue'] for p in stacks[0]['Parameters']}==
        {'OperatorArn':operator,'AlertEmail':'aws-matrixkeep-staging@scalivora.com'},'Stack')
    active=get()
    now=datetime.now(timezone.utc)
    if restore:
        start=active['Resources']['PlanBoundary']['Properties']['PolicyDocument']['Statement'][-1]['Condition']['DateGreaterThanEquals']['aws:CurrentTime']
        require(active==template(start),'Unexpected active template')
        target=original()
    else:
        require(active==original(),'Unexpected stack changes')
        start=utc(now)
        target=template(start)
    name=('close-' if restore else 'open-')+'registry-'+DIGEST[:12]+'-'+re.sub('[^0-9]','',start)
    folder=Path(tempfile.mkdtemp(prefix='.mk-change-',dir=home))
    src=folder/'template.json'
    src.write_text(json.dumps(target,separators=(',',':')))
    res=cf('create-change-set','--change-set-name',name,'--change-set-type','UPDATE','--client-token',name,
        '--capabilities','CAPABILITY_NAMED_IAM','--template-body','file://'+str(src),'--parameters',
        'ParameterKey=OperatorArn,ParameterValue='+operator,'ParameterKey=AlertEmail,ParameterValue=aws-matrixkeep-staging@scalivora.com')
    args=['--change-set-name',res['Id']]
    cf('wait','change-set-create-complete',*args)
    cs=cf('describe-change-set',*args)
    change=validate(cs,get(*args),stacks[0]['StackId'],start,restore)
    require(change==res['Id'],'Returned ID')
    until=utc(now+timedelta(hours=1))
    grant=change_authority(cs['StackId'],change,until)
    (folder/'authority.json').write_text(json.dumps(grant,indent=2))
    review=dict(change=change,account=ACCOUNT,region=REGION,changes=['PlanBoundary.PolicyDocument','DeployRole.Policies'],
        restore=restore,executed=False,templateSHA256=hashof(src.read_bytes()),expires=until,planSHA256=DIGEST)
    (folder/'change.json').write_text(json.dumps(review,indent=2))
    print(folder)
    print(json.dumps(review,indent=2))
if __name__=='__main__':
    if sys.argv[1:] not in (['--preview'],['--restore-preview']):sys.exit('Preview mode required')
    try:preview(sys.argv[1]=='--restore-preview')
    except Stop as e:sys.exit('Stopped at '+e.payload['stage']+'. Inspect change sets before retrying.')
    except Exception:sys.exit('Change set checks failed. Do not execute.')
