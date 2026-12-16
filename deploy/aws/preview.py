"""Owner-run CREATE preview only. Requires Python 3.9+ and AWS CLI v2 with SSO."""
import hashlib,json,os,re,subprocess,sys
from pathlib import Path
ACCOUNT='093466102726'
REGION='eu-west-2'
STACK='mk-aws-stg-bootstrap'
SHA='aa5fcdf0918a0739a0f71e27bf5198c2fe200b3d32c398e43ada7f97c8ef348d'
TEMPLATE=Path(__file__).resolve().with_name('bootstrap-review.json')
def role(who):
    m=re.fullmatch(r'arn:aws:sts::093466102726:assumed-role/(AWSReservedSSO_MatrixKeepStagingOperator_[a-f0-9]{16})/[^/]+',who.get('Arn',''))
    if who.get('Account')!=ACCOUNT or not m:raise ValueError('Wrong staging operator')
    return f'arn:aws:iam::{ACCOUNT}:role/aws-reserved/sso.amazonaws.com/{REGION}/'+m[1]
def verify(cs,expected,operator):
    if (cs.get('Status')!='CREATE_COMPLETE' or cs.get('ExecutionStatus')!='AVAILABLE'
        or not cs.get('StackId','').startswith(f'arn:aws:cloudformation:{REGION}:{ACCOUNT}:stack/{STACK}/')
        or cs.get('RoleARN') or cs.get('NextToken')
        or dict((p['ParameterKey'],p['ParameterValue']) for p in cs['Parameters'])!=
           {'OperatorArn':operator,'AlertEmail':'aws-matrixkeep-staging@scalivora.com'}):
        raise ValueError('Unexpected stack, status, parameters or execution role')
    changes=[x['ResourceChange'] for x in cs['Changes']]
    if (len(changes)!=len(expected) or any(x['Action']!='Add' for x in changes)
        or {x['LogicalResourceId']:x['ResourceType'] for x in changes}!={k:v['Type'] for k,v in expected.items()}):
        raise ValueError('Unexpected additions, updates, replacements or removals')
    return sorted((x['LogicalResourceId'],x['ResourceType']) for x in changes)
def main():
    if sys.argv[1:] not in ([],['--verify']):raise SystemExit('Only --verify accepted')
    if any(k.startswith('AWS_ENDPOINT_URL') or k in ('AWS_ACCESS_KEY_ID','AWS_SECRET_ACCESS_KEY','AWS_SESSION_TOKEN','AWS_CA_BUNDLE') for k in os.environ):
        raise SystemExit('Use a clean SSO terminal')
    if hashlib.sha256(TEMPLATE.read_bytes()).hexdigest()!=SHA:raise ValueError('Template checksum mismatch')
    template=json.loads(TEMPLATE.read_bytes())
    os.environ['AWS_IGNORE_CONFIGURED_ENDPOINT_URLS']='true'
    def aws(*args):
        raw=subprocess.check_output(['aws','--profile','mk-preview','--region',REGION,'--output','json','--no-cli-pager',*args])
        return json.loads(raw or '{}')
    operator=role(aws('sts','get-caller-identity'))
    name='preview-'+SHA[:16]
    target=['--stack-name',STACK,'--change-set-name',name]
    if len(sys.argv)==1:
        aws('cloudformation','create-change-set',*target,'--change-set-type','CREATE',
            '--template-body','file://'+str(TEMPLATE),'--capabilities','CAPABILITY_NAMED_IAM',
            '--parameters','ParameterKey=OperatorArn,ParameterValue='+operator,
            '--client-token',name)
        aws('cloudformation','wait','change-set-create-complete',*target)
    cs=aws('cloudformation','describe-change-set',*target)
    additions=verify(cs,template['Resources'],operator)
    body=aws('cloudformation','get-template',*target,'--template-stage','Original')['TemplateBody']
    if (json.loads(body) if isinstance(body,str) else body)!=template:raise ValueError('Remote template differs')
    print(json.dumps(dict(account=ACCOUNT,region=REGION,operator=operator,templateSHA256=SHA,
          changeSet=cs['ChangeSetId'],execution=cs['ExecutionStatus'],additions=additions),indent=2))
if __name__=='__main__':main()
