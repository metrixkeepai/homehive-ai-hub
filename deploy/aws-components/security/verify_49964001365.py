"""Review the pinned Linux AMD64 build evidence offline. This does not permit release."""
import hashlib, json, struct, subprocess, sys, tempfile, zipfile
from pathlib import Path

def check(ok):
    if not ok:
        raise ValueError("Unexpected input or changed evidence")

def archive(path,sha):
    check(hashlib.sha256(Path(path).read_bytes()).hexdigest()==sha)
    return zipfile.ZipFile(path)

e=archive(sys.argv[1],'688192993f3c09e8e0acf184306a5b1959bc52ccf6d898cf3157a78ab5ecf42d')
g=archive(sys.argv[2],'248bde5fbf0506375a06f94bf3f6a8b13c16ba8d1e9533199c3adebf2581049e')
b=archive(sys.argv[3],'61e1175050de86f8008e4a80482fc40866490df51804556dcd9e8c7370358b3d')
def read(name):
    return e.read('_temp/mk-evidence/'+name)

index=json.loads(read('oci-index.json'))
check(index['revision']=='410165eb49d3cfde202f6b346ebb5c291d44e9a5')
for component,manifest in [('auth','a545a4ab4dd35080f874fff9cfe8efb40f03c0db6f35606ea938a74ad90da588'),('rest','7c6307abbaeab4443092939f9ede8cf13606d2424d9c78401b86034dd37fc9f8')]:
    item=index['images'][component]
    check(item['manifest']=='sha256:'+manifest)
    for key,suffix in [('scan','.json'),('sbom','.cdx.json')]:
        check(item[key]=='sha256:'+hashlib.sha256(read(component+suffix)).hexdigest())
    check(json.loads(read(component+'.json'))['Metadata']['ImageID']==item['config'])
check(read('rest-runtime/rest-id.txt').decode().strip()==index['images']['rest']['config'])
old=b'if len(src[rp:]) < msgSize {'
check(read('original.go').count(old)==1)
check(read('original.go').replace(old,b'if msgSize < 0 || len(src[rp:]) < msgSize {')==read('backport.go'))
check(b'TESTQ DX, DX' in read('decoder.asm') and b'JL 0xbba9ef' in read('decoder.asm'))
check(b'--- PASS: TestRejectInvalidLengths' in read('tests.txt'))
check(read('auth-binary.sha256').split()[0]==b'097296f00038c5c48e3e8b38f59cec3680c28fdf5f6dab359d8d96992938791e')
plan=json.loads(g.read('dist-newstyle/cache/plan.json'))
units={u['id']:u for u in plan['install-plan']}
def closure(setup):
    todo=['postgrest-14.18-inplace-postgrest']
    seen=set()
    while todo:
        unit=todo.pop()
        if unit in seen:
            continue
        seen.add(unit)
        todo.extend(units[unit].get('depends',[]))
        for name,c in units[unit].get('components',{}).items():
            if setup or name!='setup':
                todo.extend(c.get('depends',[]))
    return seen
runtime,build=closure(False),closure(True)
check(len(runtime)==231 and len(build)==234)
check('Cabal-3.14.2.0-inplace' in build-runtime)
check('base-4.18.3.0' in runtime)
check(plan['cabal-lib-version']=='3.18.2.0')
check(b'fba07a89a797f89bf09ad533fa5824a0acef1f5d25b3b765e8ed2959c3481490  Cabal-3.14.2.0/src/Distribution/Simple/Configure.hs' in g.read('patched.sha256'))
exe=b.read('postgrest-linux-amd64')
check(hashlib.sha256(exe).hexdigest()=='48ad171a84e1b63cd5e85534128e5bd26604be355808ff932f4d106c8f01fcf4')
with tempfile.TemporaryDirectory() as d:
    path=Path(d)/'postgrest'
    path.write_bytes(exe)
    symbols=subprocess.check_output(['nm',path])
    check(symbols.splitlines()==read('rest-runtime/symbols.txt').splitlines())
    check(all(s not in symbols for s in (b'Numeric_readFloat',b'checkDuplicateHeaders',b'DistributionziSimpleziConfigure')))
    fn=''
    calls=[]
    with subprocess.Popen(['objdump','-d','--no-show-raw-insn',path],stdout=subprocess.PIPE,text=True) as proc:
        for line in proc.stdout:
            if line.rstrip().endswith('>:'):
                fn=line
            elif 'numberToRational' not in fn and ('3063178' in line or '374cd08' in line):
                calls.append(fn)
        check(proc.wait()==0)
    check(len(calls)==4 and all('numberToRangedRational3' in c for c in calls))
# Fixed layout of the above executable only. Exclude non-loaded symbol metadata.
loaded=exe[:0x33637d0]
check(loaded.count(struct.pack('<Q',0x3063178))==1)
check(loaded[0x334cd08:0x334cd10]==struct.pack('<Q',0x3063178))
for address in range(0x374cd08,0x374cd10):
    check(struct.pack('<Q',address) not in loaded)
print("Pinned review checks passed. No approval or publish authority.")
