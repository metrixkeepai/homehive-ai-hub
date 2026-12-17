"""Offline evidence reconciliation only. Never authenticates, publishes or grants approval."""
import argparse
import hashlib
import json
import re
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "aws"))
from publish_scans import ACCOUNT, REGION, NAMES, check, require, unique

REPO = 'https://github.com/metrixkeepai/homehive-ai-hub'
REF = 'refs/heads/feature/aws-staging-native'
REGISTRY = f'{ACCOUNT}.dkr.ecr.{REGION}.amazonaws.com'
DIGEST = re.compile(r'sha256:[0-9a-f]{64}')


def locked_graph():
    # Cabal freeze omits versions of the three local source packages.
    freeze = Path(__file__).resolve().parents[1] / 'rest' / 'cabal.project.freeze'
    pairs = re.findall(r'\bany\.([\w-]+) ==([0-9.]+)', freeze.read_text())
    require(len(set(pairs)) == len(pairs) == 258, 'Reconcile reviewed lock before a graph change')
    return set(pairs) | {('postgrest','14.18'),('jose-jwt','0.9.6'),('Cabal','3.14.2.0')}


def digest(raw):
    return 'sha256:' + hashlib.sha256(raw).hexdigest()


def canonical(obj):
    return json.dumps(obj, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()


def parse(raw):
    return json.loads(raw, object_pairs_hook=unique)


def timestamp(s):
    t = datetime.fromisoformat(s.replace('Z', '+00:00'))
    require(t.tzinfo is not None, 'Timezone required')
    return t


def candidate(root, revision):
    require(re.fullmatch('[0-9a-f]{40}', revision), 'Invalid source commit')
    images = {}
    for name in NAMES:
        component = name.split('/')[1]
        base = root / component
        evidence = {}

        def read(filename):
            path = base / filename
            require(not base.is_symlink() and not path.is_symlink() and path.is_file(),
                    'Missing evidence or symlink')
            raw = path.read_bytes()
            evidence[filename] = digest(raw)
            return parse(raw)

        manifest = read('manifest.json')
        config = read('config.json')
        require(manifest['schemaVersion'] == 2 and manifest['mediaType'] in (
            'application/vnd.oci.image.manifest.v1+json',
            'application/vnd.docker.distribution.manifest.v2+json'), 'Single image required')
        require(manifest['config']['digest'] == evidence['config.json'] and
                config['architecture'] == 'amd64' and config['os'] == 'linux', 'Platform or config mismatch')
        require(manifest['layers'] and len(manifest['layers']) == len(config['rootfs']['diff_ids'])
                and all(DIGEST.fullmatch(x['digest']) for x in manifest['layers']), 'Incomplete layers')
        scan = read('trivy.json')
        require(scan['Metadata']['ImageID'] == evidence['config.json'] and
                scan['Metadata']['DiffIDs'] == config['rootfs']['diff_ids'] and
                scan['ArtifactType'] == 'container_image' and scan['SchemaVersion'] == 2,
                'Trivy image binding failed')
        timestamp(scan['CreatedAt'])
        require(any(r.get('Packages') for r in scan['Results']), 'Missing package inventory')
        for result in scan['Results']:
            for finding in result.get('Vulnerabilities', []):
                require(finding['Severity'] in ('LOW','MEDIUM'), 'Blocking or unknown Trivy finding')
        sbom = read('sbom.cdx.json')
        require(sbom['bomFormat'] == 'CycloneDX' and sbom['components'] and
                all(c.get('name') and c.get('version') for c in sbom['components'])
                and not any(c.get('aggregate')!='complete' for c in sbom.get('compositions', [])),
                'Missing or incomplete SBOM')
        if component == 'rest':
            cabal = read('cabal.cdx.json')
            expected = {(c['name'],c['version']) for c in cabal['components']}
            require(expected == locked_graph() and len(cabal['components'])==len(expected),
                    'Missing, duplicate or unreviewed REST dependencies')
            results = read('graph-osv.json')
            observed = set()
            for query, result in results:
                require(query['package']['ecosystem'] == 'Hackage' and isinstance(result,dict)
                        and not result.get('vulns') and not result.get('next_page_token') and
                        'error' not in result, 'Blocking OSV findings or incomplete response')
                observed.add((query['package']['name'],query['version']))
            require(observed == expected and len(observed)==len(results), 'Graph coverage mismatch')
        bindings = dict(evidence)
        provenance = read('provenance.json')
        require(provenance['_type']=='https://in-toto.io/Statement/v1' and
                provenance['predicateType']=='https://slsa.dev/provenance/v1' and
                provenance['subject']==[{'name':f'{REGISTRY}/{name}',
                                         'digest':{'sha256':evidence['manifest.json'][7:]}}],
                'Provenance subject mismatch')
        predicate = provenance['predicate']
        params = predicate['buildDefinition']['externalParameters']
        require(params['source']==REPO and params['ref']==REF and params['revision']==revision
                and params['evidence']==bindings, 'Provenance material mismatch')
        run = predicate['runDetails']['metadata']['invocationId']
        require(re.fullmatch(re.escape(REPO)+r'/actions/runs/[1-9][0-9]*',run), 'Wrong workflow origin')
        images[component] = {'run':run, 'evidence':evidence}
    return dict(account=ACCOUNT, region=REGION, revision=revision, images=images)


def reconcile(bundle, approval_hash, report):
    require(digest(canonical(bundle)) == approval_hash, 'Approval digest mismatch')
    require(report['revision'] == bundle['revision'], 'Stale release')
    result = check(report)
    for name, row in report['repositories'].items():
        component = name.split('/')[1]
        config = row['repository']
        require(config['repositoryUri']==f'{REGISTRY}/{name}' and config['registryId']==ACCOUNT
                and config['repositoryName']==name and config['imageTagMutability']=='IMMUTABLE'
                and config['imageScanningConfiguration']['scanOnPush'] is True
                and config['encryptionConfiguration']['encryptionType']=='AES256', 'Repository drift')
        require(result['digests'][component] == bundle['images'][component]['evidence']['manifest.json'],
                'ECR artifact differs from candidate')
        findings = row['scan']['imageScanFindings']
        require(timestamp(findings['imageScanCompletedAt']) >= timestamp(row['image']['imageDetails'][0]['imagePushedAt']),
                'Scan predates push')
        timestamp(findings['vulnerabilitySourceUpdatedAt'])
        require(not row['scan'].get('nextToken') and
                all(k in ('INFORMATIONAL','LOW','MEDIUM','HIGH','CRITICAL') for k in findings['findingSeverityCounts'])
                and all(x['severity'] in ('INFORMATIONAL','LOW','MEDIUM') for x in findings.get('findings',[])),
                'Unreviewed findings or pagination')
    return dict(result, approvalHash=approval_hash, revision=bundle['revision'], reportHash=digest(canonical(report)))


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('directory',type=Path)
    cli.add_argument('revision')
    cli.add_argument('--report',type=Path)
    cli.add_argument('--approved-hash')
    args=cli.parse_args()
    if bool(args.report)!=bool(args.approved_hash):
        cli.error('Pass both ECR receipt and independently approved digest or neither')
    try:
        data=candidate(args.directory,args.revision)
        output=(reconcile(data,args.approved_hash,parse(args.report.read_bytes())) if args.report else
                dict(reviewOnly=True,candidate=data,candidateHash=digest(canonical(data))))
        print(json.dumps(output, indent=2))
    except (ValueError,KeyError,TypeError,AttributeError,OSError,OverflowError):
        sys.exit('Release blocked. Invalid or incomplete evidence.')
