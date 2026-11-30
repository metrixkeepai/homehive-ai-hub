"""Drive the installed staging APK. Publish only screens confirmed against Android's active window."""
import os
from pathlib import Path
import re
import subprocess
import time
import xml.etree.ElementTree as ET

PACKAGE = "com.matrixkeep.app.staging"
EMAIL = "metrixkeepai+mobile-review-v1@gmail.com"
OUT = Path("native-review-evidence")
OUT.mkdir(exist_ok=True)


def adb(*args):
    cmd = subprocess.run(["adb", *args], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30)
    if cmd.returncode:
        raise RuntimeError("An Android device command failed")
    return cmd.stdout


def nodes():
    adb("shell", "uiautomator", "dump", "/sdcard/matrixkeep-review.xml")
    xml = adb("shell", "cat", "/sdcard/matrixkeep-review.xml")
    return list(ET.fromstring(xml).iter("node"))


def find(screen, label):
    options = [n for n in screen if label in [n.get("text"), n.get("content-desc")]]
    if not options:
        options = [n for n in screen if label in (n.get("content-desc") or "") or label in (n.get("text") or "")]
    return next((n for n in options if n.get("bounds") != "[0,0][0,0]"), None)


def wait(labels, scroll=False):
    for i in range(16):
        screen = nodes()
        if all(find(screen, label) is not None for label in labels):
            return screen
        if scroll and i % 2 == 1:
            width, height = map(int, re.findall(r'(\d+)x(\d+)', adb("shell", "wm", "size").decode())[-1])
            adb("shell", "input", "swipe", str(width//2), str(height*3//4), str(width//2), str(height//3), "400")
        time.sleep(0.6)
    for public in ("Open your workspace", "Invalid login credentials", "Password", "Your workspace",
                   "Passport snapshot", "Offline", "Secure session storage is unavailable.", "Dishwasher warranty",
                   "Add anything", "Device unlock is unavailable.", "Mobile-QA-Dishwasher.pdf"):
        if find(screen, public) is not None: print("Visible label:",public,flush=True)
    if (OUT / "home.png").exists():
        print("Active android component:", foreground(), flush=True)
        (OUT / "android-last-screen.png").write_bytes(adb("exec-out", "screencap", "-p"))
    raise RuntimeError("Expected native content did not appear: " + ", ".join(labels))


def tap_node(node):
    x1, y1, x2, y2 = map(int, re.findall(r'\d+', node.get("bounds")))
    adb("shell", "input", "tap", str((x1+x2)//2), str((y1+y2)//2))


def tap(label, scroll=False):
    tap_node(find(wait([label], scroll), label))


def snap(name, labels, external=False):
    screen = wait(labels)
    if external and not any(n.get("package") not in (PACKAGE, "com.android.systemui") and n.get("text") for n in screen):
        raise RuntimeError("Expected the native Android chooser")
    time.sleep(.7)
    image = adb("exec-out", "screencap", "-p")
    wait(labels)
    (OUT / (name + ".png")).write_bytes(image)
    print("Verified " + name, flush=True)


def foreground():
    lines = adb("shell", "dumpsys", "activity", "activities").decode()
    return next((line.strip()[:200] for line in lines.splitlines() if "mResumedActivity:" in line or "topResumedActivity=" in line), "")


def chooser(kind, pattern):
    for _ in range(22):
        state = foreground()
        if re.search(pattern, state, re.I):
            print("Verified system " + kind, flush=True)
            return
        time.sleep(0.5)
    raise RuntimeError("Could not verify " + kind + " in foreground: " + foreground())


def back():
    adb("shell", "input", "keyevent", "KEYCODE_BACK")


def reveal(label):
    # WebView accessibility can expose buttons that sit beneath the fixed tab bar.
    for _ in range(8):
        screen = nodes()
        match = find(screen, label)
        if match is not None:
            x1,y1,x2,y2 = map(int,re.findall(r'\d+',match.get("bounds")))
            tabs = find(screen, "Activity")
            if tabs is not None:
                top = int(re.findall(r'\d+',tabs.get("bounds"))[1])
                if y2 > y1 and y2 < top-10 and y1 > 150:
                    tap_node(match)
                    return
        w,h = map(int,re.findall(r'(\d+)x(\d+)',adb("shell","wm","size").decode())[-1])
        adb("shell","input","swipe",str(w//2),str(h*7//10),str(w//2),str(h//3),"500")
    raise RuntimeError("Could not expose the button above the tab bar: " + label)


def launch():
    adb("shell", "am", "start", "-W", "-n", PACKAGE + "/com.matrixkeep.app.MainActivity")


def input_text(value):
    # Android's shell receives the entire value as a single quoted argument.
    import shlex
    adb("shell", "input text " + shlex.quote(value))


launch()
wait(["Open your workspace"])
# Fill the installed debug app's real sign-in form without exposing the password to the IME or logs.
subprocess.run(["node", "qa/mobile/submit-android-form.mjs"],check=True)
snap("home", ["Your workspace", "6", "Dishwasher warranty"])
tap("Add")
snap("add-anything", ["Add anything", "Scan receipt", "Camera"])
tap("Passports")
tap("Cedar House", True)
snap("property-passport", ["Cedar House", "Record details", "Detached house"])
tap("Activity")
tap("Everyday dishwasher", True)
snap("asset-passport", ["Everyday dishwasher", "Record details", "DW-60"])
reveal("Share passport")
chooser("share sheet", r"ChooserActivity")
files = adb("shell", "run-as", PACKAGE, "find", "cache/passports", "-name", "MatrixKeep-passport.pdf").decode().splitlines()
assert len(files)==1 and re.fullmatch(r"cache/passports/[a-f0-9-]+/MatrixKeep-passport.pdf",files[0])
assert adb("exec-out","run-as",PACKAGE,"cat",files[0]).startswith(b"%PDF-")
(OUT / "digital-passport-share.png").write_bytes(adb("exec-out","screencap","-p"))
adb("shell", "input", "keyevent", "KEYCODE_BACK")
adb("shell", "am", "force-stop", PACKAGE)
launch()
wait(["Your workspace", "6"])
tap("Dishwasher warranty")
snap("warranty-passport", ["Dishwasher warranty", "Record details", "Kitchen appliance cover"])
tap("Sera")
snap("sera", ["Ask about your records", "Ask Sera"])

tap("Add")
tap("Upload document")
reveal("Files")
chooser("document picker", r"documentsui|DocumentsActivity")
back()
wait(["Add anything"])
tap("Take photo")
reveal("Photos")
chooser("photo library", r"PhotoPickerActivity|photopicker")
back()
wait(["Add anything"])
tap("Speak")
adb("shell","pm","grant",PACKAGE,"android.permission.RECORD_AUDIO")
reveal("Record")
wait(["Stop"])
time.sleep(2)
tap("Stop")
wait(["Recording ready for transcription."])
print("Verified native audio record and stop",flush=True)
adb("shell","svc","wifi","disable")
adb("shell","svc","data","disable")
try:
    wait(["Offline"])
finally:
    adb("shell","svc","wifi","enable")
    adb("shell","svc","data","enable")
print("Verified offline notice and restored networking",flush=True)

# The app deliberately asks before replacing an unsent recording or attachment.
def change_capture(label):
    tap(label)
    prompt = wait(["Discard this capture and start again?", "OK"])
    tap_node(find(prompt, "OK"))

change_capture("Upload document")
pdf = Path(os.environ["RUNNER_TEMP"]) / "Mobile-QA-Dishwasher.pdf"
# Render a real single-page PDF with its xref table, independent of any customer data.
stream = b"BT /F1 16 Tf 30 140 Td (MatrixKeep QA Dishwasher receipt GBP 425.00) Tj ET"
objects = [
    b"<< /Type /Catalog /Pages 2 0 R >>",
    b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
]
data = bytearray(b"%PDF-1.4\n")
offsets = []
for number, obj in enumerate(objects, 1):
    offsets.append(len(data))
    data.extend(b"%d 0 obj\n" % number + obj + b"\nendobj\n")
xref = len(data)
data.extend(b"xref\n0 6\n0000000000 65535 f \n")
for offset in offsets:
    data.extend(b"%010d 00000 n \n" % offset)
data.extend(b"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % xref)
pdf.write_bytes(data)
adb("push", str(pdf), "/sdcard/Download/Mobile-QA-Dishwasher.pdf")
adb("shell","am","broadcast","-a","android.intent.action.MEDIA_SCANNER_SCAN_FILE","-d","file:///sdcard/Download/Mobile-QA-Dishwasher.pdf")
reveal("Files")
chooser("Files",r"documentsui|DocumentsActivity")
if find(nodes(),pdf.name) is None:
    tap("Show roots")
    tap("Downloads")
tap(pdf.name,True)
wait([pdf.name,"Add anything"])
print("Verified native PDF selection and attachment preview",flush=True)
change_capture("Take photo")
reveal("Camera")
time.sleep(1)
# Handle only the camera permission or first-run prompts on the isolated emulator.
for _ in range(6):
    current = nodes()
    action = next((find(current, label) for label in ["While using the app","Only this time","Next","Got it"]
                   if find(current,label) is not None), None)
    if action is None:break
    tap_node(action)
    time.sleep(.5)
adb("shell","input","keyevent","KEYCODE_CAMERA")
for _ in range(10):
    current=nodes()
    if find(current,"Capture preview 1") is not None:break
    options=["Done","Use photo","Confirm","OK","Save","Crop","Shutter"]
    n=next((find(current,v) for v in options if find(current,v) is not None),None)
    if n is not None:tap_node(n)
    time.sleep(.6)
snap("camera-preview",["Capture preview 1","Retake"])
