import unittest
from listener_receipt import HOST, PREFIX, ROUTES, verify


class ListenerReceipt(unittest.TestCase):
    def setUp(self):
        self.listener = PREFIX + "listener/app/mk-aws-stg/" + "a"*16 + "/" + "b"*16
        self.certificate = "arn:aws:acm:eu-west-2:093466102726:certificate/00000000-0000-0000-0000-000000000001"
        self.web = PREFIX + "targetgroup/mk-aws-stg-web/" + "c"*16
        self.storage = PREFIX + "targetgroup/mk-aws-stg-storage/" + "d"*16
        self.tester = "8.8.8.8/32"
        deny = [{"Type": "fixed-response", "FixedResponseConfig": {"StatusCode": "404"}}]
        self.listeners = {"Listeners": [dict(ListenerArn=self.listener, Protocol="HTTPS", Port=443,
                           SslPolicy="ELBSecurityPolicy-TLS13-1-2-2021-06",
                           Certificates=[dict(CertificateArn=self.certificate)], DefaultActions=deny)]}
        self.rules = {"Rules": []}
        def add(priority, cond, action):
            arn = self.listener.replace(":listener/", ":listener-rule/") + "/%016x" % len(self.rules["Rules"])
            row = dict(Priority=priority, RuleArn=arn, IsDefault=priority=="default", Conditions=cond, Actions=action)
            self.rules["Rules"].append(row)
            return row
        def hdr(name, value):
            return {"Field":"http-header", "HttpHeaderConfig":{"HttpHeaderName":name, "Values":[value]}}
        add("default", [], deny)
        self.guard = add("1", [hdr("X-Finops-Tick", "*")], deny)
        self.routes = {}
        for priority, (path, header, service) in ROUTES.items():
            cond = [dict(Field="host-header", HostHeaderConfig=dict(Values=[HOST])),
                    dict(Field="path-pattern", PathPatternConfig=dict(Values=[path]))]
            if header:
                cond.extend([hdr(header, "?*"),dict(Field="http-request-method",HttpRequestMethodConfig=dict(Values=["POST"]))])
            else:
                cond.append(dict(Field="source-ip",SourceIpConfig=dict(Values=[self.tester])))
            target = self.web if service == "web" else self.storage
            self.routes[priority] = add(priority, cond, [dict(Type="forward", TargetGroupArn=target,
                         ForwardConfig=dict(TargetGroups=[dict(TargetGroupArn=target,Weight=1)]))])

    def review(self):
        verify(self.listeners, self.rules, self.listener, self.certificate, self.web, self.storage, self.tester)

    def test_match(self):
        self.review()

    def test_unreviewed_regexp(self):
        self.routes["4"]["Conditions"][1]["PathPatternConfig"]["RegexValues"] = [".*"]
        self.assertRaises(ValueError, self.review)

    def test_dispatch_header(self):
        self.guard["Conditions"][0]["HttpHeaderConfig"]["HttpHeaderName"] = "Other"
        self.assertRaises(ValueError, self.review)

    def test_wide_paths(self):
        self.routes["5"]["Conditions"][1]["PathPatternConfig"]["Values"] = ["/api/internal/*"]
        self.assertRaises(ValueError, self.review)

    def test_secondary_target(self):
        self.routes["5"]["Actions"][0]["ForwardConfig"]["TargetGroups"].append(dict(TargetGroupArn=self.storage))
        self.assertRaises(ValueError, self.review)

    def test_rewrite(self):
        self.routes["4"]["Transforms"] = [dict(Type="url-rewrite")]
        self.assertRaises(ValueError, self.review)

    def test_unrestricted_storage(self):
        self.routes["10"]["Conditions"].pop()
        self.assertRaises(ValueError, self.review)

    def test_pagination(self):
        self.rules["NextMarker"] = "partial"
        self.assertRaises(ValueError, self.review)

    def test_cert_drift(self):
        self.listeners["Listeners"][0]["Certificates"][0]["CertificateArn"] += "a"
        self.assertRaises(ValueError, self.review)
