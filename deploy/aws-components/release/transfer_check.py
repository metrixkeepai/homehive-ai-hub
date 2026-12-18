"""Release 50335977929. Validation only. No registry or AWS operations."""
from pathlib import Path
import sys, os, time, socket, ssl, hashlib, json, zipfile, tempfile, shutil, stat, ipaddress, re
sys.path.insert(0,str(Path(__file__).resolve().parent))
from one_use import Recipient, binding, valid, RECORD, ENV, FLOW, REF
from seal import MAGIC, Cipher, algorithms, modes, transfer, check
from owner_verify import receipt,stream_hash,parse,raw
from check_decision_50335977929 import verify, RECORD as FILE
from adjudicate_49964001365 import signed, subjects, WORKFLOW
BUILD='79e252c672ed34f357efaa8e60b52f681f31e25d'
EVIDENCE='873fd9a6d022084e4caf0db06c4abae459456fafeef187b52a451a58647aabb8'
from datetime import datetime,timezone

def record():
    data=FILE.read_bytes()
    check(hashlib.sha256(data).hexdigest()==RECORD)
    return data

def provenance(proof,bundle=None,progress=lambda stage:None):
    progress('clearance-signature')
    verify(bundle)
    progress('builder-archive')
    r=parse(record())
    check(hashlib.sha256(proof.read_bytes()).hexdigest()=='9d8700abb09f404f34616333f5b0c34df46561ff22c6e17e05a5898f1fc0615c')
    with tempfile.TemporaryDirectory() as t,zipfile.ZipFile(proof) as z:
        p=Path(t)/'build-record.json'
        sig=p.with_name('builder.sigstore.json')
        for path in [p,sig]:
            path.write_bytes(z.read(path.name))
        progress("builder-signature")
        report=signed(p,WORKFLOW,BUILD,'https://slsa.dev/provenance/v1','--bundle',str(sig))
        progress("builder-subjects")
        b=subjects(report,p.read_bytes(),BUILD,'50335977929','1',r['zip'],EVIDENCE)
        check(b=={k:v for k,v in r.items() if k not in ('zip','artifact')})

def extract(source,dest,m):
    with source.open('rb') as src:
        check(stream_hash(src)==m['zip'])
        src.seek(0)
        with zipfile.ZipFile(src) as z:
            item,=z.infolist()
            check(item.filename=='matrixkeep.sealed' and 454<item.file_size<16*1024**3)
            with z.open(item) as inner,dest.open('xb') as out:
                shutil.copyfileobj(inner,out,1024*1024)
    with dest.open('rb') as f:
        check(stream_hash(f)=='sha256:'+m['sealed'])

def validate(sealed,key,m,verified_dir=None):
    # Only consume plaintext after authenticating the complete GCM envelope.
    with tempfile.TemporaryDirectory(dir=sealed.parent) as tmp,sealed.open('rb') as f:
        check(stream_hash(f)=='sha256:'+m['sealed'])
        f.seek(0)
        h=f.read(len(MAGIC)+32+384+12)
        check(h.startswith(MAGIC+bytes.fromhex(m['ownerPublicKeySHA256'])))
        end=f.seek(-16,2)
        ctx=Cipher(algorithms.AES(key),modes.GCM(h[-12:],f.read(16))).decryptor()
        ctx.authenticate_additional_data(h)
        f.seek(len(h))
        tar=Path(tmp)/'review.tar'
        with tar.open('xb') as dst:
            transfer(f,dst,ctx,end-len(h))
        result=receipt(tar,m)
        check(result==dict(verifiedImages=10,verifiedBinaries=m['verifiedBinaries'],approval=False,
            published=False,run=m['run'],revision=m['revision'],tar=m['tar']))
        if verified_dir is not None:
            from retained import unpack
            with tar.open("rb") as src:
                unpack(src,verified_dir)
        return result

def readexact(sock,length):
    check(0<length<=262144)
    data=bytearray()
    while len(data)<length:
        part=sock.recv(length-len(data))
        check(part)
        data.extend(part)
    return bytes(data)

def frame(sock,b):
    check(0<len(b)<=262144)
    sock.sendall(len(b).to_bytes(4,'big')+b)

def receive(sock):
    return readexact(sock,int.from_bytes(readexact(sock,4),'big'))

def connect(host,port,cert,local=False):
    check(1024<=port<=65535 and re.fullmatch('[a-f0-9]{64}',cert))
    ip=ipaddress.ip_address(host)
    check((ip.is_global and not ip.is_multicast and ip.version==4) or (local and ip.is_loopback))
    ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version=ssl.TLSVersion.TLSv1_3
    # Single ephemeral certificate pin replaces CA trust. Send nothing before pin match.
    ctx.check_hostname=False
    ctx.verify_mode=ssl.CERT_NONE
    conn=ctx.wrap_socket(socket.create_connection((str(ip),port),timeout=90))
    if hashlib.sha256(conn.getpeercert(binary_form=True)).hexdigest()!=cert:
        conn.close()
        raise ValueError('TLS pin')
    return conn

def response(r,conn,bundle):
    frame(conn,json.dumps(r.challenge,sort_keys=True).encode())
    frame(conn,bundle)
    return r.consume(readexact(conn,384))

def runner(folder):
    check(os.environ['GITHUB_RUN_ATTEMPT']=='1' and os.environ['GITHUB_REF']==REF)
    check(os.environ['GITHUB_REPOSITORY_ID']=='1414320559' and os.environ['RUNNER_ENVIRONMENT']=='github-hosted')
    check(os.environ['GITHUB_ACTOR_ID']=='96831922')
    check(os.environ['GITHUB_WORKFLOW_REF']==FLOW+'@'+REF)
    sha,run=os.environ['GITHUB_SHA'],os.environ['GITHUB_RUN_ID']
    cfg=parse((Path(__file__).parent/'validation-request.json').read_bytes())
    from outbound import REQUEST,read_response
    check(cfg==REQUEST)
    token=os.environ.pop('MK_READER')
    check(token.startswith('github_pat_'))
    m=parse(record())
    provenance(folder/'proof.zip')
    sealed=folder/'matrixkeep.sealed'
    extract(folder/'encrypted.zip',sealed,m)
    r=Recipient(record(),sha,run)
    tmp=folder/'challenge.tmp'
    tmp.write_text(json.dumps(r.challenge,sort_keys=True))
    tmp.rename(folder/'recipient.json')
    while not (folder/'proof.ready').exists():
        check(time.time()<r.challenge['expires']-60)
        time.sleep(1)
    key=r.consume(read_response(run,r.challenge,token))
    del token
    try:
        result=validate(sealed,key,m)
    finally:
        del key
    verify()
    (folder/'done.tmp').write_bytes(raw(result))
    (folder/'done.tmp').rename(folder/'validated.json')

if __name__=='__main__':
    os.umask(0o077)
    try:
        runner(Path(sys.argv[1]))
    except Exception:
        sys.exit('Handoff stopped. No publication.')
