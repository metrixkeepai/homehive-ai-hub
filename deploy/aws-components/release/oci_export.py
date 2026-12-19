"""Convert each scanned Docker save tar to an offline OCI layout. Never push or authenticate."""
import gzip
import hashlib
import json
import os
import re
import sys
import tarfile
import tempfile
from pathlib import Path

NAMES = "auth connector files gateway mail migrate rest storage tick web".split()
OCI = "application/vnd.oci.image."
SHA = re.compile("sha256:[a-f0-9]{64}")


class EvidenceError(ValueError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def require(ok, code='OCI_INVALID'):
    if not ok:
        raise EvidenceError(code)


def parse(raw):
    def unique(items):
        obj = dict(items)
        require(len(obj) == len(items), 'JSON_DUPLICATE')
        return obj
    return json.loads(raw, object_pairs_hook=unique)


def raw(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()


def hashbytes(data):
    return 'sha256:' + hashlib.sha256(data).hexdigest()


def stream_hash(stream, dest=None):
    h = hashlib.sha256()
    while True:
        chunk = stream.read(1024*1024)
        if not chunk:
            break
        h.update(chunk)
        if dest is not None:
            dest.write(chunk)
    return 'sha256:' + h.hexdigest()


def descriptor(kind, digest, size):
    require(SHA.fullmatch(digest) and size > 0, 'DESCRIPTOR')
    return dict(mediaType=OCI+kind, digest=digest, size=size)


def archive_root(evidence):
    return evidence.with_name(evidence.name + '-oci')


def inputs(evidence, name):
    require(name in NAMES, 'COMPONENT')
    ids = {}
    for line in (evidence/'images.txt').read_text().splitlines():
        marker, component, platform, identity = line.split()
        require(marker=='candidate' and component not in ids and platform=='linux/amd64'
                and SHA.fullmatch(identity), 'INVENTORY_ROW')
        ids[component] = identity
    require(sorted(ids)==NAMES, 'INVENTORY_SET')
    scan = (evidence/(name+'.json')).read_bytes()
    meta = parse(scan)['Metadata']
    require(meta['ImageID']==ids[name], 'SCAN_IMAGE')
    sbom = (evidence/(name+'.cdx.json')).read_bytes()
    require(parse(sbom)['bomFormat']=='CycloneDX', 'SBOM_FORMAT')
    return ids[name], meta['DiffIDs'], hashbytes(scan), hashbytes(sbom)


def add(evidence, docker_tar, name):
    expected, diffs, scan_hash, sbom_hash = inputs(evidence,name)
    root = archive_root(evidence)
    root.mkdir(mode=0o700,exist_ok=True)
    require(not root.is_symlink() and not (root/name).exists(), 'OUTPUT_EXISTS')
    with tempfile.TemporaryDirectory(dir=root) as tmp, tarfile.open(docker_tar,'r:') as tf:
        layout = Path(tmp)/'layout'
        blobs = layout/'blobs'/'sha256'
        blobs.mkdir(parents=True)
        files = {}
        for m in tf.getmembers():
            if m.isdir():
                continue
            require(m.isfile() and m.name not in files and not m.name.startswith('/')
                    and '..' not in Path(m.name).parts, 'TAR_MEMBER')
            files[m.name] = m

        def read(path):
            require(files[path].size < 16*1024*1024, 'TAR_SIZE')
            return tf.extractfile(files[path]).read()

        row, = parse(read('manifest.json'))
        cfg = read(row['Config'])
        require(hashbytes(cfg)==expected and parse(cfg)['rootfs']['diff_ids']==diffs, 'CONFIG_BINDING')
        require(diffs and len(row['Layers'])==len(diffs), 'LAYER_COUNT')
        layers = []
        for path,diff in zip(row['Layers'],diffs):
            require(SHA.fullmatch(diff), 'DIFF_FORMAT')
            with tf.extractfile(files[path]) as layer:
                gzip_input = layer.read(2)==b'\x1f\x8b'
                layer.seek(0)
                if gzip_input:
                    with gzip.GzipFile(fileobj=layer,mode='rb') as decoded:
                        require(stream_hash(decoded)==diff, 'GZIP_DIFF')
                    layer.seek(0)
                    with (layout/'layer').open('wb') as output:
                        digest = stream_hash(layer,output)
                else:
                    with (layout/'layer').open('wb') as output:
                        with gzip.GzipFile(filename='',fileobj=output,mode='wb',mtime=0,compresslevel=1) as encoded:
                            require(stream_hash(layer,encoded)==diff, 'RAW_DIFF')
                    with (layout/'layer').open('rb') as encoded:
                        digest = stream_hash(encoded)
            blob = blobs/digest[7:]
            (layout/'layer').replace(blob)
            layers.append(descriptor('layer.v1.tar+gzip',digest,blob.stat().st_size))
        manifest = raw(dict(mediaType=OCI+'manifest.v1+json',schemaVersion=2,
                       config=descriptor('config.v1+json',expected,len(cfg)),layers=layers))
        for filename,data in [('manifest.json',manifest),('config.json',cfg)]:
            (blobs/hashbytes(data)[7:]).write_bytes(data)
            (layout/filename).write_bytes(data)
        (layout/'oci-layout').write_bytes(raw({'imageLayoutVersion':'1.0.0'}))
        (layout/'index.json').write_bytes(index(manifest))
        (layout/'evidence.json').write_bytes(raw(dict(scan=scan_hash,sbom=sbom_hash)))
        layout.rename(root/name)


def index(manifest):
    return raw(dict(schemaVersion=2,manifests=[descriptor('manifest.v1+json',hashbytes(manifest),len(manifest))]))


def verify(evidence, revision):
    require(re.fullmatch('[a-f0-9]{40}',revision), 'REVISION')
    root = archive_root(evidence)
    require(not root.is_symlink() and sorted(p.name for p in root.iterdir())==NAMES, 'LAYOUT_SET')
    images = {}
    for name in NAMES:
        layout = root/name
        require(not layout.is_symlink() and not any(p.is_symlink() for p in layout.rglob('*')), 'LAYOUT_LINK')
        blobs = layout/'blobs'/'sha256'
        manifest = (layout/'manifest.json').read_bytes()
        cfg = (layout/'config.json').read_bytes()
        image, diffs, scan_hash, sbom_hash = inputs(evidence,name)
        require((layout/'index.json').read_bytes()==index(manifest)
                and parse((layout/'oci-layout').read_bytes())=={'imageLayoutVersion':'1.0.0'}, 'INDEX')
        require((blobs/hashbytes(manifest)[7:]).read_bytes()==manifest
                and hashbytes(cfg)==image and (blobs/image[7:]).read_bytes()==cfg, 'CONFIG_BLOB')
        config = parse(cfg)
        require(config['os']=='linux' and config['architecture']=='amd64'
                and config['rootfs']==dict(type='layers',diff_ids=diffs), 'PLATFORM')
        m = parse(manifest)
        require(m['schemaVersion']==2 and m['mediaType']==OCI+'manifest.v1+json'
                and m['config']==descriptor('config.v1+json',image,len(cfg))
                and diffs and len(m['layers'])==len(diffs), 'MANIFEST_DESCRIPTOR')
        for d,diff in zip(m['layers'],diffs):
            require(SHA.fullmatch(d['digest']), 'LAYER_FORMAT')
            blob = blobs/d['digest'][7:]
            require(d==descriptor('layer.v1.tar+gzip',d['digest'],blob.stat().st_size), 'LAYER_DESCRIPTOR')
            with blob.open('rb') as f:
                require(stream_hash(f)==d['digest'], 'LAYER_DIGEST')
            with gzip.open(blob,'rb') as f:
                require(stream_hash(f)==diff, 'LAYER_DIFF')
        require((layout/'evidence.json').read_bytes()==raw(dict(scan=scan_hash,sbom=sbom_hash)), 'EVIDENCE')
        images[name]=dict(config=image, manifest=hashbytes(manifest), scan=scan_hash, sbom=sbom_hash)
    result = dict(revision=revision, images=images, published=False, reviewOnly=True)
    return result


if __name__=='__main__':
    os.umask(0o077)
    action, folder, *args = sys.argv[1:]
    evidence = Path(folder).resolve()
    if action=='add':
        add(evidence,*args)
    elif action=='verify':
        document = verify(evidence,*args)
        with (evidence/'oci-index.json').open('xb') as f:
            f.write(raw(document))
    else:
        raise SystemExit('Expected add or verify')
