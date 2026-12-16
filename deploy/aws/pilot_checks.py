"""Validate the bootstrap status exported by the unchanged owner executor."""
import hashlib,json,sys
from pathlib import Path
from preview import TEMPLATE,SHA
def unique(pairs):
    d=dict(pairs)
    if len(d)!=len(pairs):raise ValueError('Duplicate field')
    return d
def validate_status(raw):
    doc=json.loads(raw,object_pairs_hook=unique)
    if hashlib.sha256(TEMPLATE.read_bytes()).hexdigest()!=SHA:raise ValueError('Unreviewed template')
    expected={k:'CREATE_COMPLETE' for k in json.loads(TEMPLATE.read_bytes())['Resources']}
    if len(expected)!=14 or doc!={'stack':'CREATE_COMPLETE','resources':expected}:
        raise ValueError('Incomplete or unexpected bootstrap status')
    return {'source':'owner status only','count':len(expected),'statusSHA256':hashlib.sha256(raw).hexdigest(),'templateSHA256':SHA}
if __name__=='__main__':print(json.dumps(validate_status(Path(sys.argv[1]).read_bytes()),indent=2))
