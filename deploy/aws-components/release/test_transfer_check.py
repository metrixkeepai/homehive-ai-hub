from pathlib import Path
import os,tempfile,threading,socket,unittest,hashlib,zipfile
from unittest.mock import patch
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.exceptions import InvalidTag
from seal import seal,fingerprint,OAEP,MAGIC
from mac_channel import tls,trusted_request
from transfer_check import validate,connect,receive,record,Recipient,check
from transfer_check import response,parse,extract
from one_use import label

class Channel(unittest.TestCase):
    def exchange(self,fail):
        with tempfile.TemporaryDirectory() as d,socket.socket() as s:
            ctx,pin=tls(d)
            s.bind(('127.0.0.1',0))
            s.listen(1)
            s.settimeout(5)
            client=Recipient(record(),'a'*40,'123456789')
            def serve():
                with s.accept()[0] as raw,ctx.wrap_socket(raw,server_side=True) as server:
                    if fail:
                        try: self.assertEqual(server.recv(1),b'')
                        except (BrokenPipeError,ConnectionResetError): pass
                        return
                    c=parse(receive(server))
                    self.assertEqual(c,client.challenge)
                    self.assertEqual(receive(server),b'dummy')
                    server.sendall(client._key.public_key().encrypt(b'x'*32,label(c)))
            import concurrent.futures
            with concurrent.futures.ThreadPoolExecutor(1) as pool:
                future=pool.submit(serve)
                if fail:
                    self.assertRaises(ValueError,connect,'127.0.0.1',s.getsockname()[1],'0'*64,True)
                else:
                    with connect('127.0.0.1',s.getsockname()[1],pin,True) as sock:
                        self.assertEqual(response(client,sock,b'dummy'),b'x'*32)
                future.result(timeout=5)

    def test_channel(self): self.exchange(False)
    def test_impersonation(self): self.exchange(True)
    def test_local_forbidden(self):
        self.assertRaises(ValueError,connect,'127.0.0.1',2222,'0'*64)
    def test_modified_workflow(self):
        with patch('mac_channel.api',return_value=b'{"parents":[{}],"files":[{},{}]}'):
            self.assertRaises(ValueError,trusted_request,'a'*40,'b'*40,{})
    def test_envelope_cleanup(self):
        with tempfile.TemporaryDirectory() as d:
            src,enc,archive,copy=[Path(d)/n for n in ('src','enc','zip','copy')]
            src.write_bytes(os.urandom(300))
            owner=rsa.generate_private_key(public_exponent=65537,key_size=3072)
            pub=owner.public_key()
            m=parse(record())
            m['ownerPublicKeySHA256']=fingerprint(pub).hex()
            seal(src,enc,pub.public_bytes(serialization.Encoding.PEM,serialization.PublicFormat.SubjectPublicKeyInfo),m['ownerPublicKeySHA256'])
            b=enc.read_bytes()
            m['sealed']=hashlib.sha256(b).hexdigest()
            with zipfile.ZipFile(archive,'w') as z:
                z.write(enc,'matrixkeep.sealed')
            m['zip']='sha256:'+hashlib.sha256(archive.read_bytes()).hexdigest()
            extract(archive,copy,m)
            k=owner.decrypt(b[len(MAGIC)+32:len(MAGIC)+416],OAEP)
            with patch('transfer_check.receipt') as receipt:
                self.assertRaises(InvalidTag,validate,copy,b'x'*32,m)
                receipt.assert_not_called()
                def mock_receipt(tar,record):
                    self.assertEqual(tar.read_bytes(),src.read_bytes())
                    return {}
                receipt.side_effect=mock_receipt
                self.assertRaises(ValueError,validate,copy,k,m)
            self.assertEqual(len(list(Path(d).iterdir())),4)
