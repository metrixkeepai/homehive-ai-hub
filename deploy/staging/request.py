"""Validate a single change request before any stage can obtain credentials."""
import json,os,re,subprocess,sys
from pathlib import Path
from registry import HERE,need,retained,sha,PIN
from roles import REF
PATH='deploy/staging/request.json'
def check():
    e=os.environ
    need(e['GITHUB_REPOSITORY']=='metrixkeepai/homehive-ai-hub' and e['GITHUB_REPOSITORY_ID']=='1414320559'
      and e['GITHUB_REPOSITORY_OWNER_ID']=='340979120' and e['GITHUB_ACTOR_ID']=='96831922'
      and e['GITHUB_RUN_ATTEMPT']=='1' and e['GITHUB_EVENT_NAME']=='push' and e['GITHUB_REF']==REF,'independent protected push required')
    event=json.loads(Path(e['GITHUB_EVENT_PATH']).read_bytes())
    need(event['repository']['private'] is True and not event['forced'] and event['after']==e['GITHUB_SHA'],'repository or push')
    git=lambda *args:subprocess.check_output(['git',*args],text=True).strip()
    need(git('rev-parse','HEAD')==e['GITHUB_SHA'] and git('show','-s','--format=%P','HEAD')==event['before']
      and git('diff','--name-only','HEAD^','HEAD')==PATH,'single request required')
    req=json.loads((HERE/'request.json').read_bytes())
    need(req['base']==event['before'] and req['record']==PIN and req['phase'] in ['prepare','serve','accept','verify','migrate'],'request binding')
    repair=req['phase']=='prepare' and req.get('rest') is None
    if not repair:
        need(re.fullmatch('sha256:[0-9a-f]{64}',req['rest']) and re.fullmatch('[a-f0-9]{40}',req['receiptSource']) and re.fullmatch('[1-9][0-9]{7,14}',str(req['receiptRun'])),'signed repair digest')
    with open(e['GITHUB_OUTPUT'],'a') as out:print('repair='+str(repair).lower(),file=out)
    retained()
    with open(e['GITHUB_OUTPUT'],'a') as out:print('phase='+req['phase'],file=out)
if __name__=='__main__':check()
