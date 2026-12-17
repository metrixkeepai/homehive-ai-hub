"""Seal review layouts to one owner RSA public key. Never accepts AWS credentials."""
import hashlib, os, sys, tempfile
from pathlib import Path
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa, padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

MAGIC=b'MK-OCI-v1\0'
OAEP=padding.OAEP(mgf=padding.MGF1(hashes.SHA256()),algorithm=hashes.SHA256(),label=MAGIC)
CHUNK=1024*1024

def check(ok):
    if not ok:
        raise ValueError('Invalid release, key or archive')

def fingerprint(pub):
    check(isinstance(pub,rsa.RSAPublicKey) and pub.key_size==3072 and pub.public_numbers().e==65537)
    return hashlib.sha256(pub.public_bytes(serialization.Encoding.DER,
                         serialization.PublicFormat.SubjectPublicKeyInfo)).digest()

def transfer(src,dst,ctx,size):
    check(0<size<16*1024**3)
    while size:
        data=src.read(min(size,CHUNK))
        check(data)
        dst.write(ctx.update(data))
        size-=len(data)
    dst.write(ctx.finalize())

def seal(source,dest,pem,expected):
    check(pem.startswith(b'-----BEGIN PUBLIC KEY-----') and pem.count(b'-----BEGIN')==1)
    pub=serialization.load_pem_public_key(pem)
    identity=fingerprint(pub)
    check(identity.hex()==expected)
    key=os.urandom(32)
    iv=os.urandom(12)
    header=MAGIC+identity+pub.encrypt(key,OAEP)+iv
    ctx=Cipher(algorithms.AES(key),modes.GCM(iv)).encryptor()
    ctx.authenticate_additional_data(header)
    with source.open('rb') as src, dest.open('xb') as dst:
        dst.write(header)
        transfer(src,dst,ctx,source.stat().st_size)
        check(not src.read(1))
        dst.write(ctx.tag)

def unseal(source,dest,pem,expected):
    key=serialization.load_pem_private_key(pem,password=None)
    identity=fingerprint(key.public_key())
    check(not dest.exists() and not dest.is_symlink())
    with source.open('rb') as src,tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        h=hashlib.sha256()
        for chunk in iter(lambda:src.read(CHUNK),b''):
            h.update(chunk)
        check(expected==h.hexdigest())
        src.seek(0)
        header=src.read(len(MAGIC)+32+384+12)
        check(header.startswith(MAGIC+identity))
        secret=key.decrypt(header[-396:-12],OAEP)
        total=src.seek(-16,2)
        tag=src.read(16)
        ctx=Cipher(algorithms.AES(secret),modes.GCM(header[-12:],tag)).decryptor()
        ctx.authenticate_additional_data(header)
        src.seek(len(header))
        private=Path(tmp)/'decoded'
        with private.open('xb') as dst:
            transfer(src,dst,ctx,total-len(header))
        os.link(private,dest)

if __name__=='__main__':
    os.umask(0o077)
    mode,src,dst,key,expected=sys.argv[1:]
    {'seal':seal,'unseal':unseal}[mode](Path(src),Path(dst),Path(key).read_bytes(),expected)
