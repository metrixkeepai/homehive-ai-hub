"""Build the Lambda ZIP from the reviewed handler alone, without AWS access."""
from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile, ZipInfo

if __name__ == "__main__":
    module = Path(__file__).resolve().parent
    source = module.parents[1] / "aws" / "queue_dispatch.py"
    content = source.read_bytes()
    compile(content, source.name, "exec")
    target = module / "dispatcher.zip"
    member = ZipInfo(source.name, (1980, 1, 1, 0, 0, 0))
    member.create_system = 3
    member.external_attr = 0o100644 << 16
    with ZipFile(target, "w") as archive:
        archive.writestr(member, content)
    print(sha256(target.read_bytes()).hexdigest())
