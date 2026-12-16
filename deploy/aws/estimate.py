"""USD planning assumptions, before tax, credits, external subscriptions or discounts."""
for label,hours,db,scale in [('pilot',176,.018,0.2),('recommended',730,.036,1),('heavy QA',730,.036,10)]:
    def task(cpu,mem): return .04656*cpu+.00511*mem
    # Web + auth + REST + gateway and separate storage + proxy.
    workers=hours*28*(60 if scale<=1 else 180)/3600
    costs={
      'Fargate':hours*(task(1,2)+task(.25,1)),
      'RDS':730*db+20*.133,
      'ALB':730*(.02646+.0084*scale*.2),
      'IPv4':.005*(2*730+2*hours+workers),
      'jobs':workers*task(.25,1),
      'S3':.025*20*scale+scale*.5,
      'ECR':2,'Secrets':4.0,'CloudWatch':1+4*scale,
      'backups':2*scale,'transfer':4*scale,'DNS and events':1,
      'Luna incl translation':(.10*10+.50*2)*scale,
      'speech':.0045*600*scale,
      'Sera audio':(32*.1+64*.05)*scale,
      'other AI reserve':5*scale,'Bedrock':0,'NAT':0}
    print(label,{k:round(v,2) for k,v in costs.items()},'total',round(sum(costs.values()),2))
    cloud=sum(v for k,v in costs.items() if k not in ('Luna incl translation','speech','Sera audio','other AI reserve'))
    print('AWS USD',round(cloud,2),'OpenAI USD',round(sum(costs.values())-cloud,2))

# Sensitivity using the approved pilot rates, not new price quotes.
for label,launches in [('dormant workers',0),('all five schedules',31*(24*28+1)+2)]:
    hours=31*310/60
    delta=(hours-176)*(task(1,2)+task(.25,1)+.01)+(launches/60-176*28/60)*(task(.25,1)+.005)
    print(label,'31-day service window, 60s per launch, baseline fixed charges, AWS USD',round(69.35+delta,2))
