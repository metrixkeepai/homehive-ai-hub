"""Surface safe AWS diagnostics without raw request or response contents."""
import subprocess,hashlib,sys,re

def read(args,env,timeout):
    if args[0]!='aws' or args[2] not in ('get-caller-identity','get-role','get-role-policy','list-attached-role-policies',
        'list-role-policies','describe-stacks','describe-change-set','list-change-sets','get-template'):
        raise ValueError('unsupported read')
    result=subprocess.run(args,env=env,timeout=timeout,capture_output=True)
    if result.returncode:
        message=result.stderr.decode(errors='replace')
        code=re.search(r'An error occurred \(([A-Za-z0-9_.-]{1,64})\)',message)
        labels=[v for v in ['explicit deny','identity-based policy','access denied','expired','sso session',
            'permissions boundary','service control policy','not authorized'] if v in message.lower()]
        print('AWS',args[2],result.returncode,code[1] if code else 'CLI',labels,
            'stderr SHA256',hashlib.sha256(result.stderr).hexdigest()[:16],file=sys.stderr)
        raise RuntimeError('AWS read failed')
    return result.stdout
