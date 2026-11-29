"""Cache provider artwork from the pinned Nango source without external dependencies."""
import base64
import json
import re
import sys
from pathlib import Path
from xml.etree import ElementTree as ET

source, target = map(Path, sys.argv[1:])
target.mkdir(parents=True, exist_ok=True)
names = []


def safe_reference(value, image):
    if value.startswith("#"):
        return True
    if not image:
        return False
    match = re.fullmatch(r"data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)", value)
    if not match:
        return False
    try:
        raw = base64.b64decode("".join(match[2].split()), validate=True)
    except ValueError:
        return False
    if match[1] == "png":
        return raw.startswith(b"\x89PNG\r\n\x1a\n")
    if match[1] == "jpeg":
        return raw.startswith(b"\xff\xd8\xff")
    return raw.startswith(b"RIFF") and raw[8:12] == b"WEBP"


def safe_node(node):
    tag = node.tag.split("}")[-1].lower()
    if tag in {"script", "foreignobject", "set", "iframe", "a", "audio", "video", "feimage"} or tag.startswith("animate"):
        return False
    for key, value in node.attrib.items():
        key = key.split("}")[-1].lower()
        if key.startswith("on") or key == "base":
            return False
        if key in {"href", "src"} and not safe_reference(value, tag == "image"):
            return False
    return True


for path in sorted(source.glob("*.svg")):
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]*", path.stem) or path.stat().st_size > 1048576:
        continue
    data = path.read_bytes()
    if re.search(rb"<!ENTITY|<\?xml-stylesheet|@import|javascript:", data, re.I):
        continue
    if any(not v.strip(b" \t\r\n'\"").startswith(b"#") for v in re.findall(rb"url\(([^)]*)\)", data, re.I)):
        continue
    try:
        root = ET.fromstring(data)
    except ET.ParseError:
        continue
    if root.tag != "{http://www.w3.org/2000/svg}svg" or not all(safe_node(n) for n in root.iter()):
        continue
    (target / path.name).write_bytes(data)
    names.append(path.stem)
if len(names) < 1000:
    raise RuntimeError("Incomplete provider logo catalogue")
(target / "index.json").write_text(json.dumps(names))
print(f"Cached {len(names)} static provider logos")
