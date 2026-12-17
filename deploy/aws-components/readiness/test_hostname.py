from copy import deepcopy
from datetime import datetime, timezone
from unittest import TestCase
import json
from hostname import HOST, ARN, TARGET, validate, unique

NOW = datetime(2026, 12, 17, tzinfo=timezone.utc)
CERT = ARN + "11111111-2222-3333-4444-555555555555"
ALB = "mk-aws-stg-123456.eu-west-2.elb.amazonaws.com"
FIXTURE = {
    "expectedArn": CERT,
    "certificate": dict(CertificateArn=CERT, Status="ISSUED", DomainName=HOST,
                        SubjectAlternativeNames=[HOST], Type="AMAZON_ISSUED",
                        NotBefore="2026-12-01T00:00:00Z", NotAfter="2027-01-01T00:00:00Z"),
    "alb": dict(LoadBalancerArn=f"arn:aws:elasticloadbalancing:{TARGET}:loadbalancer/app/mk-aws-stg/0123456789abcdef",
                DNSName=ALB, Type="application", Scheme="internet-facing", State={"Code": "active"}),
    "record": dict(Name=HOST+".", Type="CNAME", ResourceRecords=[{"Value": ALB+"."}])
}


class Evidence(TestCase):
    def test_consistent_does_not_prove_live(self):
        self.assertFalse(validate(FIXTURE, NOW)["liveVerified"])

    def test_invalid(self):
        for section, field, value in [
            ("certificate", "CertificateArn", CERT.replace("eu-west-2", "us-east-1")),
            ("certificate", "Status", "PENDING_VALIDATION"),
            ("certificate", "NotAfter", NOW.isoformat()),
            ("certificate", "SubjectAlternativeNames", [HOST, "matrixkeep.com"]),
            ("alb", "LoadBalancerArn", FIXTURE["alb"]["LoadBalancerArn"].replace("093466102726", "070786844541")),
            ("alb", "State", {"Code":"failed"}),
            ("record", "Name", "matrixkeep.com"),
            ("record", "ResourceRecords", [{"Value": ALB}, {"Value":"example.com"}]),
            ("record", "ResourceRecords", [{"Value":"example.supabase.co"}]),
        ]:
            data = deepcopy(FIXTURE)
            data[section][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                validate(data, NOW)

    def test_duplicate_key(self):
        with self.assertRaises(ValueError):
            json.loads('{"record":1,"record":2}', object_pairs_hook=unique)
