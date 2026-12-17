"""Validation only. Run exclusively on an owner's Mac from a pinned detached checkout."""
from pathlib import Path
import sys,os,tempfile,subprocess,socket,ssl,stat,time,json,hashlib
sys.path.insert(0,str(Path(__file__).resolve().parent))
import one_use
from transfer_check import receive,record,parse,check,extract,provenance
from cryptography import x509
from cryptography.hazmat.primitives import hashes,serialization
from cryptography.hazmat.primitives.asymmetric import ec
from datetime import datetime,timezone,timedelta
REPO='metrixkeepai/homehive-ai-hub'
REQUEST='deploy/aws-components/release/validation-request.json'

def tls(tmp):
    key=ec.generate_private_key(ec.SECP256R1())
    name=x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME,'MatrixKeep one-use validation')])
    now=datetime.now(timezone.utc)
    cert=(x509.CertificateBuilder().subject_name(name).issuer_name(name)
          .public_key(key.public_key()).serial_number(x509.random_serial_number())
          .not_valid_before(now-timedelta(minutes=1)).not_valid_after(now+timedelta(minutes=30))
          .sign(key,hashes.SHA256()))
    ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.minimum_version=ssl.TLSVersion.TLSv1_3
    with tempfile.NamedTemporaryFile(dir=tmp) as f:
        f.write(key.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,
                                  serialization.NoEncryption())+cert.public_bytes(serialization.Encoding.PEM))
        f.flush()
        ctx.load_cert_chain(f.name)
    return ctx,cert.fingerprint(hashes.SHA256()).hex()

def private():
    path=Path.home()/'.matrixkeep-release-20261217'/'unwrap.pem'
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        st=os.fstat(f.fileno())
        check(stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and st.st_mode&0o077==0
              and st.st_nlink==1 and st.st_size<16384)
        return f.read()

def api(path):
    return subprocess.check_output(['gh','api','--hostname','github.com','repos/'+REPO+'/'+path],
                                   stderr=subprocess.DEVNULL)

def trusted_request(sha,base,cfg,path=REQUEST):
    # Only a single new data file may differ from the independently pinned commit.
    c=parse(api('commits/'+sha))
    parent,=c['parents']
    change,=c['files']
    check(c['sha']==sha and parent['sha']==base and change['filename']==path and change['status']=='added')
    import base64
    item=parse(api('contents/'+path+'?ref='+sha))
    check(item['type']=='file' and item['sha']==change['sha'] and item['size']<512)
    check(parse(base64.b64decode(item['content']))==cfg)

def send(conn,base,cfg,tmp,sealed):
    data=receive(conn)
    challenge=parse(data)
    check(json.dumps(challenge,sort_keys=True).encode()==data)
    bundle=tmp/'bundle.json'
    bundle.write_bytes(receive(conn))
    sha,run=challenge['source'],challenge['publisher_run']
    one_use.valid(challenge,one_use.binding(record(),sha,run))
    trusted_request(sha,base,cfg)
    check(not one_use.APPROVED_PUBLISHERS)
    one_use.APPROVED_PUBLISHERS[sha,run]=340979120
    try:
        packet=one_use.wrap_after_authentication(record(),sha,run,challenge,bundle,private,sealed)
        conn.sendall(packet)
    finally:
        one_use.APPROVED_PUBLISHERS.clear()
    print('One encrypted response sent. Check the validation job at https://github.com/'+REPO+'/actions/runs/'+run)

def main(base):
    check(sys.platform=='darwin' and subprocess.check_output(['git','rev-parse','HEAD']).decode().strip()==base)
    m=parse(record())
    source=Path.home()/'Downloads'/('sealed-oci-'+m['revision']+'-1.zip')
    with tempfile.TemporaryDirectory(dir=Path.home()) as temp, socket.socket() as listener:
        tmp=Path(temp)
        proof=tmp/'proof.zip'
        proof.write_bytes(api('actions/artifacts/17074819595/zip'))
        provenance(proof)
        sealed=tmp/'matrixkeep.sealed'
        extract(source,sealed,m)
        ctx,pin=tls(tmp)
        cfg=dict(certificate=pin)
        listener.bind(('127.0.0.1',49443))
        listener.listen(1)
        listener.settimeout(1200)
        print('Public request for the independent operator only',json.dumps(cfg,sort_keys=True),flush=True)
        client,_=listener.accept()
        with client:
            client.settimeout(90)
            with ctx.wrap_socket(client,server_side=True) as conn:
                send(conn,base,cfg,tmp,sealed)

if __name__=='__main__':
    os.umask(0o077)
    try:
        main(*sys.argv[1:])
    except Exception:
        sys.exit('STOP. Verify protected run, review, TLS, validity and local inputs. No publication.')
