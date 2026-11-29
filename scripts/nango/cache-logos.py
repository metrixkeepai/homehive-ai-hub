"""Cache static vendor SVG artwork. Reject active or externally referenced content."""
import base64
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
    # Some official marks wrap a single PNG/JPEG in an Illustrator SVG.
    # Rebuild the wrapper from validated image bytes only.
    embedded = [v for node in root.iter() if node.tag == "{http://www.w3.org/2000/svg}image"
                for k, v in node.attrib.items() if k.split("}")[-1] == "href"]
    if len(embedded) == 1:
        match = re.fullmatch(r"data:image/(png|jpeg);base64,([A-Za-z0-9+/=\s]+)", embedded[0])
        if match:
            try:
                binary = base64.b64decode("".join(match[2].split()), validate=True)
            except ValueError:
                continue
            if not binary.startswith(b"\x89PNG\r\n\x1a\n" if match[1] == "png" else b"\xff\xd8\xff"):
                continue
            url = "data:image/" + match[1] + ";base64," + base64.b64encode(binary).decode("ascii")
            clean = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><image width="100" height="100" preserveAspectRatio="xMidYMid meet" href="' + url + '"/></svg>'
            (target / path.name).write_text(clean)
            names.append(path.stem)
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
