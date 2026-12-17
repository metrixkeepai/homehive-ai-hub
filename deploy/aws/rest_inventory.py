"""Inventory a PostgREST image stream without extracting untrusted paths."""
import hashlib, json, sys, tarfile
from pathlib import Path

def inventory(stream):
    items=[]
    with tarfile.open(fileobj=stream,mode='r|*') as fs:
        for m in fs:
            if not m.isfile() or not m.mode & 0o111: continue
            digest=hashlib.sha256()
            with fs.extractfile(m) as f:
                for chunk in iter(lambda:f.read(1048576),b''):digest.update(chunk)
            items.append(dict(type='file',name=m.name,hashes=[{'alg':'SHA-256','content':digest.hexdigest()}]))
    if sum(Path(x['name']).name=='postgrest' for x in items)!=1:
        raise ValueError('PostgREST executable could not be identified uniquely')
    return dict(bomFormat='CycloneDX',specVersion='1.5',version=1,components=items,
                compositions=[dict(aggregate='incomplete')])
if __name__=='__main__':
    bom=inventory(sys.stdin.buffer)
    (Path(sys.argv[1])/'rest-executables.cdx.json').write_text(json.dumps(bom))
