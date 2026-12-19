"""Synthetic plan fixtures. These tests never exercise AWS."""
import unittest
import review_plan as m

class Scope(unittest.TestCase):
    def setUp(self):
        h='sha256:'+'f'*64
        self.h=h
        a=m.ACCOUNT
        cert=f'arn:aws:acm:eu-west-2:{a}:certificate/11111111-2222-3333-4444-555555555555'
        self.receipt=dict(approvalHash=h,reportHash=h,digests={x:h for x in m.COMPONENTS})
        vars=dict(account=a,pilot_clock=False,accepted_jobs=[],tester_ipv4='8.8.8.8/32',
                  certificate=cert,alarm_topic=f'arn:aws:sns:eu-west-2:{a}:mk-aws-stg-alerts',digests=self.receipt['digests'])
        identity=dict(account_id=a,arn=f'arn:aws:sts::{a}:assumed-role/mk-aws-stg-deploy/test')
        rows=[]
        self.p=dict(terraform_version='1.12.2',applyable=True,complete=True,errored=False,
                    variables={k:dict(value=v) for k,v in vars.items()},resource_changes=rows,
                    planned_values=dict(root_module=dict(resources=[dict(address='data.aws_caller_identity.current',values=identity)])))
        for key,count in m.SCOPE.items():
            reg=key=='aws_ecr_repository.component'
            name=key.split('.')[-1]
            for i in sorted(m.COMPONENTS) if reg else range(count):
                boundary='timer' if name=='clock' else name
                after=dict(engine='postgres',engine_version='17',publicly_accessible=False,storage_encrypted=True,
                    deletion_protection=True,manage_master_user_password=True,backup_retention_period=7,skip_final_snapshot=False,
                    versioning_configuration=[dict(status='Enabled')],block_public_acls=True,block_public_policy=True,
                    ignore_public_acls=True,restrict_public_buckets=True,fifo_queue=True,sqs_managed_sse_enabled=True,
                    state='DISABLED',desired_count=0,protocol='HTTPS',certificate_arn=cert,
                    permissions_boundary=f'arn:aws:iam::{a}:policy/mk-aws-stg-{boundary}-boundary',
                    arn=f'arn:aws:ecr:eu-west-2:{a}:repository/mk-aws-stg/{i}',image_tag_mutability='IMMUTABLE',
                    image_scanning_configuration=[dict(scan_on_push=True)],encryption_configuration=[dict(encryption_type='AES256')])
                rows.append(dict(address=key+(f'["{i}"]' if reg else f'[{i}]'),mode='managed',index=i,name=name,
                                 change=dict(actions=['no-op' if reg else 'create'],after=after)))
    def test_scope(self):
        self.assertEqual(m.assess(self.p,self.receipt,self.h)['actions'],{'create':115,'no-op':10})
    def test_fail_closed(self):
        for block,attr,val in [('aws_ecs_service','desired_count',1),('aws_scheduler_schedule.job','state','ENABLED'),
            ('aws_db_instance','publicly_accessible',True),('aws_iam_role.task','permissions_boundary',''),
            ('aws_ecr_repository','image_tag_mutability','MUTABLE'),('module.dispatch.aws_sqs_queue.wake','fifo_queue',False)]:
            row=next(x['change']['after'] for x in self.p['resource_changes'] if x['address'].startswith(block))
            old=row[attr]
            row[attr]=val
            with self.assertRaises(ValueError):
                m.assess(self.p,self.receipt,self.h)
            row[attr]=old
        self.p['resource_changes'][0]['change']['actions']=['delete','create']
        with self.assertRaises(ValueError):
            m.assess(self.p,self.receipt,self.h)
    def test_continuous_preparation(self):
        v=self.p['variables']
        for k,val in dict(continuous_stage='prepare',worker_seconds=90,reviewed_monthly_usd=136).items():
            v[k]={'value':val}
        for key,count in m.PRIVATE.items():
            for i in range(count):
                data=dict(internal=True,enable_deletion_protection=True,name='aws-staging.matrixkeep.com',
                    type='A',vpc=[{}],priority=1,protocol='HTTPS',certificate_arn=v['certificate']['value'],
                    action=[dict(type='fixed-response',fixed_response=[dict(status_code='404')])],
                    condition=[dict(http_header=[dict(http_header_name='X-Finops-Tick',values=['*'])])])
                self.p['resource_changes'].append(dict(address=key if key.startswith('module.') else f'{key}[{i}]',
                    mode='managed',change=dict(actions=['create'],after=data)))
        self.assertEqual(m.assess(self.p,self.receipt,self.h)['actions']['create'],129)
        for k,val in [('continuous_stage','serve'),('worker_seconds',120),('reviewed_monthly_usd',137)]:
            old=v[k]['value']
            v[k]['value']=val
            with self.assertRaises(ValueError):
                m.assess(self.p,self.receipt,self.h)
            v[k]['value']=old
