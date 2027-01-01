import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

// Real Chrome (CDP) + real model acceptance against a synthetic demo instance.
// Run it against a COPY of data/demo-instance: it adopts facts and so creates a new revision.
//   DEMO_DATA_DIR=/tmp/demo-qa DEMO_PORT=3202 DEMO_MODEL_API_KEY=... npm run demo:start
//   DEMO_DATA_DIR=/tmp/demo-qa DEMO_PORT=3202 node --import tsx scripts/verify-demo-browser.ts
const dataDir = resolve(process.env.DEMO_DATA_DIR || "./data/demo-instance");
const base = `http://127.0.0.1:${process.env.DEMO_PORT || 3201}`;
const chromePort = process.env.PROJECT_CHROME_PORT || "9333";
const manifest = JSON.parse(await readFile(resolve(dataDir, "private-manifest.json"), "utf8"));
const sample = manifest.work as { id: string; title: string };
let cookie = "", csrf = "";
async function api(path: string, method = "GET", body?: any) {
  const r = await fetch(base + "/api" + path, { method, headers: { origin: base, cookie, "x-csrf-token": csrf, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const d = await r.json();
  assert.ok(r.ok, `${path}: ${r.status} ${JSON.stringify(d)}`);
  if (path === "/login") { cookie = r.headers.get("set-cookie")!.split(";")[0]; csrf = d.csrf; }
  return d;
}
await api("/login", "POST", { email: manifest.accounts.engineer.email, password: manifest.accounts.engineer.password });
const docs = await api(`/documents?proposalId=${sample.id}`);
assert.ok(docs.some((d: any) => d.kind === "customer" && d.status === "published" && d.allow_model), "演示方案缺少已发布且允许模型使用的客户资料");

const tabs = await (await fetch(`http://127.0.0.1:${chromePort}/json`)).json();
const tab = tabs.find((t: any) => t.type === "page");
assert.ok(tab, "需要带 --remote-debugging-port 的真实 Chrome");
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise<void>((ok, bad) => { ws.addEventListener("open", () => ok(), { once: true }); ws.addEventListener("error", () => bad(new Error("Chrome连接失败")), { once: true }); });
let seq = 0, dialogs = 0;
const pending = new Map<number, any>();
ws.addEventListener("message", e => {
  const m = JSON.parse(String(e.data));
  if (m.method === "Page.javascriptDialogOpening") { dialogs++; void send("Page.handleJavaScriptDialog", { accept: false }); return; }
  if (!m.id) return;
  const p = pending.get(m.id); pending.delete(m.id);
  m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
});
function send(method: string, params: any = {}): Promise<any> { return new Promise((ok, bad) => { const id = ++seq; pending.set(id, { resolve: ok, reject: bad }); ws.send(JSON.stringify({ id, method, params })); }); }
async function evaluate(expression: string) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || "页面执行失败");
  return r.result.value;
}
async function until(expression: string, tries = 120) {
  for (let i = 0; i < tries; i++) { if (await evaluate(`Boolean(${expression})`)) return; await new Promise(r => setTimeout(r, 250)); }
  throw new Error("页面等待超时: " + expression);
}
async function click(text: string) {
  assert.ok(await evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});if(!b||b.disabled)return false;b.click();return true})()`), "缺少按钮：" + text);
}
async function shot(name: string) { const s = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); await writeFile(`data/qa/workspace/${name}.png`, Buffer.from(s.data, "base64")); }
const workspaceUrl = `${base}/proposals/${sample.id}/workspace`;
const checks: string[] = [];
try {
  await mkdir("data/qa/workspace", { recursive: true });
  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  await send("Network.setCookie", { url: base, name: "sp_session", value: cookie.slice("sp_session=".length) });
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: workspaceUrl });
  await until("document.querySelector('.workspace-submit .primary')");
  assert.ok(await evaluate("document.querySelector('.workspace-composer').getBoundingClientRect().width>500"), "桌面主工作区必须有足够可读宽度");
  checks.push("Chrome 直达 AI 工作空间，桌面主工作区宽度可读");

  const prompt = "这是合成软件演示。先读取当前方案，检索并读取本次客户资料，检查候选产品。围绕PCBA清洗提出优先追问和验证计划，并提取少量有原文引用的候选事实。引用可使用完整连续客户原文，start为0。没有技术说明，chapters为空，不给出真实产品或工艺承诺。";
  await evaluate(`(()=>{const t=document.querySelector('.workspace-composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${JSON.stringify(prompt)});t.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await until("document.querySelector('.workspace-composer textarea').value.length>0");
  await evaluate("document.querySelector('.workspace-consent input').click()");
  await until("!document.querySelector('.workspace-submit .primary').disabled");
  await click("交给 AI 推进 →");
  await until("document.querySelector('.workspace-result') && document.body.innerText.includes('有依据的候选事实')", 1200);
  await until("document.querySelector('.workspace-fact input:not(:disabled)')");
  await evaluate("document.querySelector('.workspace-refs button').click()");
  await until("document.querySelector('dialog[open] mark')");
  await click("关闭 ×");
  await shot("desktop-result");
  checks.push("真实模型经浏览器发起任务，返回工具过程和带原文引用的候选事实，引用高亮可打开");

  await evaluate("document.querySelector('.workspace-fact input:not(:disabled)').click()");
  await until("!document.querySelector('.workspace-apply button').disabled");
  await evaluate("document.querySelector('.workspace-apply button').click()");
  await until("document.body.innerText.includes('已采用到方案新修订')");
  const saved = await api(`/proposals/${sample.id}`);
  assert.ok(saved.body.confirmedRequirements.length > 0, "采用后方案没有新增已确认需求");
  checks.push("勾选候选事实并确认采用，方案生成新修订并保存已确认需求");

  await send("Page.navigate", { url: workspaceUrl });
  await until("document.querySelector('.workspace-composer')");
  await until("document.body.innerText.includes('已采用到 V')");
  await evaluate("scrollTo(0,0)");
  await shot("desktop");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth+1"), "390像素页面不能横向溢出");
  await shot("mobile");
  checks.push("刷新后历史与采用结果仍在，390像素无横向溢出");

  await writeFile("data/qa/workspace/demo-browser.json", JSON.stringify({ createdAt: new Date().toISOString(), realBrowser: true, realModel: true, synthetic: true, checks }, null, 2));
  console.log(JSON.stringify({ passed: true, dialogs, checks }, null, 2));
} finally {
  await send("Network.deleteCookies", { url: base, name: "sp_session" }).catch(() => {});
  ws.close();
  await api("/logout", "POST").catch(() => {});
}
