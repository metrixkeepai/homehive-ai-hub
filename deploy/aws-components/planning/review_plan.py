"""Local review only. Run from an initialized, trusted AWS checkout. No plan/apply."""
import hashlib, ipaddress, json, re, subprocess, sys
from collections import Counter
from pathlib import Path

ACCOUNT = '093466102726'
COMPONENTS = set('auth connector files gateway mail migrate rest storage tick web'.split())
SCOPE = {
    "aws_vpc.this": 1,
    "aws_subnet.zone": 4,
    "aws_internet_gateway.edge": 1,
    "aws_route_table.edge": 1,
    "aws_route_table_association.edge": 2,
    "aws_security_group.sg": 5,
    "aws_vpc_security_group_ingress_rule.https": 1,
    "aws_vpc_security_group_ingress_rule.internal": 4,
    "aws_vpc_security_group_egress_rule.internal": 4,
    "aws_vpc_security_group_egress_rule.external": 5,
    "aws_db_subnet_group.private": 1,
    "aws_db_parameter_group.db": 1,
    "aws_db_instance.db": 1,
    "aws_s3_bucket.app": 1,
    "aws_s3_bucket_public_access_block.app": 1,
    "aws_s3_bucket_versioning.app": 1,
    "aws_s3_bucket_server_side_encryption_configuration.app": 1,
    "aws_s3_bucket_policy.tls": 1,
    "aws_ecs_cluster.app": 1,
    "aws_ecr_repository.component": 10,
    "aws_secretsmanager_secret.config": 8,
    "aws_cloudwatch_log_group.task": 6,
    "aws_iam_role.task": 6,
    "aws_iam_role.execution": 6,
    "aws_iam_role_policy.execution": 6,
    "aws_iam_role_policy.objects": 1,
    "aws_ecs_task_definition.task": 6,
    "aws_lb.app": 1,
    "aws_lb_target_group.http": 2,
    "aws_lb_listener.https": 1,
    "aws_lb_listener_rule.route": 2,
    "aws_ecs_service.app": 2,
    "aws_scheduler_schedule_group.stg": 1,
    "aws_iam_role.timer": 3,
    "aws_iam_role_policy.timer": 3,
    "aws_scheduler_schedule.job": 5,
    "aws_cloudwatch_metric_alarm.errors": 1,
    "aws_iam_role.clock": 1,
    "aws_iam_role_policy.clock": 1,
    "aws_scheduler_schedule.clock": 6,
    "module.dispatch.aws_sqs_queue.failed": 2,
    "module.dispatch.aws_sqs_queue.wake": 2,
    "module.dispatch.aws_sqs_queue_redrive_allow_policy.source": 2,
    "module.dispatch.aws_sqs_queue_policy.tls": 4
}

def require(ok, reason):
    if not ok:
        raise ValueError(reason)

PRIVATE = {
    'aws_security_group.inside':1, 'aws_vpc_security_group_ingress_rule.inside':2,
    'aws_vpc_security_group_ingress_rule.from_inside':1, 'aws_vpc_security_group_egress_rule.to_app':1,
    'aws_lb.inside':1, 'aws_lb_target_group.inside':2, 'aws_lb_listener.inside':1,
    'aws_lb_listener_rule.inside':2, 'aws_route53_zone.inside':1, 'aws_route53_record.inside':1,
    'module.edge[0].aws_lb_listener_rule.reject_finops':1,
}
def family(address):
    if address in PRIVATE:
        return address
    return address.split('[')[0]

def assess(plan, receipt, approved):
    require(plan['terraform_version']=='1.12.2' and plan['applyable'] is True and
            plan['complete'] is True and plan['errored'] is False and not plan.get('resource_drift')
            and not plan.get('deferred_changes'), 'Incomplete plan or drift')
    require(re.fullmatch('sha256:[0-9a-f]{64}',approved) and receipt['approvalHash']==approved
            and re.fullmatch('sha256:[0-9a-f]{64}',receipt['reportHash']), 'Release evidence')
    v={k:x['value'] for k,x in plan['variables'].items()}
    require(v['account']==ACCOUNT and v['pilot_clock'] is False and v['accepted_jobs']==[]
            and ipaddress.IPv4Network(v['tester_ipv4']).prefixlen==32
            and ipaddress.IPv4Network(v['tester_ipv4']).network_address.is_global
            and v['alarm_topic']==f'arn:aws:sns:eu-west-2:{ACCOUNT}:mk-aws-stg-alerts'
            and re.fullmatch(f'arn:aws:acm:eu-west-2:{ACCOUNT}:certificate/[0-9a-f-]{{36}}',v['certificate']), 'Isolation')
    require(set(v['digests'])==COMPONENTS and v['digests']==receipt['digests'] and
            all(re.fullmatch('sha256:[0-9a-f]{64}',d) for d in v['digests'].values()),'Release mismatch')
    identity,=[x['values'] for x in plan['planned_values']['root_module']['resources']
               if x['address']=='data.aws_caller_identity.current']
    require(identity['account_id']==ACCOUNT and (identity['arn'].startswith(
        f'arn:aws:sts::{ACCOUNT}:assumed-role/mk-aws-stg-deploy/') or re.fullmatch(
        f'arn:aws:sts::{ACCOUNT}:assumed-role/mk-aws-stg-ci-plan/mk-[0-9]+',identity['arn'])),'Identity')
    stage=v.get('continuous_stage','off')
    require(stage in ('off','prepare'),'Initial plan cannot activate services')
    scope=dict(SCOPE)
    if stage=='prepare':
        scope.update(PRIVATE)
        seconds=v['worker_seconds']
        projected=123.88-0.66+(20865*seconds-5241*90)*0.02175/3600+744*(0.02646+0.0084*0.10-0.04656/2)+1.10
        require(seconds>=60 and projected<=v['reviewed_monthly_usd']<=150/1.10,'Monthly limit')
    rows={}
    for x in plan['resource_changes']:
        if x['mode']=='data':
            require(x['change']['actions'] in (['no-op'],['read']), 'Data operation')
            continue
        a=x['address']
        key=family(a)
        c=x['change']
        r=c['after']
        reg=key=='aws_ecr_repository.component'
        require(x['mode']=='managed' and a not in rows and key in scope and not x.get('previous_address')
                and not c.get('importing') and c['actions']==(['no-op'] if reg else ['create']), 'Resource diff')
        if reg:
            n=x['index']
            require(n in COMPONENTS and a==f'aws_ecr_repository.component["{n}"]' and
                    r['arn']==f'arn:aws:ecr:eu-west-2:{ACCOUNT}:repository/mk-aws-stg/{n}' and
                    r['image_tag_mutability']=='IMMUTABLE' and r['image_scanning_configuration'][0]['scan_on_push'] is True
                    and r['encryption_configuration'][0]['encryption_type']=='AES256' and not r.get('force_delete'),'ECR')
        if key=='aws_db_instance.db':
            require(r['engine']=='postgres' and r['engine_version']=='17' and r['publicly_accessible'] is False
                    and r['storage_encrypted'] and r['deletion_protection'] and r['manage_master_user_password']
                    and r['backup_retention_period']>=7 and r['skip_final_snapshot'] is False,'RDS')
        if key=='aws_s3_bucket_versioning.app':
            require(r['versioning_configuration'][0]['status']=='Enabled','Versioning')
        if key=='aws_s3_bucket_public_access_block.app':
            require(all(r[k] is True for k in ('block_public_acls','block_public_policy','ignore_public_acls','restrict_public_buckets')),'Public access')
        if key.startswith('aws_iam_role.'):
            suffix={'clock':'timer','timer':'timer','task':'task','execution':'execution'}[x['name']]
            require(r['permissions_boundary']==f'arn:aws:iam::{ACCOUNT}:policy/mk-aws-stg-{suffix}-boundary','Boundary')
        if key.startswith('module.dispatch.aws_sqs_queue.'):
            require(r['fifo_queue'] and r['sqs_managed_sse_enabled'],'Queue')
        if key.startswith('aws_scheduler_schedule.'):
            require(r['state']=='DISABLED','Schedule')
        if key=='aws_ecs_service.app':
            require(r['desired_count']==0,'Activation')
        if key=='aws_lb.inside':
            require(r['internal'] is True and r['enable_deletion_protection'] is True,'Private ingress')
        if key=='aws_route53_zone.inside':
            require(r['name']=='aws-staging.matrixkeep.com' and len(r['vpc'])==1,'Private zone')
        if key=='aws_route53_record.inside':
            require(r['name']=='aws-staging.matrixkeep.com' and r['type']=='A','Staging alias')
        if key.startswith('module.edge'):
            require(r['priority']==1 and r['action'][0]['type']=='fixed-response' and
                    r['action'][0]['fixed_response'][0]['status_code']=='404' and
                    r['condition'][0]['http_header']==[dict(http_header_name='X-Finops-Tick',values=['*'])],'Reject public tick')
        if key in ('aws_lb_listener.https','aws_lb_listener.inside'):
            require(r['protocol']=='HTTPS' and r['certificate_arn']==v['certificate'],'Listener')
        rows[a]=c['actions'][0]
    require(Counter(family(a) for a in rows)==scope,'Unexpected inventory')
    return dict(reviewOnly=True,actions=dict(Counter(rows.values())),inventory=rows,
                release=approved,dispatchIntegrated=False)

if __name__=='__main__':
    try:
        _,saved,receipt,approved=sys.argv
        path=Path(saved).resolve(strict=True)
        def checksum():
            return hashlib.sha256(path.read_bytes()).hexdigest()
        before=checksum()
        raw=subprocess.check_output(['terraform','show','-json',str(path)],stderr=subprocess.DEVNULL,timeout=120)
        result=assess(json.loads(raw),json.loads(Path(receipt).read_bytes()),approved)
        require(before==checksum(),'Plan changed')
        print(json.dumps(dict(result,planSHA256=before),indent=2))
    except Exception:
        sys.exit('Review blocked. Check trusted release receipt, original private plan and staging scope locally.')
