"""Check AWS source bindings. These checks do not attest deployed resources."""
import re
from pathlib import Path
from unittest import TestCase
from hostname import HOST

AWS = Path(__file__).resolve().parents[2] / "aws"


def source(name):
    return re.sub(r'\s+', ' ', (AWS/name).read_text())


class Config(TestCase):
    def test_static_host(self):
        self.assertIn('host = "'+HOST+'"', source("foundation.tf"))
        self.assertIn('origin = "https://${local.host}"', source("foundation.tf"))
        for proxy in ("gateway.conf", "storage.conf"):
            for name in ("Host", "X-Forwarded-Host"):
                self.assertIn(f'proxy_set_header {name} {HOST};', source(proxy))
            self.assertIn('proxy_set_header X-Forwarded-Proto https;', source(proxy))
        tasks = source("tasks.tf")
        for key in ("APP_ORIGIN", "VITE_APP_ORIGIN", "SUPABASE_URL", "VITE_SUPABASE_URL",
                    "API_EXTERNAL_URL", "GOTRUE_SITE_URL", "GOTRUE_JWT_ISSUER", "STORAGE_PUBLIC_URL"):
            self.assertRegex(tasks, r'\b'+key+r' = local\.origin\b')
        self.assertNotRegex(tasks, r'supabase\.co|\.run\.app')
        self.assertIn("origin='https://"+HOST+"'", source("overlay.py"))

    def test_tls(self):
        tasks = source("tasks.tf")
        for required in ('certificate_arn = var.certificate', 'protocol = "HTTPS"',
                         'ssl_policy = "ELBSecurityPolicy-TLS13-1-2-2021-06"',
                         'host_header { values = [local.host] }', 'status_code = "404"'):
            self.assertIn(required, tasks)

    def test_storage(self):
        foundation = source("foundation.tf")
        for required in ('storage_encrypted = true', 'publicly_accessible = false',
                         'backup_retention_period = 7', 'skip_final_snapshot = false',
                         'name = "rds.force_ssl" value = "1"', 'name = "timezone" value = "UTC"',
                         'status = "Enabled"', '"aws:SecureTransport" = "false"',
                         'block_public_policy = true', 'block_public_acls = true',
                         'ignore_public_acls = true', 'restrict_public_buckets = true'):
            self.assertIn(required, foundation)
