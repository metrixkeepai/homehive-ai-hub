"""Offline custody and consistency checks only. No live authority."""
import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

HOST = "aws-staging.matrixkeep.com"
ROUTES = {
    "stripe": ("/api/public/payments/webhook", "sandbox", 400),
    "nango": ("/api/internal/spend-events", "dev", 401),
}

def require(ok):
    if not ok:
        raise ValueError("Evidence missing or inconsistent")

def unique(items):
    obj = dict(items)
    require(len(obj) == len(items))
    return obj

def check(blob, digest, release, now):
    require(hashlib.sha256(blob).hexdigest() == digest)
    require(re.fullmatch("sha256:[0-9a-f]{64}", release))
    record = json.loads(blob, object_pairs_hook=unique)
    require(set(record) == {"account","region","host","web","at","admin","routes","evidence"})
    require((record["account"],record["region"],record["host"],record["web"]) ==
            ("093466102726","eu-west-2",HOST,release))
    at = datetime.strptime(record["at"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    require(0 <= (now-at).total_seconds() <= 86400)
    expected = {
        "path":"/super-admin", "bootstrapEnvNames":[], "privilegedLogin":"allowed",
        "anonymous":"denied", "ordinaryUser":"denied", "crossTenant":"denied",
        "suspensionAfterRestart":"preserved", "audit":"recorded",
        "passwordResetOnRestart":"absent", "browserSecretLeak":"absent",
    }
    require(record["admin"] == expected)
    require(set(record["routes"]) == set(ROUTES))
    for name, (path, mode, denial) in ROUTES.items():
        route = record["routes"][name]
        require(set(route) == {"path","mode","method","delivery","replay","effects",
                               "badSignature","forgedEffects","otherTenantEffects","wrongMethod"})
        require((route["path"],route["mode"],route["method"]) == (path,mode,"POST"))
        for key in ("delivery","replay","effects","badSignature","forgedEffects","otherTenantEffects","wrongMethod"):
            require(type(route[key]) is int)
        require(200 <= route["delivery"] < 300 and 200 <= route["replay"] < 300)
        require((route["effects"],route["badSignature"],route["forgedEffects"],
                 route["otherTenantEffects"]) == (1,denial,0,0))
        require(route["wrongMethod"] in (403,404,405))
    evidence = record["evidence"]
    require(set(evidence) == {"taskDefinition","adminAudit","browser","stripeDelivery","nangoDelivery",
                              "sideEffects","finopsHeaderIsolation","routingApproval","adminApproval"})
    require(all(re.fullmatch("[a-f0-9]{64}", h) and len(set(h)) > 1 for h in evidence.values()))
    require(len(set(evidence.values())) == len(evidence))

def check_bundle(path, digest, release, now):
    blob = path.read_bytes()
    check(blob,digest,release,now)
    evidence = json.loads(blob)["evidence"]
    folder = path.parent / "proof"
    require(folder.is_dir() and not folder.is_symlink())
    for name, expected in evidence.items():
        item = folder / (name + ".json")
        require(item.is_file() and not item.is_symlink() and 0 < item.stat().st_size <= 2_000_000)
        content = item.read_bytes()
        require(hashlib.sha256(content).hexdigest() == expected)
        summary = json.loads(content, object_pairs_hook=unique)
        require(isinstance(summary,dict) and summary.get("web") == release and
                summary.get("account") == "093466102726" and summary.get("kind") == name)
        require(summary.get("result") == "verified" and
                re.fullmatch("[a-f0-9]{64}", summary.get("reviewedSourceSha256","")))

if __name__ == "__main__":
    try:
        path, digest, release = sys.argv[1:]
        check_bundle(Path(path),digest,release,datetime.now(timezone.utc))
    except (ValueError,TypeError,KeyError,OSError,AttributeError,RecursionError):
        sys.exit("BLOCKED. Expected reviewed receipt path, trusted SHA256 and pinned web digest.")
    print("Offline consistency only. Independently verify underlying evidence before approval.")
