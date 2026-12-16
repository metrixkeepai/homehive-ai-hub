"""Disposable loopback-only test for applying an offline saved plan. No real credentials."""
import json
from registry_window import NAMES,TAGS,ACCOUNT,REGION,require
def handle(handler):
    action=handler.headers['X-Amz-Target'].split('.')[-1]
    require('Credential=deploy/' in handler.headers['Authorization'],'Wrong provider session')
    msg=json.loads(handler.rfile.read(int(handler.headers['Content-Length'])))
    rows=handler.server.repos
    if action=='CreateRepository':
        n=msg['repositoryName']
        require(n in NAMES and n not in rows and msg['imageTagMutability']=='IMMUTABLE'
            and msg['encryptionConfiguration']['encryptionType']=='AES256'
            and msg['imageScanningConfiguration']['scanOnPush'] is True
            and {i['Key']:i['Value'] for i in msg['tags']}==TAGS,'Bad create')
        row={k:v for k,v in msg.items() if k!='tags'}
        row.update(registryId=ACCOUNT,repositoryArn=f'arn:aws:ecr:{REGION}:{ACCOUNT}:repository/{n}',
                   repositoryUri=f'{ACCOUNT}.dkr.ecr.{REGION}.amazonaws.com/{n}',createdAt=1797408000)
        rows[n]=row
        out=dict(repository=row)
    elif action=='DescribeRepositories':out=dict(repositories=[rows[n] for n in msg['repositoryNames']])
    elif action=='ListTagsForResource':out=dict(tags=[dict(Key=k,Value=v) for k,v in TAGS.items()])
    else:raise AssertionError(action)
    handler.send(json.dumps(out).encode(),kind='application/x-amz-json-1.1')
