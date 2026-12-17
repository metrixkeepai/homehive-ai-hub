"""Offline consistency checks. No cloud credentials, network or writes."""
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sys

HOST = "aws-staging.matrixkeep.com"
TARGET = "eu-west-2:093466102726"
ARN = f"arn:aws:acm:{TARGET}:certificate/"


def require(ok, why):
    if not ok:
        raise ValueError(why)


def unique(pairs):
    result = {}
    for k, v in pairs:
        require(k not in result, "Duplicate JSON key")
        result[k] = v
    return result


def validate(data, now):
    require(set(data) == {"certificate", "expectedArn", "alb", "record"}, "Unexpected evidence fields")
    cert, lb, dns = data["certificate"], data["alb"], data["record"]
    require(re.fullmatch(re.escape(ARN) + r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", data["expectedArn"])
            and cert["CertificateArn"] == data["expectedArn"], "Wrong member, region or certificate")
    require(cert["DomainName"] == HOST and cert["SubjectAlternativeNames"] == [HOST]
            and cert["Status"] == "ISSUED" and cert["Type"] == "AMAZON_ISSUED", "Use dedicated issued ACM certificate")
    start, end = [datetime.fromisoformat(cert[k].replace("Z", "+00:00")) for k in ("NotBefore", "NotAfter")]
    require(start <= now < end, "Certificate outside validity interval")
    require(re.fullmatch(f"arn:aws:elasticloadbalancing:{TARGET}:loadbalancer/app/mk-aws-stg/[a-f0-9]{{16}}", lb["LoadBalancerArn"])
            and lb["Scheme"] == "internet-facing" and lb["Type"] == "application"
            and lb["State"]["Code"] == "active", "Wrong load balancer")
    name = lb["DNSName"].lower()
    require(re.fullmatch(r"mk-aws-stg-[0-9]+[.]eu-west-2[.]elb[.]amazonaws[.]com", name), "Unexpected ALB hostname")
    require(dns["Name"] in (HOST, HOST + ".") and dns["Type"] == "CNAME"
            and dns["ResourceRecords"] in ([{"Value": name}], [{"Value": name + "."}]), "Incorrect staging CNAME")
    return {"hostname": HOST, "certificateDaysRemaining": (end-now).days,
            "evidenceConsistent": True, "liveVerified": False}


if __name__ == "__main__":
    try:
        report = validate(json.loads(Path(sys.argv[1]).read_text(), object_pairs_hook=unique), datetime.now(timezone.utc))
    except (OSError, IndexError, KeyError, TypeError, ValueError, AttributeError):
        sys.exit("STOP. Invalid, missing, expired or mismatched staging-only evidence.")
    print(json.dumps(report))
