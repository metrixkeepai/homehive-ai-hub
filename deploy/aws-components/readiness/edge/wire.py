"""Generate an offline review tree in a NEW directory. Never edit or provision the original."""
from pathlib import Path
import shutil
import sys

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parents[2]

def change(text, anchor, replacement):
    if text.count(anchor) != 1:
        raise ValueError("Source drift, review before integrating")
    return text.replace(anchor, replacement)

def wire(out):
    out = out.resolve()
    if out.is_relative_to(SOURCE.parent):
        raise ValueError("Use a new directory outside the checkout")
    aws = SOURCE / "aws"
    plan = SOURCE / "aws-components/planning"
    tf = (aws / "tasks.tf").read_text()
    start = 'resource "aws_ecs_task_definition" "task" {'
    tf = change(tf,start,'''module "edge" {
  source       = "../aws-components/readiness/edge"
  listener_arn = aws_lb_listener.https.arn
  web_names    = concat(keys(local.config.web), local.settings.web)
}

''' + start)
    tf = change(tf, 'in local.config[c] :', 'in merge(local.config[c], c == "web" ? module.edge.web_guard : {}) :')
    tf = change(tf, '  for_each     = aws_lb_target_group.http', '''  depends_on   = [module.edge]
  for_each     = aws_lb_target_group.http''')
    code = (plan / "review_plan.py").read_text()
    code = change(code, 'SCOPE = {','from edge_review import verify_edge, GUARD\nSCOPE = {\n    GUARD: 1,')
    code = change(code, '    rows={}', '    verify_edge(plan)\n    rows={}')
    test = (plan / "test_review_plan.py").read_text()
    test = change(test, '        for key,count in m.SCOPE.items():', '''        from test_edge_review import Edge
        fixture = Edge()
        fixture.setUp()
        rows.extend(dict(row,mode="managed") for row in fixture.rows)
        for key,count in m.SCOPE.items():
            if key in {m.GUARD, "aws_lb_listener_rule.route"}:
                continue''')
    test = change(test, "'create':115", "'create':116")
    out.mkdir(mode=0o700)
    dest = out / "deploy"
    for folder in (aws, SOURCE / "aws-components"):
        for source in folder.rglob("*"):
            relative = source.relative_to(SOURCE)
            if ".terraform" in relative.parts or not source.is_file():
                continue
            if source.suffix not in {".tf", ".hcl", ".tftpl"}:
                continue
            if source.resolve() != source:
                raise ValueError("Symlink in Terraform inputs")
            target = dest/relative
            target.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(source,target)
    (dest/'aws/tasks.tf').write_text(tf)
    planning = dest / "aws-components/planning"
    planning.mkdir(parents=True,exist_ok=True)
    (planning/'review_plan.py').write_text(code)
    (planning/'test_review_plan.py').write_text(test)
    for name in ("edge_review.py","test_edge_review.py"):
        shutil.copyfile(HERE/name,planning/name)

if __name__ == "__main__":
    wire(Path(sys.argv[1]))
