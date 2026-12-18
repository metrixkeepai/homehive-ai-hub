"""Offline check of continuous service cost with all Terraform schedules active."""
import json, re
from pathlib import Path
from continuous_cost import LOADS, estimate, D, CAP

def review(extra='0', root=Path(__file__).resolve().parents[2]/'aws'):
    tasks=(root/'tasks.tf').read_text()
    cron=(root/'schedule.tf').read_text()
    dispatch=(root/'dispatch.tf').read_text()
    def check(text,pattern):
        if not re.search(pattern,text):
            raise ValueError('Terraform changed. Reconcile sizing, dispatch and cadence first.')
    check(tasks,r'cpu\s*= each.key == "web" \? "1024" : "256"')
    check(tasks,r'memory\s*= each.key == "web" \? "2048" : "1024"')
    check(tasks,r'resource "aws_lb" "app"')
    check(tasks,r'assign_public_ip\s*= true')
    check(dispatch,r'dispatch_alias\s*= null')
    for job,schedule in [('mail','0/5 * * * ? *'),('connector','0/5 * * * ? *'),
                         ('tick','0/15 * * * ? *'),('retention','17 2 * * ? *'),('review','0 9 1,15 * ? *')]:
        check(cron,job+r'\s*= '+re.escape('"cron('+schedule+')"'))
    cases=[]
    for seconds in (60,90,180):
        label='scheduled_'+str(seconds)
        if label in LOADS:raise ValueError('workload collision')
        LOADS[label]=LOADS['pilot']._replace(mail_daily=288,connector_daily=288,seconds=seconds)
        try: row=estimate(label,31,extra)
        finally: del LOADS[label]
        if row['workerLaunches']!=20865:raise ValueError('cadence changed')
        cases.append(row)
    return dict(capUSD=str(CAP),days=31,currentZeroDesired=bool(re.search(r'desired_count\s*= 0',tasks)),
                scenario='One web and one storage task continuously, all five timers enabled',
                caveats='Before tax. AI allowance only. Add any extra vendor, retry, transfer and rollout costs.',
                blocked=any(x['exceedsBudget'] for x in cases),cases=cases)

if __name__=='__main__':
    import argparse
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--extra-monthly',default='0')
    data=review(parser.parse_args().extra_monthly)
    print(json.dumps(data,indent=2))
    raise SystemExit(2 if data['blocked'] else 0)
