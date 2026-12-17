import hashlib, os, tempfile, unittest
from pathlib import Path
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import serialization as ser
from cryptography.hazmat.primitives.asymmetric import rsa
import seal

class Protection(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        k=rsa.generate_private_key(65537,3072)
        cls.pem=k.private_bytes(ser.Encoding.PEM,ser.PrivateFormat.PKCS8,ser.NoEncryption())
        cls.pub=k.public_key().public_bytes(ser.Encoding.PEM,ser.PublicFormat.SubjectPublicKeyInfo)
        cls.fp=seal.fingerprint(k.public_key()).hex()
    def setUp(self):
        d=tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.src,self.arc,self.out=[Path(d.name)/n for n in ['raw','sealed','result']]
        self.src.write_bytes(os.urandom(1048641))
        seal.seal(self.src,self.arc,self.pub,self.fp)
    def recover(self):
        seal.unseal(self.arc,self.out,self.pem,hashlib.sha256(self.arc.read_bytes()).hexdigest())
    def test_roundtrip(self):
        self.recover()
        self.assertEqual(self.src.read_bytes(),self.out.read_bytes())
        with self.assertRaises(ValueError):self.recover()
    def test_corrupt(self):
        data=bytearray(self.arc.read_bytes())
        data[-17]^=1
        self.arc.write_bytes(data)
        with self.assertRaises(InvalidTag):self.recover()
        self.assertFalse(self.out.exists())
    def test_identity(self):
        with self.assertRaises(ValueError):seal.seal(self.src,self.out,self.pub,'0'*64)
        with self.assertRaises(ValueError):seal.unseal(self.arc,self.out,self.pem,'0'*64)
        self.assertFalse(self.out.exists())
