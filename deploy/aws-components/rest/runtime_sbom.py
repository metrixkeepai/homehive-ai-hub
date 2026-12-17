"""Map every object in an isolated PostgREST runtime tree to a verified distro package or the pinned executable."""
import hashlib, json, re, subprocess, sys
from pathlib import Path
from urllib.parse import quote


def query(*args):
    return subprocess.check_output(['dpkg-query', *args], text=True).strip()


def owner(path):
    path = str(Path(path).resolve(strict=True))
    candidates = [path]
    if path.startswith('/usr/lib'):
        candidates.append(path[4:])
    for name in candidates:
        try:
            result = query('-S', name)
        except subprocess.CalledProcessError:
            continue
        owners = {line.split(': ',1)[0] for line in result.splitlines() if line.endswith(': '+name)}
        if len(owners)==1:
            info = query('-W', '-f=${Package}|${Version}|${Architecture}|${db:Status-Status}', owners.pop())
            pkg, ver, arch, status = info.split('|')
            if status=='installed' and arch=='amd64' and pkg and ver:
                return pkg, ver
    raise ValueError('Missing package owner '+path)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def inventory(root, binary, expected, lookup=owner):
    if not re.fullmatch('[0-9a-f]{64}',expected) or sha(binary)!=expected:
        raise ValueError('Wrong binary')
    groups={}
    for obj in sorted(root.rglob('*')):
        if obj.is_symlink():
            raise ValueError('Expected a dereferenced runtime tree')
        if obj.is_dir():
            continue
        src='/'+str(obj.relative_to(root))
        if not obj.is_file():
            raise ValueError('Invalid runtime entry')
        if src=='/bin/postgrest':
            if sha(obj)!=expected:
                raise ValueError('Executable changed')
            continue
        if not src.startswith(('/lib/', '/lib64/', '/usr/lib/', '/usr/lib64/')) or sha(Path(src))!=sha(obj):
            raise ValueError('Unverified runtime object')
        key=lookup(src)
        groups.setdefault(key,[]).append(dict(type='file',name=src,hashes=[{'alg':'SHA-256','content':sha(obj)}]))
    if not groups or not (root/'bin/postgrest').is_file():
        raise ValueError('Incomplete closure')
    components=[]
    for (pkg,v),files in sorted(groups.items()):
        ref=f'pkg:deb/ubuntu/{quote(pkg,safe="")}@{quote(v,safe="")}?arch=amd64&distro=ubuntu-24.04'
        components.append({'type':'library','name':pkg,'version':v,'purl':ref,'bom-ref':ref,'components':files})
    return {'bomFormat':'CycloneDX','specVersion':'1.5','version':1,
            'metadata':{'component':{'type':'application','name':'postgrest','version':'14.18',
                         'hashes':[{'alg':'SHA-256','content':expected}]}},'components':components}


if __name__=='__main__':
    if 'ID=ubuntu' not in Path('/etc/os-release').read_text().splitlines() or 'VERSION_ID="24.04"' not in Path('/etc/os-release').read_text().splitlines():
        sys.exit('Only the Ubuntu 24.04 build runner is supported')
    print(json.dumps(inventory(Path('runtime'),Path('postgrest-linux-amd64'),
                     Path('executable.sha256').read_text().split()[0]),indent=2))
