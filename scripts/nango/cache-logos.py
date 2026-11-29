"""Cache static vendor SVG artwork. Reject active or externally referenced content."""
import json
import re
import sys
from pathlib import Path
from xml.etree import ElementTree as ET

source, target = map(Path, sys.argv[1:])
target.mkdir(parents=True, exist_ok=True)
names = []
for path in sorted(source.glob("*.svg")):
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]*", path.stem) or path.stat().st_size > 512000:
        continue
    data = path.read_bytes()
    if re.search(rb"<!ENTITY|<\?xml-stylesheet|@import|javascript:|url\(\s*['\"]?(?!#)[a-z/:]", data, re.I):
        continue
    try:
        root = ET.fromstring(data)
    except ET.ParseError:
        continue
    if root.tag != "{http://www.w3.org/2000/svg}svg":
        continue
    if any(n.tag.split("}")[-1].lower() in {"script","foreignobject","animate","set","iframe","image","a"} or
           any(k.split("}")[-1].lower().startswith("on") or
               (k.split("}")[-1] in {"href","src","base"} and not v.startswith("#"))
               for k, v in n.attrib.items()) for n in root.iter()):
        continue
    (target / path.name).write_bytes(data)
    names.append(path.stem)
if len(names) < 1000:
    raise RuntimeError("Incomplete provider logo catalogue")
(target / "index.json").write_text(json.dumps(names))
print(f"Cached {len(names)} static provider logos")
