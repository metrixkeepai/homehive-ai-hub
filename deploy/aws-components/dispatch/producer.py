"""Dormant staging-only five-minute SQS producer. Never claims business rows."""
from contextlib import closing
from datetime import datetime, timezone
import json
import os
import re
import time

from queue_dispatch import ACCOUNT, REGION, PREFIX, ECS, sweep

ALIAS = f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{PREFIX}-sweep:live"
CLUSTER = ECS + "cluster/" + PREFIX
WEB = ECS + f"service/{PREFIX}/{PREFIX}-web"
SCHEDULE = f"arn:aws:scheduler:{REGION}:{ACCOUNT}:schedule/{PREFIX}/{PREFIX}-sweep"
SECRET = f"arn:aws:secretsmanager:{REGION}:{ACCOUNT}:secret:/{PREFIX}/dispatch-"


def validate(event, context):
    if (context.invoked_function_arn != ALIAS or os.getenv("AWS_REGION") != REGION
            or os.getenv("SWEEP_APPROVED") != "true"
            or os.getenv("LEGACY_TIMERS_DISABLED") != "true"):
        raise RuntimeError("Producer not activated")
    if (not isinstance(event, dict) or set(event) != {"schedule", "time"}
            or event["schedule"] != SCHEDULE):
        raise ValueError("Unexpected schedule")
    when = datetime.strptime(event["time"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    slot = int(when.timestamp())
    if slot % 300 or not 0 <= time.time() - slot < 240:
        raise ValueError("Outside current dispatch slot")
    host, secret = os.environ["AWS_DB_HOST"], os.environ["DISPATCH_SECRET_ARN"]
    if (not re.fullmatch(r"mk-aws-stg-db\.[a-z0-9]+\.eu-west-2\.rds\.amazonaws\.com", host)
            or not re.fullmatch(re.escape(SECRET) + r"[a-zA-Z0-9]{6}", secret)):
        raise ValueError("Unapproved staging database or secret")
    return slot, host, secret


class GuardedSender:
    """Check ECS only when a connector wake is due. Independent mail can proceed."""
    def __init__(self, client, slot):
        self.client = client
        self.slot = slot

    def verify_connector(self):
        revision = os.getenv("WEB_TASK", "")
        if (os.getenv("INTERNAL_API_READY") != "true" or
                not re.fullmatch(ECS + "task-definition/mk-aws-stg-web:[1-9][0-9]*", revision)):
            raise RuntimeError("Connector route not approved")
        response = self.client("ecs").describe_services(cluster=CLUSTER, services=[WEB])
        if response.get("failures") or len(response.get("services", [])) != 1:
            raise RuntimeError("Cannot verify staging API service")
        service = response["services"][0]
        deployments = service.get("deployments", [])
        if (service.get("serviceArn") != WEB or service.get("clusterArn") != CLUSTER
                or service.get("status") != "ACTIVE" or service.get("taskDefinition") != revision
                or service["desiredCount"] < 1 or service["runningCount"] != service["desiredCount"]
                or service["pendingCount"] != 0 or len(deployments) != 1
                or deployments[0].get("rolloutState") != "COMPLETED"
                or deployments[0].get("taskDefinition") != revision):
            raise RuntimeError("Staging API service unavailable")

    def send_message(self, **request):
        queue = request["MessageGroupId"]
        if (queue not in ("mail", "connector")
                or request["QueueUrl"] != f"https://sqs.{REGION}.amazonaws.com/{ACCOUNT}/{PREFIX}-{queue}.fifo"
                or request["MessageDeduplicationId"] != f"{queue}-{self.slot}"
                or request["MessageBody"] != json.dumps({"slot": self.slot})):
            raise ValueError("Invalid staging wakeup")
        if queue == "connector":
            self.verify_connector()
        if not 0 <= time.time() - self.slot < 290:
            raise RuntimeError("No safe send time remaining")
        return self.client("sqs").send_message(**request)


def handler(event, context):
    slot, host, secret = validate(event, context)
    import boto3
    import psycopg
    from botocore.config import Config

    def client(service):
        return boto3.client(service, region_name=REGION, config=Config(
            connect_timeout=2, read_timeout=4, retries={"total_max_attempts": 1}))

    stage = "secret"
    try:
        result = client("secretsmanager").get_secret_value(SecretId=secret, VersionStage="AWSCURRENT")
        password = json.loads(result["SecretString"])["password"]
        if result["ARN"] != secret or not isinstance(password, str) or not password:
            raise ValueError("Wrong credential")
        stage = "database"
        with closing(psycopg.connect(
            host=host, port=5432, user="mk_dispatch", dbname="matrixkeep",
            password=password, connect_timeout=5, sslmode="verify-full",
            sslrootcert="/opt/rds/eu-west-2-bundle.pem",
            options="-c default_transaction_read_only=on -c statement_timeout=5000 -c timezone=UTC",
        )) as connection:
            stage = "sweep"
            sent = sweep(connection, GuardedSender(client, slot))
    except Exception:
        # Never include connection details, credentials or database contents.
        # Business rows remain due. No in-handler retries after an ambiguous send.
        raise RuntimeError(f"Scheduled producer failed during {stage}") from None
    metric = {"slot": slot, "confirmedWakeups": len(sent)}
    print(json.dumps(metric))
    return metric
