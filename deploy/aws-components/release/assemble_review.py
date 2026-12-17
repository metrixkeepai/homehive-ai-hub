"""Produce unsigned review evidence from local OCI layouts, without ECR or signing access."""
import json, os
from pathlib import Path
from oci_export import verify, archive_root, raw, hashbytes, NAMES, require
import re

REPO='https://github.com/metrixkeepai/homehive-ai-hub'
REF='refs/heads/feature/aws-staging-native'

def assemble(evidence, folder, sha, run):
    require(re.fullmatch('[1-9][0-9]*',run))
    report=verify(evidence,sha)
    require(report==json.loads((evidence/'oci-index.json').read_bytes()))
    folder.mkdir(mode=0o700)
    for component in NAMES:
        source=archive_root(evidence)/component
        dest=folder/component
        dest.mkdir(mode=0o700)
        files={'manifest.json':source/'manifest.json','config.json':source/'config.json',
               'trivy.json':evidence/(component+'.json'),'sbom.cdx.json':evidence/(component+'.cdx.json')}
        if component=='rest':
            rest=evidence/'rest-runtime'
            files.update({'cabal.cdx.json':rest/'cabal.cdx.json','graph-osv.json':rest/'current-osv.json'})
        hashes={}
        for name,src in files.items():
            require(src.is_file() and not src.is_symlink())
            buf=src.read_bytes()
            hashes[name]=hashbytes(buf)
            (dest/name).write_bytes(buf)
        require(hashes['manifest.json']==report['images'][component]['manifest'])
        params=dict(ref=REF,source=REPO,revision=sha,evidence=hashes)
        subject='093466102726.dkr.ecr.eu-west-2.amazonaws.com/mk-aws-stg/'+component
        run_url=REPO+'/actions/runs/'+run
        predicate=dict(buildDefinition=dict(buildType=REPO+'/.github/workflows/aws-staging-validate.yml@'+sha,
            externalParameters=params,internalParameters=dict(reviewOnly=True,unsigned=True)),
            runDetails=dict(builder=dict(id='https://github.com/actions/runner'),metadata=dict(invocationId=run_url)))
        stmt=dict(_type='https://in-toto.io/Statement/v1',predicateType='https://slsa.dev/provenance/v1',
            subject=[dict(name=subject,digest=dict(sha256=hashes['manifest.json'][7:]))],predicate=predicate)
        (dest/'provenance.json').write_bytes(raw(stmt))
    return report

if __name__=='__main__':
    require(os.environ['GITHUB_REPOSITORY']=='metrixkeepai/homehive-ai-hub'
            and os.environ['GITHUB_REF']==REF and os.environ['RUNNER_ENVIRONMENT']=='github-hosted')
    base=Path(os.environ['RUNNER_TEMP'])
    assemble(base/'mk-evidence',base/'mk-private-review',os.environ['GITHUB_SHA'],os.environ['GITHUB_RUN_ID'])
