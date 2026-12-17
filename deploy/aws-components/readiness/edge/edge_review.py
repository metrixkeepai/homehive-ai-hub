"""Additional checks on the in-memory private staging plan. Never log plan data."""
import ipaddress

GUARD = "module.edge.aws_lb_listener_rule.reject_finops"
HOST = "aws-staging.matrixkeep.com"

def require(ok):
    if not ok:
        raise ValueError("Staging cutover guard mismatch")

def only(items):
    item, = items
    return item

def conditions(rule):
    result = {}
    for item in rule["condition"]:
        key, value = only([(k,v) for k,v in item.items() if v])
        require(key not in result)
        result[key] = only(value)
    return result

def verify_edge(plan):
    tester = plan["variables"]["tester_ipv4"]["value"]
    net = ipaddress.IPv4Network(tester)
    require(net.prefixlen == 32 and net.network_address.is_global and not net.network_address.is_multicast)
    rows = [r for r in plan["resource_changes"] if r.get("type") == "aws_lb_listener_rule"]
    require(len(rows) == 3 and all(r["change"]["actions"] == ["create"] for r in rows))
    rules = {row["address"]:row["change"]["after"] for row in rows}
    guard = rules[GUARD]
    action = only(guard["action"])
    require(guard["priority"] == 1 and action["type"] == "fixed-response")
    require(only(action["fixed_response"])["status_code"] == "404")
    headers = conditions(guard)
    require(set(headers) == {"http_header"})
    require(headers["http_header"]["http_header_name"].lower() == "x-finops-tick")
    require(headers["http_header"]["values"] == ["*"])
    for target, priority, path in [("web",20,"/*"),("storage",10,"/storage/v1/*")]:
        route = rules['aws_lb_listener_rule.route["' + target + '"]']
        require(route["priority"] == priority and only(route["action"])["type"] == "forward")
        cond = conditions(route)
        require(set(cond) == {"host_header","path_pattern","source_ip"})
        require(cond["host_header"]["values"] == [HOST])
        require(cond["source_ip"]["values"] == [tester] and cond["path_pattern"]["values"] == [path])
