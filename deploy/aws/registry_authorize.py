"""Execute only a previously reviewed permissions change pinned by full ARN, with a separate temporary SSO assignment."""
import json,os,sys,tempfile,re,configparser
from datetime import datetime,timezone,timedelta
from pathlib import Path
from registry_changes import (validate,ACCOUNT,REGION,STACK,BASE,operator,command,Stop,unique,template,
    original,utc,private_plan,named_request)
from locked_registry import state_config
from registry_gate import require

def activate(arn, before_write):
    pattern=f'arn:aws:cloudformation:{REGION}:{ACCOUNT}:changeSet/(open|close)-registry-[0-9a-f]{{12}}-([0-9]{{14}})/[0-9a-f-]{{36}}'
    match=re.fullmatch(pattern,arn)
    require(match,'Invalid change ARN')
    restore=match[1]=='close'
    when=datetime.strptime(match[2],'%Y%m%d%H%M%S').replace(tzinfo=timezone.utc)
    start=utc(when)
    home=Path.home()
    if not restore:private_plan(home)
    with tempfile.TemporaryDirectory(dir='/tmp') as folder:
        cfg=Path(state_config(home,Path(folder)))
        content=configparser.RawConfigParser()
        content.read(cfg)
        content['profile mk-state']['sso_role_name']='MatrixKeepRegistryWindow'
        with cfg.open('w') as f:content.write(f)
        env=dict(PATH=os.environ['PATH'],HOME=str(home),AWS_CONFIG_FILE=str(cfg),AWS_MAX_ATTEMPTS="1",AWS_SHARED_CREDENTIALS_FILE=os.devnull,
                 AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true',AWS_EC2_METADATA_DISABLED='true')
        def aws(*args):
            return json.loads(command(['aws',*args,'--profile','mk-state','--region',REGION,'--output','json','--no-cli-pager'],env,BASE) or '{}')
        def cf(*args):return aws('cloudformation',*args,'--stack-name',STACK)
        def body(*args):
            b=cf('get-template','--template-stage','Original',*args)['TemplateBody']
            return json.loads(b,object_pairs_hook=unique) if isinstance(b,str) else b
        def identity():
            who=aws('sts','get-caller-identity')
            require(who['Account']==ACCOUNT and re.fullmatch(f'arn:aws:sts::{ACCOUNT}:assumed-role/AWSReservedSSO_MatrixKeepRegistryWindow_[0-9a-f]{{16}}/matrixkeep-operator',who['Arn']),'Operator')
        old,new=(template(start),original()) if restore else (original(),template(start))
        identity()
        s=cf('describe-stacks')['Stacks'][0]
        require(s['StackStatus'] in ('CREATE_COMPLETE','UPDATE_COMPLETE') and not s.get('RoleARN')
                and s['StackId'].startswith(f'arn:aws:cloudformation:{REGION}:{ACCOUNT}:stack/{STACK}/') and body()==old,'Stack')
        args=['--change-set-name',arn]
        cs=cf('describe-change-set',*args)
        require(validate(cs,body(*args),s['StackId'],start,restore)==arn,'Mismatch')
        phrase='RESTORE PLAN ONLY' if restore else 'OPEN REGISTRY WINDOW'
        require(input('Type '+phrase+' to execute '+arn+' : ')==phrase,'Cancelled')
        identity()
        if not restore:require(when<=datetime.now(timezone.utc)<when+timedelta(minutes=30),'Window expired')
        # Reconcile again after human review. The owner must keep a single writer.
        before_write()
        require(body()==old and validate(cf('describe-change-set',*args),body(*args),s['StackId'],start,restore)==arn,
                'Changed during review')
        named=named_request(aws,arn,s['StackId'])
        if not restore:require(when<=datetime.now(timezone.utc)<when+timedelta(minutes=30),'Window expired')
        aws('cloudformation','execute-change-set',*named,'--client-request-token','mk-'+arn.split('/')[-1])
        cf('wait','stack-update-complete')
        final=cf('describe-stacks')['Stacks'][0]
        require(final['StackId']==s['StackId'] and final['StackStatus']=='UPDATE_COMPLETE' and body()==new,'Verify stack')
        print(json.dumps(dict(stack=STACK,restore=restore,templateVerified=True,change=arn)))
if __name__=='__main__':
    sys.exit('Use the guarded owner recovery launcher.')
