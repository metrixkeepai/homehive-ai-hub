# A component image includes its pinned config/entrypoint. No floating tags.
variable "digests" {
  default = {}
  type    = map(string)
  validation {
    condition     = alltrue([for v in values(var.digests) : can(regex("^sha256:[a-f0-9]{64}$", v))])
    error_message = "Pin every component to its ECR digest."
  }
}
locals {
  groups     = { web = ["gateway", "web", "auth", "rest"], storage = ["files", "storage"], mail = ["mail"], connector = ["connector"], tick = ["tick"], migrate = ["migrate"] }
  components = toset(flatten(values(local.groups)))
  settings = {
    web       = ["SUPABASE_PUBLISHABLE_KEY", "VITE_SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SERVICE_ROLE_KEY", "OPENAI_API_KEY", "NANGO_API_KEY", "NANGO_WEBHOOK_SIGNING_KEY", "APP_USER_CONNECTION_KEY_SECRET", "MEMBERSHIP_OUTBOX_KEY", "GOOGLE_CONNECTOR_CLIENT_ID", "GOOGLE_CONNECTOR_CLIENT_SECRET", "MICROSOFT_CONNECTOR_CLIENT_ID", "MICROSOFT_CONNECTOR_CLIENT_SECRET", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "VITE_PAYMENTS_CLIENT_TOKEN"]
    auth      = ["GOTRUE_DB_DATABASE_URL", "GOTRUE_JWT_SECRET", "GOTRUE_SMTP_HOST", "GOTRUE_SMTP_USER", "GOTRUE_SMTP_PASS", "GOTRUE_SMTP_ADMIN_EMAIL"]
    rest      = ["PGRST_DB_URI", "PGRST_JWT_SECRET"]
    storage   = ["DATABASE_URL", "AUTH_JWT_SECRET", "ANON_KEY", "SERVICE_KEY"]
    gateway   = []
    files     = []
    mail      = ["MAIL_DATABASE_URL", "MATRIXKEEP_SMTP_HOST", "MATRIXKEEP_SMTP_PASSWORD", "MATRIXKEEP_SMTP_USER", "MATRIXKEEP_MAIL_QA_RECIPIENT", "MEMBERSHIP_OUTBOX_KEY"]
    connector = ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_PUBLISHABLE_KEY", "APP_USER_CONNECTION_KEY_SECRET", "OPENAI_API_KEY", "GOOGLE_CONNECTOR_CLIENT_ID", "GOOGLE_CONNECTOR_CLIENT_SECRET", "MICROSOFT_CONNECTOR_CLIENT_ID", "MICROSOFT_CONNECTOR_CLIENT_SECRET"]
    migrate   = ["DATABASE_MIGRATION_URL"]
    tick      = ["TICK_DATABASE_URL"]
  }
  common = { APP_ENV = "staging", APP_ORIGIN = local.origin, VITE_APP_ORIGIN = local.origin, SUPABASE_URL = local.origin, VITE_SUPABASE_URL = local.origin, NANGO_ENVIRONMENT = "dev" }
  config = {
    web       = merge(local.common, { STRIPE_ENVIRONMENT = "sandbox", PAYMENTS_ENABLED = tostring(local.accepting), AWS_QUEUE_MODE = "scheduled", HTTPS_VERIFIED = "true", PORT = "8080" })
    gateway   = {}
    files     = {}
    auth      = { GOTRUE_API_HOST = "127.0.0.1", GOTRUE_API_PORT = "9999", API_EXTERNAL_URL = local.origin, GOTRUE_SITE_URL = local.origin, GOTRUE_DB_DRIVER = "postgres", GOTRUE_MAILER_AUTOCONFIRM = "false", GOTRUE_EXTERNAL_EMAIL_ENABLED = "true", GOTRUE_MAILER_URLPATHS_INVITE = "/auth/v1/verify", GOTRUE_MAILER_URLPATHS_CONFIRMATION = "/auth/v1/verify", GOTRUE_MAILER_URLPATHS_RECOVERY = "/auth/v1/verify", GOTRUE_MAILER_URLPATHS_EMAIL_CHANGE = "/auth/v1/verify", GOTRUE_JWT_ISSUER = local.origin, GOTRUE_DB_MAX_POOL_SIZE = "6", GOTRUE_DB_MAX_IDLE_POOL_SIZE = "2", GOTRUE_SMTP_PORT = "587", GOTRUE_JWT_AUD = "authenticated", GOTRUE_JWT_DEFAULT_GROUP_NAME = "authenticated", GOTRUE_JWT_ADMIN_ROLES = "service_role" }
    rest      = { PGRST_DB_POOL = "6", PGRST_SERVER_HOST = "127.0.0.1", PGRST_DB_SCHEMAS = "public", PGRST_DB_ANON_ROLE = "anon" }
    storage   = { STORAGE_BACKEND = "s3", GLOBAL_S3_BUCKET = aws_s3_bucket.app.id, REGION = "eu-west-2", TENANT_ID = local.name, STORAGE_PUBLIC_URL = local.origin, REQUEST_ALLOW_X_FORWARDED_PATH = "true", AWS_DEFAULT_REGION = "eu-west-2" }
    mail      = { APP_ENV = "staging", AWS_DB_HOST = aws_db_instance.db.address, MATRIXKEEP_SMTP_PORT = "587" }
    migrate   = { APP_ENV = "staging", AWS_DB_HOST = aws_db_instance.db.address }
    tick      = { APP_ENV = "staging", AWS_DB_HOST = aws_db_instance.db.address }
    connector = merge(local.common, { AWS_QUEUE_MODE = "scheduled" })
  }
}
resource "aws_ecs_cluster" "app" { name = local.name }
resource "aws_ecr_repository" "component" {
  for_each             = local.components
  name                 = "${local.name}/${each.key}"
  image_tag_mutability = "IMMUTABLE"
  force_delete         = false
  encryption_configuration { encryption_type = "AES256" }
  image_scanning_configuration { scan_on_push = true }
  lifecycle {
    prevent_destroy = true
    precondition {
      condition     = data.aws_caller_identity.current.account_id == "093466102726" && (startswith(data.aws_caller_identity.current.arn, "arn:aws:sts::093466102726:assumed-role/mk-aws-stg-deploy/") || can(regex("^arn:aws:sts::093466102726:assumed-role/mk-aws-stg-ci-plan/mk-[0-9]+$", data.aws_caller_identity.current.arn)))
      error_message = "ECR requires the member deploy session."
    }
  }
}
resource "aws_secretsmanager_secret" "config" {
  for_each                = { for k, v in local.settings : k => v if length(v) > 0 }
  name                    = "/${local.name}/${each.key}"
  recovery_window_in_days = 14
  lifecycle { prevent_destroy = true }
}
resource "aws_cloudwatch_log_group" "task" {
  for_each          = local.groups
  name              = "/ecs/${local.name}/${each.key}"
  retention_in_days = 14
}
locals {
  task_trust = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Principal = { Service = "ecs-tasks.amazonaws.com" }, Action = "sts:AssumeRole", Condition = { StringEquals = { "aws:SourceAccount" = var.account }, ArnLike = { "aws:SourceArn" = "arn:aws:ecs:eu-west-2:${var.account}:*" } } }] })
}
resource "aws_iam_role" "task" {
  permissions_boundary = "arn:aws:iam::093466102726:policy/mk-aws-stg-task-boundary"
  for_each             = local.groups
  name                 = "${local.name}-task-${each.key}"
  assume_role_policy   = local.task_trust
}
resource "aws_iam_role" "execution" {
  permissions_boundary = "arn:aws:iam::093466102726:policy/mk-aws-stg-execution-boundary"
  for_each             = local.groups
  name                 = "${local.name}-exec-${each.key}"
  assume_role_policy   = local.task_trust
}
resource "aws_iam_role_policy" "execution" {
  for_each = local.groups
  role     = aws_iam_role.execution[each.key].id
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["ecr:GetAuthorizationToken"], Resource = "*" },
    { Effect = "Allow", Action = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer", "ecr:BatchCheckLayerAvailability"], Resource = [for c in each.value : aws_ecr_repository.component[c].arn] },
    { Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = [for c in each.value : aws_secretsmanager_secret.config[c].arn if length(local.settings[c]) > 0] },
    { Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = "${aws_cloudwatch_log_group.task[each.key].arn}:*" }
  ] })
}
resource "aws_iam_role_policy" "objects" {
  role = aws_iam_role.task["storage"].id
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["s3:ListBucket", "s3:GetBucketLocation", "s3:ListBucketMultipartUploads"], Resource = aws_s3_bucket.app.arn },
    { Effect = "Allow", Action = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"], Resource = "${aws_s3_bucket.app.arn}/*" }
  ] })
}
resource "aws_ecs_task_definition" "task" {
  lifecycle { create_before_destroy = true }
  skip_destroy             = true
  for_each                 = local.groups
  family                   = "${local.name}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = each.key == "web" ? (local.continuous ? "512" : "1024") : "256"
  memory                   = each.key == "web" ? "2048" : "1024"
  execution_role_arn       = aws_iam_role.execution[each.key].arn
  task_role_arn            = aws_iam_role.task[each.key].arn
  container_definitions = jsonencode([for c in each.value : {
    name             = c, essential = true, image = "${aws_ecr_repository.component[c].repository_url}@${var.digests[c]}",
    portMappings     = contains(["gateway", "files"], c) ? [{ containerPort = 8081, protocol = "tcp" }] : [],
    environment      = [for k, v in merge(local.config[c], c == "web" && local.continuous ? module.edge[0].web_guard : {}) : { name = k, value = tostring(v) }],
    secrets          = [for s in local.settings[c] : { name = s, valueFrom = "${aws_secretsmanager_secret.config[c].arn}:${s}::" }],
    logConfiguration = { logDriver = "awslogs", options = { "awslogs-group" = aws_cloudwatch_log_group.task[each.key].name, "awslogs-region" = "eu-west-2", "awslogs-stream-prefix" = c } }
  }])
}
resource "aws_lb" "app" {
  name                       = local.name
  subnets                    = slice(aws_subnet.zone[*].id, 0, 2)
  security_groups            = [aws_security_group.sg["alb"].id]
  idle_timeout               = 360
  drop_invalid_header_fields = true
  enable_deletion_protection = true
}
resource "aws_lb_target_group" "http" {
  for_each    = toset(["web", "storage"])
  name        = "${local.name}-${each.key}"
  port        = 8081
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = aws_vpc.this.id
  health_check {
    path    = "/health/ready"
    matcher = "200"
  }
}
resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.app.arn
  port              = 443
  protocol          = "HTTPS"
  lifecycle {
    precondition {
      condition     = var.certificate != null
      error_message = "A verified staging ACM ARN is required."
    }
  }
  certificate_arn = var.certificate
  ssl_policy      = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  default_action {
    type = "fixed-response"
    fixed_response {
      content_type = "text/plain"
      status_code  = "404"
    }
  }
}
resource "aws_lb_listener_rule" "route" {
  for_each     = aws_lb_target_group.http
  listener_arn = aws_lb_listener.https.arn
  priority     = each.key == "web" ? 20 : 10
  action {
    type             = "forward"
    target_group_arn = each.value.arn
  }
  condition {
    host_header { values = [local.host] }
  }
  condition {
    source_ip { values = [var.tester_ipv4] }
  }
  condition {
    path_pattern { values = [each.key == "web" ? "/*" : "/storage/v1/*"] }
  }
}
resource "aws_ecs_service" "app" {
  for_each        = aws_lb_target_group.http
  name            = "${local.name}-${each.key}"
  cluster         = aws_ecs_cluster.app.id
  task_definition = aws_ecs_task_definition.task[each.key].arn
  desired_count   = local.serving ? 1 : 0
  launch_type     = "FARGATE"
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  network_configuration {
    subnets          = slice(aws_subnet.zone[*].id, 0, 2)
    security_groups  = [aws_security_group.sg["app"].id]
    assign_public_ip = true
  }
  load_balancer {
    target_group_arn = each.value.arn
    container_name   = each.key == "web" ? "gateway" : "files"
    container_port   = 8081
  }
  dynamic "load_balancer" {
    for_each = local.continuous ? [1] : []
    content {
      target_group_arn = aws_lb_target_group.inside[each.key].arn
      container_name   = each.key == "web" ? "gateway" : "files"
      container_port   = 8081
    }
  }
  depends_on = [aws_lb_listener_rule.route, aws_iam_role_policy.execution, aws_lb_listener_rule.inside, aws_route53_record.inside, module.edge]
}

variable "tester_ipv4" {
  description = "Single approved tester /32. TEST-NET-1 blocks normal Internet clients by default."
  type        = string
  default     = "192.0.2.1/32"
  validation {
    condition     = can(cidrnetmask(var.tester_ipv4)) && endswith(var.tester_ipv4, "/32")
    error_message = "An individual IPv4 address is required."
  }
}
