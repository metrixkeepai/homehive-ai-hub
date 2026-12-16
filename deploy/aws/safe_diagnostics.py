"""Only emit static diagnostic labels, bounded source locations and numeric exit codes."""
import hashlib,json,re,platform

RULES=[
 ('No such file or directory|command not found','missing-tool','Verify AWS CLI v2, Git, Python and the downloaded Terraform executable.'),
 ('expired-token|ExpiredToken|InvalidClientTokenId|RequestExpired|SSO session.*expired|Error loading SSO Token|Token has expired','session-expired','Refresh only mk-preview with aws sso login --profile mk-preview.'),
 ('SignatureDoesNotMatch|Signature expired|RequestTimeTooSkewed','signature-clock','Check Mac date, time and time zone.'),
 ('explicit deny in a service control policy|no service control policy allows','scp-denial','Stop. An organization control blocked this action. Do not widen the permission set.'),
 ('explicit deny in a permissions boundary|no permissions boundary allows','boundary-denial','Stop. Check the boundary on the caller role.'),
 ('explicit deny in a session policy|no session policy allows','session-policy-denial','Stop. Check the federated session policy.'),
 ('no identity-based policy allows','missing-identity-allow','Check the provisioned permission set, UTC expiry, stack ARN and exact change-set condition.'),
 ('AccessDenied|not authorized|UnauthorizedOperation|Forbidden','permission-denied','Check the denied action against the provisioned role, conditions and boundary. Do not broaden IAM.'),
 ('account ID not allowed|not allowed account|ECR requires the member deploy session|wrong operator|AWS account|AWS assumed role','identity-rejected','Stop and verify operator, member and deploy role.'),
 ('registry already exists|repository already exists','repository-collision','Review existing repositories. No import or overwrite is permitted.'),
 ('backend is not empty','state-present','Stop the first plan. Use a separately reviewed locked plan.'),
 ('template differs|unexpected stack|bootstrap status|unreviewed backend|template checksum','bootstrap-mismatch','Verify the bootstrap status file and live stack against the reviewed template.'),
 ('dirty or unreviewed|reviewed git sha','source-mismatch','Use a clean checkout at the exact reviewed commit.'),
 ('Invalid index|Invalid for_each|Missing resource instance key','dependency-index','Inspect the indicated HCL expression and ECR dependencies. Do not supply placeholder digests.'),
 ('No value for required variable|Missing required argument|Invalid value for variable|Invalid value for input variable','required-input','Check the input or validation at the reported line.'),
 ('Resource precondition failed|precondition failed|Only the dedicated deploy','precondition','Check the resource guard and dependency graph. Never set approved to bypass it.'),
 ('Invalid target|Unexpected extra arguments|Too many command line arguments','target-syntax','Check the registry target and Terraform CLI version.'),
 ('Error acquiring the state lock|backend initialization required','backend','Inspect isolated backend extraction and workspace.'),
 ('cached package.*does not match|does not match any of the checksums|does not match any checksums','provider-content-mismatch','The unpacked provider failed checksum verification. Check the platform content hash and signed package, never bypass the lock.'),
 ('failed to verify provider package|invalid signature|authentication signature','provider-signature','Check the official provider signature and registry connectivity. Keep signature verification enabled.'),
 ('checksum|dependency lock|inconsistent dependency|locked provider','provider-lock','Verify the pinned lock file and platform package. Do not upgrade the provider.'),
 ('bind:|socket.*too long|address too long|failed to create.*socket','plugin-socket','Check temporary directory permissions and socket path length.'),
 ('plugin schemas|Unrecognized remote plugin|plugin did not respond|failed to start plugin|plugin crashed|plugin failed|incompatible API|exec format error|bad cpu type','provider-start','Check Mac architecture, executable permissions and provider startup.'),
 ('x509|certificate verify failed|certificate signed by unknown|tls handshake','tls','Check the trusted certificate chain. Keep TLS validation enabled.'),
 ('no such host|i/o timeout|connection refused|network is unreachable|could not connect|deadline exceeded|connection reset|request send failed','network','Check DNS, HTTPS and endpoint reachability.'),
 ('Throttling|Rate exceeded|TooManyRequests','throttled','Wait for the request limit to reset.'),
 ('No valid credential|failed to refresh cached credentials|unable to locate credentials|failed to load shared config','credential-source','Check the isolated temporary deployment session.'),
 ('Require Terraform|Unsupported Terraform Core','terraform-version','Use the pinned Terraform 1.12.2 binary.'),
 ('Permission denied|operation not permitted|read-only file system|no space left','filesystem','Check available disk space and local file permissions.'),
 ('Repository settings drift|Incomplete registry plan|Unapproved action|Plan failed, deferred','plan-review','Review immutable tags, region, scan settings and the exact create-only resource set.'),
 ('configuring Terraform AWS Provider|configuring AWS Provider|retrieving caller identity|validating provider credentials','provider-configuration','Review the STS operation and pinned provider configuration.'),
]
OPERATIONS=('DeleteChangeSet','ExecuteChangeSet','DescribeChangeSet','GetCallerIdentity','AssumeRole','ListObjectsV2','DescribeRepositories','ListTagsForResource','DescribeAvailabilityZones','DescribeRegions','GetUser','ListAccountAliases','DescribeStacks','GetTemplate')
SOURCES=('foundation.tf','tasks.tf','schedule.tf','pilot_cost.tf')
CODES=('AccessDenied','AccessDeniedException','UnauthorizedOperation','InvalidClientTokenId','ExpiredToken','ExpiredTokenException','SignatureDoesNotMatch','RequestExpired','ThrottlingException','RegionDisabledException','InvalidIdentityToken','NoSuchBucket','NoSuchKey','UnrecognizedClientException','InvalidEndpointException','InvalidParameterException')
SUMMARIES=('Required plugins are not installed','Required plugins are not installed or are inconsistent with the lock file','Failed to install provider','Failed to load plugin schemas','Invalid index','Invalid provider configuration','Invalid value for variable','Invalid value for input variable','Unsupported argument','Invalid function argument','Unsupported attribute','Invalid for_each argument','Resource precondition failed','Error acquiring the state lock','Invalid target','Invalid configuration','Plugin did not respond','Failed to instantiate provider','Failed to request discovery document','Invalid AWS Region','No valid credential sources found','Failed to configure the backend','Failed to read variables file','Error configuring Terraform AWS Provider','Retrieving AWS account details','Validating provider credentials','Error in function call','Failed to write plan file','Failed to save plan','Cannot write plan file','Inconsistent dependency lock file','Failed to load state','Invalid resource instance data')
def classify(message,location=None):
    label,hint=next(((tag,fix) for pattern,tag,fix in RULES if re.search(pattern,message,re.I)),
                    ('unclassified','Share this safe report including the stage, fingerprint and source location. Keep raw logs private.'))
    out=dict(category=label,nextStep=hint,operations=[s for s in OPERATIONS if s.lower() in message.lower()],
             fingerprint=hashlib.sha256(message.encode()).hexdigest()[:16])
    out['codes']=[c for c in CODES if re.search(r'\b'+c+r'\b',message)]
    out['matches']=[s for s in SUMMARIES if s.lower() in message.lower()][:4]
    status=re.search(r'(?i)status(?: ?code)?[: =]+([45]\d\d)\b',message)
    if status:out['httpStatus']=int(status[1])
    loc=location if isinstance(location,dict) else {}
    name=loc.get('filename')
    start=loc.get('start')
    line=start.get('line') if isinstance(start,dict) else None
    if not name:
        m=re.search(r'on (\w+\.tf) line (\d{1,5})',message)
        if m:name,line=m[1],int(m[2])
    if name in SOURCES and type(line)==int and 0<line<100000:out['source']=f'{name}:{line}'
    return out

def report(stage,code,stdout=b'',stderr=b''):
    issues=[]
    if stage=='terraform plan':
        for line in stdout.splitlines()+stderr.splitlines():
            try:event=json.loads(line)
            except (ValueError,UnicodeError):continue
            diag=event.get('diagnostic') if isinstance(event,dict) else None
            if not isinstance(diag,dict) or diag.get('severity')!='error':continue
            issue=classify(str(diag.get('summary',''))+' '+str(diag.get('detail','')),diag.get('range'))
            if issue not in issues:issues.append(issue)
            if len(issues)>=6:break
    if not issues:
        issues=[classify((stderr+b'\n'+stdout).decode('utf8','replace'))]
    if issues[0]['category']=='unclassified':
        issues[0]['nextStep']={
            'terraform plan':'Compare source and provider version with CI. Report the safe matches, exit code and fingerprint. Do not enable TF_LOG.',
            'terraform init':'Check access to registry.terraform.io and releases.hashicorp.com. Keep the dependency lock file.',
            'terraform show':'Verify a readable saved plan exists in the private working directory. Do not export plan contents.',
            'aws sts assume-role':'Check mk-preview trust for the exact operator role and the member deploy role.',
        }.get(stage,issues[0]['nextStep'])
    return dict(status='STOPPED',stage=stage,exitCode=code,terraform='1.12.2',provider='6.75.0',
                platform=platform.system(),architecture=platform.machine(),diagnostics=issues,applied=False)
class Stop(Exception):
    def __init__(self,payload):
        self.payload=payload
        super().__init__('See sanitised report')
