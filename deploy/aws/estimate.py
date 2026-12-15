"""USD planning assumptions, before tax, credits, external subscriptions or discounts."""
for label,hours,db,scale in [('pilot',176,.021,0.2),('recommended',730,.042,1),('heavy QA',730,.042,10)]:
    def task(cpu,mem): return .050*cpu+.0055*mem
    # Web + auth + REST + gateway and separate storage + proxy.
    workers=hours*12*2*(60 if scale<=1 else 180)/3600
    costs={
      'Fargate':hours*(task(1,2)+task(.25,1)),
      'RDS':730*db+20*.14,
      'ALB':730*(.027+.008*scale*.2),
      'IPv4':.005*(2*730+2*hours+workers),
      'jobs':workers*task(.25,1),
      'S3':.025*20*scale+scale*.5,
      'ECR':2,'Secrets':3.5,'CloudWatch':1+4*scale,
      'backups':2*scale,'transfer':4*scale,'DNS and events':1,
      'Luna incl translation':(.10*10+.50*2)*scale,
      'speech':.0045*600*scale,
      'Sera audio':(32*.1+64*.05)*scale,
      'other AI reserve':5*scale,'Bedrock':0,'NAT':0}
    print(label,{k:round(v,2) for k,v in costs.items()},'total',round(sum(costs.values(),2)))
