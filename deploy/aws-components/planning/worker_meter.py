"""Review one complete UTC month of staging telemetry. All input costs are USD strings."""
import calendar, json, sys, re
from decimal import Decimal as D, ROUND_CEILING
from datetime import datetime, timezone
from pathlib import Path


def require(ok):
    if not ok:
        raise ValueError('Incomplete worker evidence')


def amount(v):
    require(isinstance(v,str) and re.fullmatch(r'[0-9]+(\.[0-9]+)?',v))
    return D(v)


def assess(data):
    require(data['account']=='093466102726' and data['region']=='eu-west-2')
    month=datetime.strptime(data['month'],'%Y-%m').replace(tzinfo=timezone.utc)
    days=calendar.monthrange(month.year,month.month)[1]
    require(data['month']==month.strftime('%Y-%m') and month.timestamp()+days*86400<=datetime.now(timezone.utc).timestamp())
    require(data['completeDaysUTC']==list(range(1,days+1)))
    # Other AWS excludes only the five Fargate worker families and their public IPv4.
    # It must include all queue, dispatch, network, logging and database costs.
    other,ai=amount(data['otherAWS']),amount(data['ai'])
    require(other>0 and data['queueAndDispatchIncluded'] is True)
    tasks=set()
    totals={}
    for name in ('connector','mail','tick','retention','review'):
        seconds=0
        latencies=[]
        rows=data['workers'][name]
        require(isinstance(rows,list) and len(rows)>0)
        for row in rows:
            ident=row['task']
            require(re.fullmatch('arn:aws:ecs:eu-west-2:093466102726:task/mk-aws-stg/[a-f0-9]{32}',ident) and ident not in tasks)
            tasks.add(ident)
            # Include failures and retry attempts when costing. Measure billing from image pull.
            require(row['cpu']==256 and row['memoryMiB']==1024 and row['publicIPv4'] is True)
            seconds+=max(60,int(amount(row['pullToStopSeconds']).to_integral_value(rounding=ROUND_CEILING)))
            latencies.append(amount(row['dueToStartSeconds']))
        totals[name]=dict(tasks=len(rows),seconds=seconds,p95Seconds=str(sorted(latencies)[(95*len(rows)-1)//100]),
                          maxSeconds=str(max(latencies)))
    require(set(data['workers'])==set(totals))
    modeled=sum(x['seconds'] for x in totals.values())*D('0.02175')/3600
    require(amount(data['meteredWorkerAWS'])>0)
    worker=max(modeled,amount(data['meteredWorkerAWS']))
    aws=worker+other
    total=aws+ai
    return dict(reviewOnly=True,month=data['month'],workers=totals,workerEstimate=str(modeled),
                aws=str(aws),combined=str(total),requiresCostApproval=aws>D('69.35') or ai>D('3.22') or total>D('72.57'))


if __name__=='__main__':
    def unique(pairs):
        require(len(pairs)==len(dict(pairs)))
        return dict(pairs)
    try:
        result=assess(json.loads(Path(sys.argv[1]).read_bytes(),object_pairs_hook=unique))
    except Exception:
        sys.exit('Blocked on incomplete staging telemetry')
    print(json.dumps(result,indent=2))
    sys.exit(2 if result['requiresCostApproval'] else 0)
