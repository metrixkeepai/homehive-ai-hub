"""Materialise the blocked live register without mutating the pinned source inventory."""
import csv,json,sys
from pathlib import Path
d=Path(__file__).resolve().parent
baseline=json.loads((d/'baseline.json').read_text())
rows=list(csv.DictReader((d/'parity.csv').open()))
if len(rows)!=763 or len({r['Feature ID'] for r in rows})!=763:
    raise ValueError('Reconcile changed source inventory before release')
out=csv.writer(sys.stdout,lineterminator='\n')
out.writerow(['ID','Source','Promotion','GCP evidence','AWS reference','Case','Status','Live evidence','Blocker','Defect','Remediation','Retest'])
for r in rows:
    out.writerow([r['Feature ID'],baseline['source'],baseline['promotion'],r['Evidence'],
        'deploy/aws/overlay.py + '+r['Feature name'],r['Review targets']+' / '+r['Feature name'],
        'BLOCKED','','No authenticated AWS target or live comparison','','',''])
