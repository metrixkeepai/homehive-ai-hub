terraform {
  required_version = ">= 1.11, < 2.0"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }
  backend "s3" {
    allowed_account_ids = ["093466102726"]
    bucket              = "mk-aws-stg-state-093466102726-eu-west-2"
    key                 = "matrixkeep/aws-staging/core.tfstate"
    region              = "eu-west-2"
    encrypt             = true
    use_lockfile        = true
  }
}
variable "account" {
  type    = string
  default = "093466102726"
  validation {
    condition     = var.account == "093466102726"
    error_message = "Use the verified staging account ID."
  }
}
variable "certificate" {
  default = null
  type    = string
  validation {
    condition     = var.certificate == null || can(regex("^arn:aws:acm:eu-west-2:093466102726:certificate/[a-f0-9-]{36}$", var.certificate))
    error_message = "Require a London member-account certificate."
  }
}
variable "alarm_topic" {
  type = string
  validation {
    condition     = var.alarm_topic == "arn:aws:sns:eu-west-2:093466102726:mk-aws-stg-alerts"
    error_message = "Require the staging alarm topic."
  }
}
variable "approved" {
  type    = bool
  default = false
}
locals {
  name   = "mk-aws-stg"
  host   = "aws-staging.matrixkeep.com"
  origin = "https://${local.host}"
  tags   = { Project = "MatrixKeep", Environment = "aws-staging", ManagedBy = "Terraform", CostCentre = "MK-AWS-STG" }
}
provider "aws" {
  region              = "eu-west-2"
  allowed_account_ids = ["093466102726"]
  default_tags { tags = local.tags }
}
data "aws_caller_identity" "current" {}
data "aws_availability_zones" "available" { state = "available" }
resource "aws_vpc" "this" {
  cidr_block           = "10.184.0.0/20"
  enable_dns_hostnames = true
  tags                 = { Name = local.name }
  lifecycle {
    prevent_destroy = true
    precondition {
      condition     = var.approved && data.aws_caller_identity.current.account_id == "093466102726" && (startswith(data.aws_caller_identity.current.arn, "arn:aws:sts::093466102726:assumed-role/mk-aws-stg-deploy/") || can(regex("^arn:aws:sts::093466102726:assumed-role/mk-aws-stg-ci-plan/mk-[0-9]+$", data.aws_caller_identity.current.arn)))
      error_message = "Only the dedicated deploy session after owner approval may plan infrastructure."
    }
  }
}
resource "aws_subnet" "zone" {
  count                   = 4
  vpc_id                  = aws_vpc.this.id
  availability_zone       = data.aws_availability_zones.available.names[count.index % 2]
  cidr_block              = cidrsubnet(aws_vpc.this.cidr_block, 4, count.index)
  map_public_ip_on_launch = false
  tags                    = { Name = "${local.name}-${count.index < 2 ? "edge" : "db"}-${count.index}" }
}
resource "aws_internet_gateway" "edge" { vpc_id = aws_vpc.this.id }
resource "aws_route_table" "edge" {
  vpc_id = aws_vpc.this.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.edge.id
  }
}
resource "aws_route_table_association" "edge" {
  count          = 2
  subnet_id      = aws_subnet.zone[count.index].id
  route_table_id = aws_route_table.edge.id
}
resource "aws_security_group" "sg" {
  for_each = toset(["alb", "app", "db", "jobs", "mail"])
  name     = "${local.name}-${each.key}"
  vpc_id   = aws_vpc.this.id
}
resource "aws_vpc_security_group_ingress_rule" "https" {
  security_group_id = aws_security_group.sg["alb"].id
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}
locals {
  pairs = { proxy = ["alb", "app", 8081], app = ["app", "db", 5432], jobs = ["jobs", "db", 5432], mail = ["mail", "db", 5432] }
}
resource "aws_vpc_security_group_ingress_rule" "internal" {
  for_each                     = local.pairs
  security_group_id            = aws_security_group.sg[each.value[1]].id
  referenced_security_group_id = aws_security_group.sg[each.value[0]].id
  from_port                    = each.value[2]
  to_port                      = each.value[2]
  ip_protocol                  = "tcp"
}
resource "aws_vpc_security_group_egress_rule" "internal" {
  for_each                     = local.pairs
  security_group_id            = aws_security_group.sg[each.value[0]].id
  referenced_security_group_id = aws_security_group.sg[each.value[1]].id
  from_port                    = each.value[2]
  to_port                      = each.value[2]
  ip_protocol                  = "tcp"
}
resource "aws_vpc_security_group_egress_rule" "external" {
  for_each          = { app = ["app", 443], smtp = ["mail", 587], mail = ["mail", 443], jobs = ["jobs", 443], auth = ["app", 587] }
  security_group_id = aws_security_group.sg[each.value[0]].id
  from_port         = each.value[1]
  to_port           = each.value[1]
  ip_protocol       = "tcp"
  cidr_ipv4         = "0.0.0.0/0"
}
resource "aws_db_subnet_group" "private" {
  name       = local.name
  subnet_ids = slice(aws_subnet.zone[*].id, 2, 4)
}
resource "aws_db_parameter_group" "db" {
  name   = "${local.name}-tls"
  family = "postgres17"
  parameter {
    name  = "timezone"
    value = "UTC"
  }
  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
}
resource "aws_db_instance" "db" {
  identifier                  = "${local.name}-db"
  engine                      = "postgres"
  engine_version              = "17"
  parameter_group_name        = aws_db_parameter_group.db.name
  instance_class              = "db.t4g.micro"
  allocated_storage           = 20
  storage_type                = "gp3"
  storage_encrypted           = true
  db_name                     = "matrixkeep"
  username                    = "mk_owner"
  manage_master_user_password = true
  publicly_accessible         = false
  db_subnet_group_name        = aws_db_subnet_group.private.name
  vpc_security_group_ids      = [aws_security_group.sg["db"].id]
  backup_retention_period     = 7
  deletion_protection         = true
  skip_final_snapshot         = false
  final_snapshot_identifier   = "${local.name}-final"
  copy_tags_to_snapshot       = true
  lifecycle { prevent_destroy = true }
}
resource "aws_s3_bucket" "app" {
  bucket        = "${local.name}-objects-${var.account}-eu-west-2"
  force_destroy = false
  lifecycle { prevent_destroy = true }
}
resource "aws_s3_bucket_public_access_block" "app" {
  bucket                  = aws_s3_bucket.app.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}
resource "aws_s3_bucket_versioning" "app" {
  bucket = aws_s3_bucket.app.id
  versioning_configuration { status = "Enabled" }
}
resource "aws_s3_bucket_server_side_encryption_configuration" "app" {
  bucket = aws_s3_bucket.app.id
  rule {
    apply_server_side_encryption_by_default { sse_algorithm = "AES256" }
  }
}
resource "aws_s3_bucket_policy" "tls" {
  bucket = aws_s3_bucket.app.id
  policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Deny", Principal = "*", Action = "s3:*", Resource = [aws_s3_bucket.app.arn, "${aws_s3_bucket.app.arn}/*"], Condition = { Bool = { "aws:SecureTransport" = "false" } } }] })
}
