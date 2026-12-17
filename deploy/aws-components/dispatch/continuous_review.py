"""Local review only. Pipe terraform show -json PLAN to this script. Never emit plan data."""
import json
import sys
from decimal import Decimal as D
from pathlib import Path

PREFIX = "mk-aws-stg-"
SCOPE = "eu-west-2:093466102726:"
ALIAS = "arn:aws:lambda:" + SCOPE + "function:" + PREFIX
JOBS = {"tick":"cron(0/15 * * * ? *)", "retention":"cron(17 2 * * ? *)",
        "review":"cron(0 9 1,15 * ? *)", "sweep":"cron(0/5 * * * ? *)"}


def walk(module):
    for resource in module.get("resources", []):
        if resource.get("mode") == "managed":
            yield resource["type"], resource["values"]
    for child in module.get("child_modules", []):
        yield from walk(child)


def review(plan):
    rows = list(walk(plan["planned_values"]["root_module"]))
    def resources(kind):
        return [v for k,v in rows if k == "aws_" + kind]
    errors = []
    clocks = resources("scheduler_schedule")
    for job in ["mail","connector"]:
        if [v.get("state") for v in clocks if v.get("name")==PREFIX+job] != ["DISABLED"]:
            errors.append("legacy-"+job)
    for name, cron in JOBS.items():
        matches = [v for v in clocks if v.get("name")==PREFIX+name]
        if (len(matches)!=1 or matches[0].get("state")!="ENABLED" or
                matches[0].get("schedule_expression_timezone")!="UTC" or
                matches[0].get("schedule_expression")!=cron):
            errors.append("schedule-"+name)
        elif name=="sweep" and matches[0]["target"][0].get("arn")!=ALIAS+"sweep:live":
            errors.append("sweep-target")
    if any(v.get("state")!="DISABLED" and v.get("name") not in {PREFIX+n for n in JOBS} for v in clocks):
        errors.append("unexpected-clock")
    for service in ["web","storage"]:
        if [v.get("desired_count") for v in resources("ecs_service") if v.get("name")==PREFIX+service]!=[1]:
            errors.append("service-"+service)
    for function, flags in [("sweep",["SWEEP_APPROVED","LEGACY_TIMERS_DISABLED"]),
                            ("dispatch",["DISPATCH_APPROVED"])]:
        matches = [v for v in resources("lambda_function") if v.get("function_name")==PREFIX+function]
        if len(matches)!=1 or any(matches[0]["environment"][0]["variables"].get(flag)!="true"
                                  for flag in flags+["INTERNAL_API_READY"]):
            errors.append("function-"+function)
    mappings = resources("lambda_event_source_mapping")
    expected = {"arn:aws:sqs:"+SCOPE+PREFIX+n+".fifo" for n in ["mail","connector"]}
    if (len(mappings)!=2 or {m.get("event_source_arn") for m in mappings}!=expected or
            any(m.get("enabled") is not True or m.get("function_name")!=ALIAS+"dispatch:live"
                or m.get("batch_size")!=10 or "ReportBatchItemFailures" not in m.get("function_response_types",[])
                for m in mappings)):
        errors.append("fifo-bindings")
    rates = json.loads((Path(__file__).resolve().parent.parent/"planning/continuous/rates.json").read_text())
    size = {}
    for task in resources("ecs_task_definition"):
        for component in ("web","storage"):
            if task.get("family")==PREFIX+component:
                size[component+"_cpu"] = int(task["cpu"])
                size[component+"_mib"] = int(task["memory"])
    model = next((k for k,v in rates["sizes"].items() if v==size),None)
    estimates = {}
    if model is None:
        errors.append("unpriced-sizing")
    else:
        delta = rates["hours"] * ((size["web_cpu"]+size["storage_cpu"]-1280)*D(rates["cpu_rate"])
            + (size["web_mib"]+size["storage_mib"]-3072)*D(rates["gib_rate"])) / 1024
        for key, base in rates["workloads"].items():
            total = D(base)+delta
            estimates[key] = format(total,".2f")
            if total>D("72.57"):
                errors.append("budget-"+key)
    return dict(reviewOnly=True, liveVerified=False, approvalGranted=False,
                blockers=errors, sizing=model, modeled31DayCombinedUSD=estimates)


if __name__=="__main__":
    try:
        result=review(json.load(sys.stdin))
    except Exception:
        sys.exit("Blocked on unknown plan fields or missing local pricing evidence")
    print(json.dumps(result,indent=2))
    sys.exit(2 if result["blockers"] else 0)
