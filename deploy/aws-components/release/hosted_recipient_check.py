"""Run the real isolated entry point up to its proof barrier, without OIDC or a reader."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

sys.path.insert(0,str(Path(__file__).resolve().parent))
from exact_runner import OP, REF, PUBLISH_FLOW, PUBLICATION, record, check
from one_use import binding, valid
from outbound import PUB_PATH


def smoke(folder):
    check(not (folder/'proof.ready').exists())
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp)/'release'
        shutil.copytree(Path(__file__).resolve().parent, src)
        # Preserve the package layout and pinned evidence checks for this isolated copy.
        for sub in ('aws','aws-components/security'):
            origin = Path(__file__).resolve().parents[2]/sub
            dest = Path(tmp)/'deploy'/sub
            shutil.copytree(origin,dest)
        package=Path(tmp)/'deploy/aws-components/release'
        src.rename(package)
        request=package/Path(PUB_PATH).name
        if not request.exists():
            request.write_text(json.dumps(PUBLICATION))
        run,sha=os.environ['GITHUB_RUN_ID'],os.environ['GITHUB_SHA']
        env={k:os.environ[k] for k in ('PATH','HOME','RUNNER_TEMP','GH_TOKEN','GITHUB_RUN_ID',
             'GITHUB_SHA','GITHUB_WORKFLOW_REF','GITHUB_REF','GITHUB_REPOSITORY_ID','RUNNER_ENVIRONMENT')}
        # Test identity only. The checks job has read permissions and no protected environment.
        env.update(GITHUB_ACTOR_ID=str(OP),GITHUB_RUN_ATTEMPT='1',MK_READER='invalid-test-token')
        check(env['GITHUB_WORKFLOW_REF']==PUBLISH_FLOW+'@'+REF)
        child=subprocess.Popen([sys.executable,'-IB',str(package/'exact_runner.py'),str(folder)],
             env=env,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            deadline=time.monotonic()+180
            while not (folder/'recipient.json').exists():
                if child.poll() is not None or time.monotonic()>deadline:
                    status=folder/'status'
                    raise RuntimeError(status.read_text() if status.exists() else 'entry-point failure')
                time.sleep(.2)
            body=(folder/'recipient.json').read_bytes()
            c=json.loads(body)
            check(body==json.dumps(c,sort_keys=True).encode())
            valid(c,binding(record(),sha,run,PUBLISH_FLOW))
            check(not (folder/'proof.ready').exists() and not (folder/'publication.json').exists())
            print('PASS exact_runner.py -IB created canonical recipient.json for 10 retained images at the proof barrier')
        finally:
            if child.poll() is None:
                child.terminate()
            child.wait(timeout=10)


if __name__=='__main__':
    os.umask(0o077)
    smoke(Path(sys.argv[1]))
