"""Local build evidence only. Do not invoke a registry or use an identity token."""
import os
from pathlib import Path
from oci_export import parse, require, stream_hash, raw, NAMES
from owner_verify import binary, EXPECTED, PIN, summary

def record(root, verified):
    index=parse((root/'mk-evidence/oci-index.json').read_bytes())
    require(verified['revision']==os.environ['GITHUB_SHA']==index['revision'])
    require(verified['run']==os.environ['GITHUB_RUN_ID'])
    require(index['reviewOnly'] is True and index['published'] is False)
    require(verified['images']==index['images'] and sorted(index['images'])==NAMES)
    with (root/'matrixkeep.sealed').open('rb') as f:
        sealed=stream_hash(f)
    def read(path):
        return parse((root/'mk-evidence'/path).read_bytes())
    images={n:dict(i,**summary(read(n+'.json'),read(n+'.cdx.json'))) for n,i in index['images'].items()}
    binaries={n:binary(root/'mk-evidence-oci'/n,n) for n in EXPECTED}
    return dict(run=verified['run'],revision=verified['revision'],tar=verified['archiveHash'],
                sealed=sealed[7:],images=images,verifiedBinaries=binaries,ownerPublicKeySHA256=PIN,
                attempt=os.environ['GITHUB_RUN_ATTEMPT'],scanStep=os.environ['SCAN_RESULT'],
                approved=False,published=False,repository=os.environ['GITHUB_REPOSITORY'])

if __name__=='__main__':
    import sys
    root=Path(os.environ['RUNNER_TEMP'])
    data=record(root,parse(Path(sys.argv[1]).read_bytes()))
    with (root/'mk-evidence/build-record.json').open('xb') as f:
        f.write(raw(data))
