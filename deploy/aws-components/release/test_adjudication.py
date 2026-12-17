import unittest,copy
from adjudicate_49964001365 import *

class Controls(unittest.TestCase):
    def setUp(self):
        self.r=parse(RECORD.read_bytes())
        self.v=parse(VEX.read_bytes())
        self.s=dict(predicateType=NS,subject=[dict(digest={'sha256':PIN})],predicate=copy.deepcopy(self.v))
        self.report={'Results':[{'Type':'alpine','Packages':[{'Name':'unit','Version':'1'}]}]}
        self.issue=dict(zip(('VulnerabilityID','PkgName','InstalledVersion','Severity'),AUTH))
    def test_scope(self):
        scope(self.s,self.v,self.r)
        self.r['images']['auth']['manifest']=self.r['images']['web']['manifest']
        self.assertRaises(ValueError,scope,self.s,self.v,self.r)
    def test_signature_subject(self):
        self.s['subject'][0]['digest']['sha256']='0'*64
        self.assertRaises(ValueError,scope,self.s,self.v,self.r)
    def test_extra_exception(self):
        self.s['predicate']['statements'].append(self.v['statements'][0])
        self.assertRaises(ValueError,scope,self.s,self.v,self.r)
    def test_new_findings(self):
        for level in ('UNKNOWN','LOW','MEDIUM','HIGH','CRITICAL'):
            bad=copy.deepcopy(self.report)
            bad['Results'][0]['Vulnerabilities']=[dict(self.issue,Severity=level)]
            self.assertRaises(ValueError,compare,'web',self.report,bad)
    def test_cross_image_and_repeats(self):
        self.report['Results'][0]['Vulnerabilities']=[self.issue]
        self.assertRaises(ValueError,compare,'web',self.report,self.report)
        current=copy.deepcopy(self.report)
        self.report['Results'].append(dict(Type='gobinary',Packages=[dict(Name=FORK)]))
        compare('auth',self.report,current)
        self.report['Results'][0]['Vulnerabilities']*=2
        current['Results'][0]['Vulnerabilities']*=2
        self.assertRaises(ValueError,compare,'auth',self.report,current)
    def test_inventory(self):
        other=copy.deepcopy(self.report)
        other['Results'][0]['Packages'][0]['Version']='2'
        self.assertRaises(ValueError,compare,'rest',self.report,other)
    def test_expiry(self):
        now=datetime.now(timezone.utc)
        meta=dict(UpdatedAt=(now-timedelta(hours=1)).isoformat(),DownloadedAt=now.isoformat(),NextUpdate=now.isoformat())
        self.assertRaises(ValueError,freshness,meta,now)
    def test_incomplete(self):
        self.assertRaises(ValueError,hackage,[],{},{})

if __name__=='__main__':
    unittest.main()
