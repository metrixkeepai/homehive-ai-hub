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


def launch():
    adb("shell", "am", "start", "-W", "-n", PACKAGE + "/com.matrixkeep.app.MainActivity")


def input_text(value):
    # Android's shell receives the entire value as a single quoted argument.
    import shlex
    adb("shell", "input text " + shlex.quote(value))


launch()
screen = wait(["Open your workspace"])
fields = [n for n in screen if n.get("class") == "android.widget.EditText"]
tap_node(fields[0])
input_text(EMAIL)
edits = [n for n in nodes() if n.get("class") == "android.widget.EditText"]
tap_node(edits[1])
input_text(os.environ["MOBILE_QA_REVIEW_PASSWORD"])
adb("shell", "input", "keyevent", "KEYCODE_BACK")
tap("Sign in")
snap("home", ["Your workspace", "6", "Dishwasher warranty"])
tap("Add")
snap("add-anything", ["Add anything", "Scan receipt", "Camera"])
tap("Passports")
tap("Cedar House", True)
snap("property-passport", ["Cedar House", "Record details", "Detached house"])
tap("Activity")
tap("Everyday dishwasher", True)
snap("asset-passport", ["Everyday dishwasher", "Record details", "DW-60"])
tap("Share passport", True)
# Android's system sharesheet displays the exported PDF's filename.
snap("digital-passport-share", ["MatrixKeep-passport.pdf"], external=True)
adb("shell", "input", "keyevent", "KEYCODE_BACK")
adb("shell", "am", "force-stop", PACKAGE)
launch()
wait(["Your workspace", "6"])
tap("Dishwasher warranty")
snap("warranty-passport", ["Dishwasher warranty", "Record details", "Kitchen appliance cover"])
tap("Sera")
snap("sera", ["Ask about your records", "Ask Sera"])
