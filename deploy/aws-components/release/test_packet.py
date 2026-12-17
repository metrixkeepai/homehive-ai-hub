import unittest,base64,json
from unittest.mock import patch
import publication_packet as x
from outbound import PUBLICATION
class Packet(unittest.TestCase):
    def test_review(self):
        run='50123456789'
        base='c'*40
        sha='a'*40
        actor=dict(id=96831922)
        repo=dict(id=1414320559)
        pending=dict(environment=dict(id=30930926226),current_user_can_approve=True)
        data=dict(id=int(run),status='waiting',event='push',actor=actor,triggering_actor=actor,
             run_attempt=1,path=x.FLOW,head_branch=x.BRANCH,repository=repo,head_repository=repo,head_sha=sha)
        proof=dict(sha=sha,parents=[dict(sha=base)],files=[dict(filename=x.PATH,sha='x',status='added')])
        content=dict(sha='x',type='file',size=200,content=base64.b64encode(json.dumps(PUBLICATION).encode()))
        rule=dict(type='required_reviewers',prevent_self_review=True,reviewers=[dict(type='User',reviewer=dict(id=340979120))])
        env=dict(id=30930926226,protection_rules=[rule],deployment_branch_policy=dict(protected_branches=False,custom_branch_policies=True))
        art=dict(expired=False,workflow_run=dict(id=int(x.p.RELEASE)))
        def rows():
            return [data,dict(object=dict(sha=sha)),proof,content,[pending],env,
                    dict(branch_policies=[dict(type='branch',name=x.BRANCH)]),dict(total_count=0),dict(total_count=0),art,art]
        with patch.object(x,'gh',return_value=dict(id=340979120)),patch.object(x,'api') as a:
            a.side_effect=rows()
            self.assertEqual(x.verify_request(base,run),sha)
            for item,key,value in [(rule,'prevent_self_review',False),(data,'run_attempt',2),
                        (art,'expired',True),(pending,'current_user_can_approve',False),
                        (data,'path','other'),(data,'status','in_progress'),(actor,'id',340979120)]:
                with patch.dict(item,{key:value}):
                    a.side_effect=rows()
                    self.assertRaises(ValueError,x.verify_request,base,run)
