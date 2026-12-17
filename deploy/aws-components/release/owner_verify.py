"""Verify the encrypted build on the owner's Mac. Emit no layer contents or secrets."""
import sys, os, tarfile, tempfile, zipfile, shutil, re
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from oci_export import parse,stream_hash,require,raw,NAMES
from retained import audit,unpack
from seal import unseal, fingerprint, serialization

EXPECTED={
    'rest':('bin/postgrest','48ad171a84e1b63cd5e85534128e5bd26604be355808ff932f4d106c8f01fcf4'),
    'auth':('usr/local/bin/auth','097296f00038c5c48e3e8b38f59cec3680c28fdf5f6dab359d8d96992938791e')}
PIN='75a77bc42efe8839128b2602ecd56695bc07078d92952c8e96a56747162aa153'

def binary(layout,name):
    filename,expected=EXPECTED[name]
    parts=Path(filename).parts
    prefixes=[Path(*parts[:i]) for i in range(1,len(parts)+1)]
    marks={p.parent/('.wh.'+p.name) for p in prefixes}
    marks.update(p.parent/'.wh..wh..opq' for p in prefixes)
    found=None
    for layer in parse((layout/'manifest.json').read_bytes())['layers']:
        require(re.fullmatch('sha256:[0-9a-f]{64}',layer['digest']))
        blob=layout/'blobs/sha256'/layer['digest'][7:]
        current=None
        with tarfile.open(blob,mode='r|gz') as tf:
            for entry in tf:
                path=Path(entry.name)
                require(not path.is_absolute() and '..' not in path.parts)
                if path in marks:
                    found=None
                if path in prefixes[:-1]:
                    require(entry.isdir())
                if path==prefixes[-1]:
                    require(entry.isfile() and not entry.issparse() and 0<entry.size<256*1024**2
                            and entry.mode&0o111 and current is None)
                    with tf.extractfile(entry) as src:
                        current=stream_hash(src)[7:]
        if current is not None:
            found=current
    require(found==expected)
    return found

def receipt(archive,metadata):
    report=audit(archive,metadata['revision'],metadata['run'],metadata['tar'],True)
    require(report['images']==metadata['images'] and sorted(report['images'])==NAMES)
    with tempfile.TemporaryDirectory(dir=archive.parent) as tmp,archive.open('rb') as f:
        unpack(f,Path(tmp))
        hashes={n:binary(Path(tmp)/'mk-evidence-oci'/n,n) for n in EXPECTED}
    return dict(revision=metadata['revision'],run=metadata['run'],tar=metadata['tar'],
                verifiedImages=len(report['images']),verifiedBinaries=hashes,
                approval=False,published=False)

def inspect(source,metadata,key):
    require(fingerprint(serialization.load_pem_private_key(key,password=None).public_key()).hex()==PIN)
    with tempfile.TemporaryDirectory(dir=Path.home()) as directory:
        folder=Path(directory)
        sealed=folder/'matrixkeep.sealed'
        if source.suffix=='.zip':
            with source.open('rb') as f:
                require(stream_hash(f)==metadata['zip'])
            with zipfile.ZipFile(source) as z:
                require(z.namelist()==[sealed.name] and z.getinfo(sealed.name).file_size<16*1024**3)
                with z.open(sealed.name) as src,sealed.open('xb') as dst:
                    shutil.copyfileobj(src,dst)
        else:
            sealed=source
        archive=folder/'review.tar'
        unseal(sealed,archive,key,metadata['sealed'])
        return receipt(archive,metadata)

if __name__=='__main__':
    os.umask(0o077)
    sys.path.insert(0,str(Path(__file__).resolve().parent))
    try:
        path,record=sys.argv[1:]
        pem=Path.home()/'.matrixkeep-release-20261217'/'unwrap.pem'
        require(not pem.is_symlink() and pem.stat().st_mode&0o077==0)
        print(raw(inspect(Path(path),parse(Path(record).read_bytes()),pem.read_bytes())).decode())
    except Exception:
        sys.exit('STOP. Local archive, key permissions, space, hashes or binary verification failed. No publication.')
