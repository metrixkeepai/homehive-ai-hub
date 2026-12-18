import unittest
from pathlib import Path
from unittest.mock import patch
from one_use import Recipient,wrap_after_authentication,label
record=(Path(__file__).resolve().parent.parent/'security/retained-50335977929.json').read_bytes()
args=(record,'a'*40,'123456789')

class TestHandoff(unittest.TestCase):
    def test_closed(self):
        with self.assertRaises(ValueError):
            wrap_after_authentication(*args,{},None,None,None)
        with self.assertRaises(ValueError):
            Recipient(record+b' ',*args[1:])
    def test_protocol(self):
        r=Recipient(*args)
        packet=r._key.public_key().encrypt(b'x'*32,label(r.challenge))
        self.assertEqual(r.consume(packet),b'x'*32)
        with self.assertRaises(ValueError):
            r.consume(packet)
    def test_wrong_context_burns(self):
        r=Recipient(*args)
        pub=r._key.public_key()
        with self.assertRaises(ValueError):
            r.consume(pub.encrypt(b'x'*32,label(dict(r.challenge,publisher_run='123456788'))))
        with self.assertRaises(ValueError):
            r.consume(pub.encrypt(b'x'*32,label(r.challenge)))
    def test_expiry(self):
        r=Recipient(*args)
        with patch('one_use.time.time',return_value=r.challenge['expires']):
            with self.assertRaises(ValueError):
                r.consume(b'x'*384)
        self.assertIsNone(r._key)
    def test_protected_round_trip(self):
        from one_use import recipient_proof,FLOW,ENV,REF
        from cryptography.hazmat.primitives import serialization as ser
        from cryptography.hazmat.primitives.asymmetric import rsa
        from seal import seal,fingerprint
        import tempfile,hashlib,json
        # Synthetic record and keys only. No approval path in production.
        owner=rsa.generate_private_key(public_exponent=65537,key_size=3072)
        key=owner.private_bytes(ser.Encoding.PEM,ser.PrivateFormat.PKCS8,ser.NoEncryption())
        with tempfile.TemporaryDirectory() as d:
            src,dest=Path(d)/'dummy',Path(d)/'sealed'
            src.write_bytes(b'dummy')
            pub=owner.public_key()
            seal(src,dest,pub.public_bytes(ser.Encoding.PEM,ser.PublicFormat.SubjectPublicKeyInfo),fingerprint(pub).hex())
            buf=dest.read_bytes()
            m=json.loads(record)
            m['sealed']=hashlib.sha256(buf).hexdigest()
            a=json.dumps(m).encode(),args[1],args[2]
            with patch('one_use.RECORD',hashlib.sha256(a[0]).hexdigest()),patch('one_use.APPROVED_PUBLISHERS',{args[1:]:55}):
                r=Recipient(*a)
                with patch("one_use.recipient_proof",return_value=False),self.assertRaises(ValueError):
                    wrap_after_authentication(*a,r.challenge,None,None,dest)
                with patch("one_use.recipient_proof",return_value=True):
                    packet=wrap_after_authentication(*a,r.challenge,None,lambda:key,dest)
                from seal import OAEP,MAGIC
                self.assertEqual(r.consume(packet),owner.decrypt(buf[len(MAGIC)+32:len(MAGIC)+416],OAEP))
    def test_attestation_mismatch(self):
        from one_use import recipient_proof
        with patch('subprocess.check_output',return_value=b'[{"verificationResult":{"statement":{"subject":[]}}}]'):
            with self.assertRaises(ValueError):
                recipient_proof(b'{}',*args[1:],'bundle',1)
