"""One licensed human Malayalam recording from Google FLEURS (CC BY 4.0).
https://huggingface.co/datasets/google/fleurs
Source dev utterance 1538. Convert the verified source to the mobile PCM format.
"""
import hashlib
import io
from pathlib import Path
import subprocess
import sys
import tarfile
import urllib.request
import wave

url = "https://huggingface.co/datasets/google/fleurs/resolve/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data/ml_in/audio/dev.tar.gz"
size = 4 * 1024 * 1024
with urllib.request.urlopen(urllib.request.Request(url, headers={"Range": f"bytes=0-{size-1}"}), timeout=90) as response:
    header = response.read(size)
with tarfile.open(fileobj=io.BytesIO(header), mode="r|gz") as tar:
    for entry in tar:
        if entry.name == "dev/10132261924607763748.wav" and entry.isfile() and entry.size < size:
            wav = tar.extractfile(entry).read()
            break
    else:
        raise ValueError("FLEURS test recording unavailable")
if hashlib.sha256(wav).hexdigest() != "753a291d4eff703be48176ecb4b988075e62df570d8167b7727075da1633d681":
    raise ValueError("FLEURS recording checksum mismatch")
pcm = subprocess.run(
    ["ffmpeg","-nostdin","-loglevel","error","-i","pipe:0","-f","s16le","-ar","16000","-ac","1","pipe:1"],
    input=wav,check=True,capture_output=True
).stdout
with wave.open(str(Path(sys.argv[1]) / "ml-human.wav"), "wb") as output:
    output.setparams((1,2,16000,0,"NONE","not compressed"))
    output.writeframes(pcm)
