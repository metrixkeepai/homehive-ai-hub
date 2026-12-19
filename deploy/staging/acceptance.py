"""Run from the approved /32 after Approval C. Keep QA evidence outside Git."""
from pathlib import Path
import json,sys,subprocess
from registry import HERE,need,NAMES,sha
sys.path.insert(0,str(HERE.parent/'aws-components/acceptance'))
import collect
def main(run,receipt,out):
    d=collect.read_json(run/'release.json')
    raw=receipt.read_bytes()
    report=json.loads(raw)
    need(d['commit']==report['source'] and d['images']==report['digests'] and sorted(d['images'])==NAMES and d['receiptSHA256']==sha(raw),'publication mismatch')
    need(report['phase'] in ('accept','verify'),'wrong deployment phase')
    subprocess.run([sys.executable,'-B',str(Path(collect.__file__)),str(out),'--run',str(run)],check=True)
    summary=json.loads((out/'summary.json').read_bytes())
    need(summary['live'] and summary['counts'].get('PASS')==763,'requires full acceptance or separately reviewed applicability')
    print('Mandatory inventory complete. Owner review of security, performance and DR evidence required.')
if __name__=='__main__':main(*map(Path,sys.argv[1:]))
