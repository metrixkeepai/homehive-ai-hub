"""Reprice by calendar month under the existing London pilot assumptions, before tax and credits."""
from decimal import Decimal as D
LIMIT=D('69.35')
def estimate(days,window,jobs,seconds=60):
    if days not in (28,29,30,31) or not 0<=window<=1440 or seconds<0:raise ValueError('Invalid duration')
    launches={'tick':days*96,'review':2,'retention':days,'mail':days*288,'connector':days*288}
    if len(jobs)!=len(set(jobs)) or set(jobs)-launches.keys():raise ValueError('Unknown or duplicate worker')
    count=sum(launches[j] for j in jobs)
    hours=days*24
    active=D(days*window)/60
    task_hours=D(count*max(seconds,60))/3600
    hourly=D('0.018')+D('0.02646')+D('0.0084')*D('0.04')+D('0.010')
    fixed=D('0.133')*20+sum(map(D,['0.2','2','4','1.8','0.4','0.8','1']))
    web=D('0.04656')+2*D('0.00511')+D('0.005')
    worker=D('0.04656')/4+D('0.00511')+D('0.005')
    total=hours*hourly+fixed+active*(web+worker)+task_hours*worker
    return count,total
if __name__=='__main__':
    all_jobs=['tick','review','retention','mail','connector']
    for days in [28,29,30,31]:
        for label,window,jobs,seconds in [('paused',0,[],60),('services',310,[],60),
                ('backstop',320,[],60),('all',310,all_jobs,60),('slow',310,all_jobs,180)]:
            n,cost=estimate(days,window,jobs,seconds)
            print(days,label,n,f'USD {cost:.2f}', 'OVER' if cost>LIMIT else 'within estimate')
