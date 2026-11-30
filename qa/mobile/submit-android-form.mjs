import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
const adb = (...args) => execFileSync("adb", args, {encoding:"utf8"}).trim();
const pid = adb("shell", "pidof", "com.matrixkeep.app.staging");
assert.match(pid, /^\d+$/);
const port = adb("forward", "tcp:0", "localabstract:webview_devtools_remote_" + pid);
assert.match(port, /^\d+$/);
let socket;
try {
  const pages = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  const page = pages.find(p => p.type === "page" && new URL(p.url).origin === "https://localhost");
  assert.ok(page, "Expected staging WebView on local app origin");
  const channel = new URL(page.webSocketDebuggerUrl);
  assert.ok(["127.0.0.1","localhost"].includes(channel.hostname) && channel.port === port);
  socket = new WebSocket(channel);
  await new Promise((resolve,reject) => {socket.onopen=resolve;socket.onerror=()=>reject(Error("Cannot attach test driver"));});
  const script = `(function(email,password) {
    if (location.origin !== "https://localhost") return false;
    const form = document.querySelector("main.auth form");
    if (!form) return false;
    for (const [type,value] of [["email",email],["password",password]]) {
      const field=form.querySelector("input[type="+type+"]");
      if (!field) return false;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(field,value);
      field.dispatchEvent(new Event("input",{bubbles:true}));
    }
    form.requestSubmit();
    return true;
  })`;
  const credential=process.env.MOBILE_QA_REVIEW_PASSWORD;
  assert.ok(credential?.length>=24);
  const expression = script+"("+JSON.stringify("metrixkeepai+mobile-review-v1@gmail.com")+","+JSON.stringify(credential)+")";
  const response = new Promise((resolve,reject) => {
    const timer = setTimeout(()=>reject(Error("Sign-in form timed out")),10000);
    socket.onmessage = e => {
      const msg=JSON.parse(e.data);
      if(msg.id===1) {clearTimeout(timer);resolve(msg.result?.result?.value===true);}
    };
  });
  socket.send(JSON.stringify({id:1,method:"Runtime.evaluate",params:{expression,returnByValue:true}}));
  assert.equal(await response,true,"Staging sign-in form unavailable");
  await delay(250);
} finally {
  socket?.close();
  adb("forward","--remove","tcp:"+port);
}
