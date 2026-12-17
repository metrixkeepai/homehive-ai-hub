"""Verify the encrypted build on the owner's Mac. Emit no layer contents or secrets."""
import collections, errno, stat, sys, os, tarfile, tempfile, zipfile, shutil, re
from pathlib import Path
from cryptography.exceptions import InvalidTag
sys.path.insert(0,str(Path(__file__).resolve().parent))
from oci_export import parse,stream_hash,require,raw,NAMES
from retained import audit,unpack
from seal import unseal, fingerprint, serialization

EXPECTED={
    'rest':('bin/postgrest','48ad171a84e1b63cd5e85534128e5bd26604be355808ff932f4d106c8f01fcf4'),
    'auth':('usr/local/bin/auth','097296f00038c5c48e3e8b38f59cec3680c28fdf5f6dab359d8d96992938791e')}
PIN='75a77bc42efe8839128b2602ecd56695bc07078d92952c8e96a56747162aa153'


STAGE='initialise'
def stage(value):
    global STAGE
    STAGE=value

def stopped(exc):
    # Never output exception text, paths, inputs, frame data or caller-supplied names.
    reason='check-failed'
    if isinstance(exc,InvalidTag):reason='authentication-tag'
    elif isinstance(exc,zipfile.BadZipFile):reason='invalid-zip-or-crc'
    elif isinstance(exc,tarfile.TarError):reason='invalid-tar'
    elif isinstance(exc,OSError):
        reason={errno.ENOSPC:'insufficient-space',errno.EACCES:'access-denied',
                errno.ENOENT:'missing-file',errno.EPERM:'permission',errno.EXDEV:'cross-device'
                }.get(exc.errno,'io-error')
    trace=exc.__traceback__
    checks=[]
    while trace:
        file=Path(trace.tb_frame.f_code.co_filename).name
        if file in ('owner_verify.py','retained.py','seal.py','oci_export.py','assemble_review.py'):
            checks.append(file+'@'+str(trace.tb_lineno))
        trace=trace.tb_next
    return dict(status='STOPPED',stage=STAGE,reason=reason,checks=checks,
                approval=False,published=False)

def summary(scan,cdx):
    require(scan['SchemaVersion']==2 and cdx['bomFormat']=='CycloneDX')
    findings=[v for r in scan['Results'] for v in r.get('Vulnerabilities',[])]
    fields=dict(components=len(cdx['components']),
        packages=sum(len(r.get('Packages',[])) for r in scan['Results']),
        severity=dict(collections.Counter(v['Severity'] for v in findings)),
        blocking=[[v['VulnerabilityID'],v['PkgName'],v['InstalledVersion'],v.get('FixedVersion')]
                  for v in findings if v['Severity'] not in ('MEDIUM','LOW')])
    require(fields['components']>0 and fields['packages']>0)
    return fields

def reconcile(images,expected,read):
    stage('inventory.names')
    require(sorted(images)==sorted(expected)==NAMES)
    for name in NAMES:
        row=images[name]
        stage(name+'.fields')
        require(set(row)=={'manifest','config','scan','sbom'})
        stage(name+'.scan-summary')
        full=dict(row,**summary(read(name+'.json'),read(name+'.cdx.json')))
        require(set(full)==set(expected[name]))
        for field in full:
            stage(name+'.'+field)
            require(raw(full[field])==raw(expected[name][field]))

def binary(layout,name):
    stage(name+".layer-list")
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
        stage(name+'.layer-decompression')
        with tarfile.open(blob,mode='r|gz') as tf:
            for entry in tf:
                stage(name+".layer-path")
                path=Path(entry.name)
                require(not path.is_absolute() and '..' not in path.parts)
                if path in marks:
                    found=None
                if path in prefixes[:-1]:
                    require(entry.isdir())
                if path==prefixes[-1]:
                    stage(name+'.binary-entry')
                    require(entry.isfile() and not entry.issparse() and 0<entry.size<256*1024**2
                            and entry.mode&0o111 and current is None)
                    with tf.extractfile(entry) as src:
                        current=stream_hash(src)[7:]
        if current is not None:
            found=current
    stage(name+'.binary-presence')
    require(found is not None)
    stage(name+'.binary-sha256')
    require(found==expected)
    return found

def receipt(archive,metadata):
    stage("tar-and-oci-validation")
    report=audit(archive,metadata['revision'],metadata['run'],metadata['tar'],True)
    stage('tar.second-pass')
    with tempfile.TemporaryDirectory(dir=archive.parent) as tmp,archive.open('rb') as f:
        unpack(f,Path(tmp))
        reconcile(report['images'],metadata['images'],lambda n:parse((Path(tmp)/'mk-evidence'/n).read_bytes()))
        hashes={n:binary(Path(tmp)/'mk-evidence-oci'/n,n) for n in EXPECTED}
    return dict(revision=metadata['revision'],run=metadata['run'],tar=metadata['tar'],
                verifiedImages=len(report['images']),verifiedBinaries=hashes,
                approval=False,published=False)

def inspect(source,metadata,key):
    stage("key.fingerprint")
    require(fingerprint(serialization.load_pem_private_key(key,password=None).public_key()).hex()==PIN)
    with tempfile.TemporaryDirectory(dir=Path.home()) as directory:
        folder=Path(directory)
        sealed=folder/'matrixkeep.sealed'
        if source.suffix=='.zip':
            stage('zip.sha256')
            with source.open('rb') as f:
                require(stream_hash(f)==metadata['zip'])
            stage('zip.members')
            with zipfile.ZipFile(source) as z:
                require(z.namelist()==[sealed.name] and z.getinfo(sealed.name).file_size<16*1024**3)
                stage('zip.decompression')
                with z.open(sealed.name) as src,sealed.open('xb') as dst:
                    shutil.copyfileobj(src,dst)
        else:
            sealed=source
        archive=folder/'review.tar'
        stage('sealed.sha256')
        with sealed.open('rb') as f:
            require(stream_hash(f)=='sha256:'+metadata['sealed'])
        stage('sealed.key-and-authenticated-decryption')
        unseal(sealed,archive,key,metadata['sealed'])
        return receipt(archive,metadata)

if __name__=='__main__':
    os.umask(0o077)
    sys.path.insert(0,str(Path(__file__).resolve().parent))
    try:
        stage("arguments")
        path,record=sys.argv[1:]
        stage("key.permissions")
        pem=Path.home()/'.matrixkeep-release-20261217'/'unwrap.pem'
        require(not pem.is_symlink() and pem.stat().st_mode&0o077==0)
        require(stat.S_ISREG(pem.stat().st_mode) and pem.stat().st_uid==os.getuid())
        key=pem.read_bytes()
        stage('pinned-release-record')
        meta=parse(Path(record).read_bytes())
        require(meta['ownerPublicKeySHA256']==PIN and meta['approved'] is False and meta['published'] is False)
        print(raw(inspect(Path(path),meta,key)).decode())
    except Exception as exc:
        sys.exit(raw(stopped(exc)).decode())
