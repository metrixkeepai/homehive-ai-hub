import unittest
from edge_review import GUARD,HOST,verify_edge

class Edge(unittest.TestCase):
    def setUp(self):
        self.rows=[]
        self.plan={"variables":{"tester_ipv4":{"value":"8.8.8.8/32"}},"resource_changes":self.rows}
        def rule(address,priority,action,**conditions):
            after=dict(priority=priority,action=[action],condition=[{k:[v]} for k,v in conditions.items()])
            self.rows.append(dict(type="aws_lb_listener_rule",address=address,change=dict(actions=["create"],after=after)))
            return after
        self.guard=rule(GUARD,1,{"type":"fixed-response","fixed_response":[{"status_code":"404"}]},
                        http_header=dict(http_header_name="X-Finops-Tick",values=["*"]))
        for target,p,path in [("web",20,"/*"),("storage",10,"/storage/v1/*")]:
            self.forward=rule(f'aws_lb_listener_rule.route["{target}"]',p,{"type":"forward"},
                source_ip=dict(values=["8.8.8.8/32"]),host_header=dict(values=[HOST]),path_pattern=dict(values=[path]))
    def test_review(self):
        verify_edge(self.plan)
    def test_widened_source(self):
        self.forward["condition"][0]["source_ip"][0]["values"]=["0.0.0.0/0"]
        with self.assertRaises(ValueError):
            verify_edge(self.plan)
    def test_higher_priority(self):
        self.guard["priority"]=21
        with self.assertRaises(ValueError):
            verify_edge(self.plan)
    def test_extra_route(self):
        self.rows.append(self.rows[1])
        with self.assertRaises(ValueError):
            verify_edge(self.plan)
