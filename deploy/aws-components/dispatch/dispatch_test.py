"""Offline dispatcher contracts. No AWS clients, credentials or live acceptance."""
from types import SimpleNamespace
from unittest import TestCase, main
from unittest.mock import patch, Mock
import os, sys
import queue_dispatch as q
from test_queue_dispatch import row, env

class Dispatch(TestCase):
    def setUp(self):
        self.client = Mock()
        self.ctx = SimpleNamespace(invoked_function_arn='arn:aws:lambda:eu-west-2:093466102726:function:mk-aws-stg-dispatch:live')
        for guard in [patch.dict(sys.modules, {'boto3':SimpleNamespace(client=lambda *a, **kw:self.client),
              'botocore.config':SimpleNamespace(Config=lambda **kw:kw)}),
              patch.dict(os.environ, dict(env, AWS_REGION=q.REGION,DISPATCH_APPROVED='true'),clear=True),
              patch.object(q.time,'time',return_value=1200)]:
            guard.start()
            self.addCleanup(guard.stop)

    def invoke(self,*rows):
        return q.handler({'Records':list(rows)},self.ctx)

    def test_partial_and_stop(self):
        def run(**kwargs):
            if kwargs['clientToken']==q.prepare([row(600)],1200,env)[0][2]['clientToken']:
                return {'failures':[{'reason':'capacity'}]}
            return {'tasks':[{'taskArn':'offline','taskDefinitionArn':kwargs['taskDefinition'],'clusterArn':kwargs['cluster']}]}
        self.client.run_task.side_effect=run
        result=self.invoke(row(300),row(600),dict(row(600),messageId='dup'),row(900))
        self.assertEqual(result,{'batchItemFailures':[{'itemIdentifier':x} for x in ['600','dup','900']]})
        self.assertEqual(self.client.run_task.call_count,2)

    def test_ambiguous_timeout(self):
        self.client.run_task.side_effect=TimeoutError()
        for _ in range(2):
            with self.assertRaises(TimeoutError):
                self.invoke(row(900))
        a,b=self.client.run_task.call_args_list
        self.assertEqual(a,b)

    def test_activation_and_network(self):
        with self.assertRaises(RuntimeError):
            self.invoke(row(900,'connector'))
        os.environ['DISPATCH_APPROVED']='false'
        with self.assertRaises(RuntimeError):
            self.invoke(row(900))
        self.client.run_task.assert_not_called()

    def test_duplicate_send(self):
        self.client.send_message.return_value={'MessageId':'ok'}
        for _ in range(2):
            q.enqueue_due(self.client,'mail',1150)
        a,b=self.client.send_message.call_args_list
        self.assertEqual(a,b)
        self.assertEqual(a.kwargs['MessageDeduplicationId'],'mail-1200')
        with self.assertRaises(ValueError):
            q.enqueue_due(self.client,'mail',1201)
        self.assertEqual(self.client.send_message.call_count,2)


import producer
from unittest.mock import MagicMock

class Producer(TestCase):
    def setUp(self):
        self.ctx = SimpleNamespace(invoked_function_arn=producer.ALIAS)
        self.event = {"time":"1970-01-01T00:20:00Z", "schedule":producer.SCHEDULE}
        self.secret = producer.SECRET + "ab1C23"
        self.host = "mk-aws-stg-db.example.eu-west-2.rds.amazonaws.com"
        self.revision = q.ECS + "task-definition/mk-aws-stg-web:17"
        self.service = dict(serviceArn=producer.WEB, clusterArn=producer.CLUSTER,
            status="ACTIVE", taskDefinition=self.revision, desiredCount=1, runningCount=1,
            pendingCount=0, deployments=[dict(rolloutState="COMPLETED",taskDefinition=self.revision)])
        self.aws = Mock()
        self.aws.describe_services.return_value = {"services":[self.service]}
        self.aws.get_secret_value.return_value = {"ARN":self.secret,"SecretString":'{"password":"testonly"}'}
        self.aws.send_message.return_value = {"MessageId":"ok"}
        self.connect = MagicMock()
        self.db = self.connect.return_value
        self.cursor = self.db.cursor.return_value.__enter__.return_value
        self.cursor.fetchone.return_value = ("mk_dispatch","matrixkeep","UTC")
        self.cursor.fetchall.return_value = []
        self.boto = Mock()
        self.boto.client.return_value = self.aws
        self.config = Mock()
        for guard in [patch.dict(sys.modules, {"boto3":self.boto,
                "botocore.config":SimpleNamespace(Config=self.config),
                "psycopg":SimpleNamespace(connect=self.connect)}),
                patch.dict(os.environ, dict(AWS_REGION=q.REGION, SWEEP_APPROVED="true",
                    LEGACY_TIMERS_DISABLED="true", INTERNAL_API_READY="true",
                    WEB_TASK=self.revision, AWS_DB_HOST=self.host,
                    DISPATCH_SECRET_ARN=self.secret), clear=True),
                patch.object(q.time, "time", return_value=1220)]:
            guard.start()
            self.addCleanup(guard.stop)

    def run_sweep(self):
        return producer.handler(self.event, self.ctx)

    def test_no_access_before_approval_or_with_bad_target(self):
        for key, bad in [("SWEEP_APPROVED","false"),("LEGACY_TIMERS_DISABLED","false"),
                         ("AWS_REGION","us-east-1"),("AWS_DB_HOST","example.org"),
                         ("DISPATCH_SECRET_ARN",self.secret.replace(q.ACCOUNT,"000000000000"))]:
            with patch.dict(os.environ, {key:bad}), self.assertRaises((ValueError, RuntimeError)):
                self.run_sweep()
        with self.assertRaises(ValueError):
            producer.handler(dict(self.event,time="1970-01-01T00:15:00Z"),self.ctx)
        with self.assertRaises(ValueError):
            producer.handler(dict(self.event,queue="mail"), self.ctx)
        self.boto.client.assert_not_called()
        self.connect.assert_not_called()

    def test_idle_sweep_uses_verified_database_without_queue_or_service_calls(self):
        self.assertEqual(self.run_sweep(),{"slot":1200,"confirmedWakeups":0})
        self.assertEqual(self.connect.call_args.kwargs["sslmode"],"verify-full")
        self.assertEqual(self.connect.call_args.kwargs["user"],"mk_dispatch")
        self.db.rollback.assert_called_once()
        self.db.close.assert_called_once()
        self.aws.describe_services.assert_not_called()
        self.aws.send_message.assert_not_called()

    def test_overnight_connector_backlog_preserves_mail(self):
        self.cursor.fetchall.return_value = [("connector",1200),("mail",1200)]
        self.service.update(desiredCount=0, runningCount=0)
        with self.assertRaisesRegex(RuntimeError,"failed during sweep"):
            self.run_sweep()
        self.aws.send_message.assert_called_once()
        self.assertEqual(self.aws.send_message.call_args.kwargs["MessageGroupId"],"mail")
        self.db.close.assert_called_once()

    def test_warm_service_and_deduplication(self):
        self.cursor.fetchall.return_value = [("connector",1200)]
        for _ in range(2):
            self.assertEqual(self.run_sweep()["confirmedWakeups"],1)
        a,b = self.aws.send_message.call_args_list
        self.assertEqual(a,b)
        self.assertEqual(a.kwargs["MessageDeduplicationId"],"connector-1200")
        self.assertEqual(self.config.call_args.kwargs["retries"],{"total_max_attempts":1})

    def test_stale_revision_or_rollout_or_unverified_route_blocks_connector(self):
        self.cursor.fetchall.return_value = [("connector",1200)]
        for override in [dict(taskDefinition=self.revision+"0"),dict(pendingCount=1),dict(deployments=[])]:
            with patch.dict(self.service,override), self.assertRaises(RuntimeError):
                self.run_sweep()
        with patch.dict(os.environ,{"INTERNAL_API_READY":"false"}), self.assertRaises(RuntimeError):
            self.run_sweep()
        self.aws.send_message.assert_not_called()

    def test_uncertain_send_stops_and_redacts(self):
        self.cursor.fetchall.return_value = [("mail",1200)]
        self.aws.send_message.side_effect = TimeoutError("sensitive")
        with self.assertRaisesRegex(RuntimeError,"^Scheduled producer failed during sweep$"):
            self.run_sweep()
        self.aws.send_message.assert_called_once()
        self.db.close.assert_called_once()


from continuous_review import review, PREFIX, SCOPE, ALIAS

class ContinuousReview(TestCase):
    def setUp(self):
        self.rows=[]
        self.plan={"planned_values":{"root_module":{"child_modules":[{"resources":self.rows}]}}}

    def add(self,kind,**values):
        self.rows.append(dict(mode="managed",type="aws_"+kind,values=values))

    def test_clock_collision_and_continuous_budget(self):
        self.add("scheduler_schedule",name=PREFIX+"web-stop",state="ENABLED")
        self.add("scheduler_schedule",name=PREFIX+"mail",state="ENABLED")
        self.add("ecs_task_definition",family=PREFIX+"web",cpu="1024",memory="2048")
        self.add("ecs_task_definition",family=PREFIX+"storage",cpu="256",memory="1024")
        result=review(self.plan)
        self.assertFalse(result["approvalGranted"])
        self.assertEqual(result["modeled31DayCombinedUSD"]["pilot"],"123.88")
        for flag in ["unexpected-clock","legacy-mail","budget-pilot","schedule-sweep","function-dispatch"]:
            self.assertIn(flag,result["blockers"])

    def test_duplicate_or_partial_mapping(self):
        for name in ("mail","connector"):
            self.add("lambda_event_source_mapping",event_source_arn="arn:aws:sqs:"+SCOPE+PREFIX+name+".fifo",
                enabled=True,batch_size=10,function_name=ALIAS+"dispatch:live",
                function_response_types=["ReportBatchItemFailures"])
        self.assertNotIn("fifo-bindings",review(self.plan)["blockers"])
        self.rows[1]["values"]["enabled"]=False
        self.assertIn("fifo-bindings",review(self.plan)["blockers"])
        self.rows[1]=self.rows[0]
        self.assertIn("fifo-bindings",review(self.plan)["blockers"])

if __name__=='__main__':
    main()
