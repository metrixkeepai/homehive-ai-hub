"""Verify a private, already-decrypted local archive. Never invoke a registry client."""
import argparse
import hmac
import re
import sys
import tarfile
import tempfile
from pathlib import Path

from oci_export import NAMES, raw, stream_hash, hashbytes, parse, require
from assemble_review import assemble

ROOTS={'mk-evidence','mk-evidence-oci','mk-private-review'}
REPO='metrixkeepai/homehive-ai-hub'
BRANCH='refs/heads/feature/aws-staging-native'
REGISTRY='093466102726.dkr.ecr.eu-west-2.amazonaws.com/mk-aws-stg'


def unpack(file, directory):
    # Read only plain files and directories into a fresh private scratch area.
    paths=set()
    total=0
    with tarfile.open(fileobj=file, mode='r|*') as tf:
        for entry in tf:
            p=Path(entry.name)
            require(not p.is_absolute() and p.parts and p.parts[0] in ROOTS
                    and '..' not in p.parts and p not in paths and len(paths)<10000)
            paths.add(p)
            total+=entry.size
            require(0<=entry.size<=4*1024**3 and total<=16*1024**3)
            dest=directory/p
            if entry.isdir():
                dest.mkdir(mode=0o700,parents=True,exist_ok=True)
                continue
            require(entry.isfile() and not entry.issparse())
            dest.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
            with tf.extractfile(entry) as src, dest.open('xb') as out:
                stream_hash(src,out)
            require(dest.stat().st_size==entry.size)


def compare(expected,received):
    def hashes(base):
        result={}
        for path in base.rglob('*'):
            if path.is_file():
                with path.open('rb') as stream:
                    result[str(path.relative_to(base))]=stream_hash(stream)
        return result
    require(hashes(expected)==hashes(received))


def audit(path,sha,run,pin,inventory_only=False):
    require(re.fullmatch('[0-9a-f]{40}',sha) and re.fullmatch('[1-9][0-9]*',run))
    with tempfile.TemporaryDirectory() as tmp, path.open('rb') as file:
        root=Path(tmp)
        actual=stream_hash(file)
        require(hmac.compare_digest(actual,pin))
        file.seek(0)
        unpack(file,root)
        evidence=root/'mk-evidence'
        require(parse((evidence/'oci-index.json').read_bytes())['revision']==sha)
        report=assemble(evidence,root/'rebuilt',sha,run)
        compare(root/'rebuilt',root/'mk-private-review')
        for name,item in report['images'].items():
            folder=root/'mk-evidence-oci'/name
            m=parse((folder/'manifest.json').read_bytes())
            require(set(m)=={'schemaVersion','mediaType','layers','config'})
            allowed={item['config'],item['manifest']}|{d['digest'] for d in m['layers']}
            require({p.name for p in (folder/'blobs/sha256').iterdir()}=={x[7:] for x in allowed})
        if inventory_only:
            file.seek(0)
            require(stream_hash(file)==actual)
            return dict(revision=sha,run=run,archiveHash=actual,images=report['images'],
                        status='UNSIGNED_INVENTORY_ONLY',published=False,publicationAllowed=False)
        # The complete candidate and both OSV snapshots must pass with no exceptions.
        from release_manifest import candidate, canonical, digest, locked_graph
        result=candidate(root/'rebuilt',sha)
        history=parse((evidence/'rest-runtime'/'graph-osv.json').read_bytes())
        require(len(history)==len(locked_graph()) and
                {(q['package']['name'],q['version']) for q,r in history}==locked_graph())
        for q,r in history:
            require(q['package']['ecosystem']=='Hackage' and isinstance(r,dict)
                    and not r.get('vulns') and not r.get('next_page_token') and 'error' not in r)
        file.seek(0)
        require(stream_hash(file)==actual)
        return dict(type='matrixkeep.staging.review.v1',repository=REPO,repositoryId='1414320559',
                    ref=BRANCH,revision=sha,run=run,archiveHash=actual,candidateHash=digest(canonical(result)),
                    workflow='.github/workflows/aws-staging-validate.yml',
                    destinations=[dict(tag=f'{REGISTRY}/{name}:{sha}',
                                       digest=report['images'][name]['manifest']) for name in NAMES],
                    preserveDigests=True,published=False,reviewOnly=True,publicationAllowed=False)


def verify_signature(document,key,pin,signature):
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    from cryptography.exceptions import InvalidSignature
    require(len(key)==32 and len(signature)==64 and hmac.compare_digest(hashbytes(key),pin))
    try:
        Ed25519PublicKey.from_public_bytes(key).verify(signature,document)
    except InvalidSignature:
        raise ValueError('Untrusted signature') from None


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('archive',type=Path)
    cli.add_argument('sha')
    cli.add_argument('run')
    cli.add_argument('archive_hash')
    group=cli.add_mutually_exclusive_group()
    group.add_argument('--inventory-only',action='store_true')
    group.add_argument('--verify',nargs=3,metavar=('RAW_PUBLIC_KEY','KEY_HASH','DETACHED_SIGNATURE'))
    args=cli.parse_args()
    try:
        doc=raw(audit(args.archive,args.sha,args.run,args.archive_hash,args.inventory_only))+b'\n'
        if args.verify:
            key,pin,sig=args.verify
            verify_signature(doc,Path(key).read_bytes(),pin,Path(sig).read_bytes())
            print('Reviewer signature matches. No publication authority granted.',file=sys.stderr)
        else:
            print('UNSIGNED. Review only.',file=sys.stderr)
        sys.stdout.buffer.write(doc)
    except (ValueError,TypeError,KeyError,AttributeError,OSError,ImportError,tarfile.TarError):
        sys.exit('STOP. Evidence, runtime or reviewer verification failed.')
