"""Read-only review of redacted ALB policy snapshots. No AWS calls or activation.

For the ALB option only. Use the full paginated describe-listeners and
describe-rules outputs. Pass the trusted listener, ACM, web and storage ARNs
and tester CIDR from the independently reviewed plan. The checker does not
authenticate snapshots or certify actual provider deliveries. Separately
require privileged.check_bundle for signatures, replay and tenant evidence.
"""
import ipaddress
import json
import re
import sys
from pathlib import Path

PREFIX = "arn:aws:elasticloadbalancing:eu-west-2:093466102726:"
HOST = "aws-staging.matrixkeep.com"
ROUTES = {
    "4": ("/api/public/payments/webhook", "stripe-signature", "web"),
    "5": ("/api/internal/spend-events", "x-nango-hmac-sha256", "web"),
    "10": ("/storage/v1/*", None, "storage"),
    "20": ("/*", None, "web"),
}


def check(ok):
    if not ok:
        raise ValueError("Listener evidence mismatch")


def unique(items):
    item = dict(items)
    check(len(item) == len(items))
    return item


def conditions(items):
    result = {}
    for item in items:
        key = item["Field"]
        config = {"http-request-method": "HttpRequestMethodConfig",
                  "http-header": "HttpHeaderConfig", "source-ip": "SourceIpConfig",
                  "path-pattern": "PathPatternConfig", "host-header": "HostHeaderConfig"}[key]
        check(key not in result and set(item) <= {"Field", "Values", config, "RegexValues"})
        obj = item[config]
        check(not item.get("RegexValues") and not obj.get("RegexValues"))
        value, = obj["Values"]
        check(item.get("Values", [value]) == [value])
        result[key] = (obj["HttpHeaderName"].lower(), value) if key == "http-header" else value
    return result


def action(items, target=None):
    row, = items
    if target is None:
        check(row["Type"] == "fixed-response" and row["FixedResponseConfig"]["StatusCode"] == "404")
        return
    check(row["Type"] == "forward")
    config = row.get("ForwardConfig", {})
    check(row.get("TargetGroupArn", target) == target)
    check("TargetGroupArn" in row or "TargetGroups" in config)
    if "TargetGroups" in config:
        group, = config["TargetGroups"]
        check(group["TargetGroupArn"] == target and group.get("Weight", 1) == 1)
    check(not config.get("TargetGroupStickinessConfig", {}).get("Enabled"))


def verify(listeners, rules, listener, certificate, web, storage, tester):
    check(re.fullmatch(PREFIX + r"listener/app/mk-aws-stg/[a-f0-9]{16}/[a-f0-9]{16}", listener))
    check(re.fullmatch(r"arn:aws:acm:eu-west-2:093466102726:certificate/[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}", certificate))
    targets = {"web": web, "storage": storage}
    for name, arn in targets.items():
        check(re.fullmatch(PREFIX + "targetgroup/mk-aws-stg-" + name + "/[a-f0-9]{16}", arn))
    net = ipaddress.IPv4Network(tester)
    check(str(net) == tester and net.prefixlen == 32 and net.network_address.is_global
          and not net.network_address.is_multicast)
    for snapshot in (listeners, rules):
        check(not snapshot.get("NextToken") and not snapshot.get("NextMarker"))
    active, = listeners["Listeners"]
    check(active["ListenerArn"] == listener and active["Protocol"] == "HTTPS" and active["Port"] == 443)
    check(active["SslPolicy"] == "ELBSecurityPolicy-TLS13-1-2-2021-06")
    cert, = active["Certificates"]
    check(cert["CertificateArn"] == certificate)
    action(active["DefaultActions"])
    expected = set(ROUTES) | {"1", "default"}
    rule_prefix = listener.replace(":listener/", ":listener-rule/") + "/"
    seen = set()
    for row in rules["Rules"]:
        priority = row["Priority"]
        check(priority in expected and not row.get("Transforms"))
        expected.remove(priority)
        check(re.fullmatch(rule_prefix + "[a-f0-9]{16}", row["RuleArn"]) and row["RuleArn"] not in seen)
        seen.add(row["RuleArn"])
        check(row["IsDefault"] is (priority == "default"))
        values = conditions(row["Conditions"])
        if priority in {"1", "default"}:
            check(values == ({} if priority == "default" else {"http-header": ("x-finops-tick", "*")}))
            action(row["Actions"])
        else:
            path, header, service = ROUTES[priority]
            cond = {"path-pattern": path, "host-header": HOST}
            if header:
                cond.update({"http-header": (header, "?*"), "http-request-method": "POST"})
            else:
                cond["source-ip"] = tester
            check(values == cond)
            action(row["Actions"], targets[service])
    check(not expected)


if __name__ == "__main__":
    try:
        _, ls, rs, listener, cert, web, storage, tester = sys.argv
        snapshots = []
        for name in (ls, rs):
            file = Path(name)
            check(file.is_file() and not file.is_symlink() and 0 < file.stat().st_size <= 2_000_000)
            snapshots.append(json.loads(file.read_bytes(), object_pairs_hook=unique))
        verify(*snapshots, listener, cert, web, storage, tester)
    except (AttributeError, KeyError, OSError, RecursionError, TypeError, ValueError):
        sys.exit("BLOCKED. Expected listeners.json rules.json listenerARN certificateARN webARN storageARN testerCIDR")
    print("Offline routing consistency only. Provider delivery and application security remain unverified.")
