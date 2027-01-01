import assert from "node:assert/strict";
import {mkdir,writeFile} from "node:fs/promises";
export async function verifyProjectBrowser(base:string,proposalId:string,clients:any,checks:string[],phase="workspace"){
  const port = process.env.PROJECT_CHROME_PORT || "9333";
  const tabs=await(await fetch(`http://127.0.0.1:${port}/json`)).json(),tab=tabs.find((t:any)=>t.type==="page");assert.ok(tab,"需要独立 Chrome 调试会话");
  const ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise<void>((resolve,reject)=>{ws.addEventListener("open",()=>resolve(),{once:true});ws.addEventListener("error",()=>reject(new Error("CDP连接失败")),{once:true});});
  let seq=0,accept=false,dialogs=0;const pending=new Map<number,any>();
  ws.addEventListener("message",e=>{const m=JSON.parse(String(e.data));if(m.method==="Page.javascriptDialogOpening"){dialogs++;void send("Page.handleJavaScriptDialog",{accept});return;}if(m.id){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result);}});
  function send(method:string,params:any={}):Promise<any>{return new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});}
  async function evalJs(expression:string){const r=await send("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||"页面执行失败");return r.result.value;}
  async function until(expression:string){for(let n=0;n<140;n++){if(await evalJs(`Boolean(${expression})`))return;await new Promise(r=>setTimeout(r,100));}throw new Error("页面等待超时："+expression);}
  async function click(text:string){assert.ok(await evalJs(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===${JSON.stringify(text)});if(!b||b.disabled)return false;b.click();return true})()`),"缺少按钮："+text);}
  async function input(label:string,value:string){await evalJs(`(()=>{const l=[...document.querySelectorAll('.project-editor label')].find(x=>x.firstChild.textContent===${JSON.stringify(label)});const t=l.querySelector('input,textarea');Object.getOwnPropertyDescriptor(t instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(t,${JSON.stringify(value)});t.dispatchEvent(new Event('input',{bubbles:true}))})()`);}
  async function signIn(c:any) {
    await send("Network.setCookie",{url:base,name:"sp_session",value:c.cookie.slice("sp_session=".length)});
    await send("Page.navigate",{url:base});
    await until("[...document.querySelectorAll('aside button')].some(x=>x.innerText.includes('我的待办'))");
  }
  async function open(c:any){
    await signIn(c);
    const project = "[...document.querySelectorAll('[aria-label=最近方案] li')].find(x=>x.innerText.includes('三批完整专业与商务闭环验收'))";
    await until(project);
    await evalJs(`${project}.querySelector('button').click()`);
    await until("document.querySelector('.project-tabs')");
  }
  async function openInboxItem(client:any, action:string, label = "") {
    await signIn(client);
    await evalJs("[...document.querySelectorAll('aside button')].find(x=>x.innerText.includes('我的待办')).click()");
    const item = `[...document.querySelectorAll('.inbox-item')].find(x=>x.innerText.includes('三批完整专业与商务闭环验收') && x.innerText.includes(${JSON.stringify(action)}) && x.innerText.includes(${JSON.stringify(label)}))`;
    await until(item);
    await evalJs(`${item}.querySelector("button").click()`);
  }
  try{
    await mkdir("data/qa/project",{recursive:true});await send("Page.enable");await send("Runtime.enable");await send("Network.enable");await send("Emulation.setDeviceMetricsOverride",{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
    if (phase === "waiting-review") {
      await openInboxItem(clients.finance, "查看前序进度");
      await until("document.querySelector('dialog[open] .approval-brief')?.innerText.includes('财务审核 · 等待前序')");
      await evalJs("document.querySelector('dialog[open] button[aria-label=关闭窗口]').click()");
      await until("document.activeElement.id.startsWith('review-step-') && document.activeElement.innerText.includes('等待前序')");
      assert.equal(await evalJs("Boolean(document.activeElement.querySelector('form'))"), false);
      checks.push("Chrome：等待前序可看固定快照和节点进度，当前节点未开放办理");
      return;
    }
    if (phase === "technical-review" || phase === "final-review") {
      await openInboxItem(phase === "technical-review" ? clients.chemist : clients.leader, "查看送审快照");
      await until("document.querySelector('dialog[open][aria-label=固定送审快照]')?.innerText.includes('V1.3')");
      if (phase === "technical-review") {
        const url = await evalJs("location.href");
        assert.match(new URL(url).pathname, new RegExp(`/proposals/${proposalId}/approvals/`));
        assert.ok(new URL(url).searchParams.get("stepId"));
        const timeOrigin = await evalJs("performance.timeOrigin");
        await send("Page.reload");
        await until(`performance.timeOrigin !== ${timeOrigin} && document.querySelector('dialog[open][aria-label=固定送审快照]')?.innerText.includes('V1.3')`);
        assert.equal(await evalJs("location.href"), url);
        checks.push("Chrome：固定审批快照深链接刷新后仍打开目标送审版本");
      }
      await until("document.querySelector('dialog[open] .approval-brief')?.innerText.includes('已确认试验结论及适用范围')");
      assert.ok(await evalJs("document.querySelector('.approval-brief').innerText.includes('可比较 4/3')"));
      assert.deepEqual(await evalJs("[...document.querySelectorAll('.approval-brief-steps strong')].map(x=>x.innerText)"), ["应用化学师", "合规专员", "供应与质量", "法务审核", "财务审核", "审批领导"]);
      assert.equal(await evalJs("document.querySelector('dialog[open]').innerText.includes('PRIVATE-PROFIT')"), false);
      if (phase === "technical-review") {
        assert.ok(await evalJs("document.querySelector('.approval-brief').innerText.includes('请补充适用工况限制')"));
        await click("对照上轮送审 V1.2");
        await until("document.querySelector('.proposal-version-change summary')?.innerText.includes('客户应用场景理解')");
        await evalJs("document.querySelector('.proposal-version-change summary').click()");
        await until("document.querySelector('.proposal-version-pair .added')?.innerText.includes('本轮新增工况限制')");
        const approvalShot = await send("Page.captureScreenshot", { format:"png", captureBeyondViewport:false });
        await writeFile("data/qa/project/approval-brief.png", Buffer.from(approvalShot.data, "base64"));
      }
      await evalJs("document.querySelector('dialog[open] button[aria-label=关闭窗口]').click()");
      await until("document.activeElement.id.startsWith('review-step-') && document.activeElement.innerText.includes('确认审核')");
      checks.push(phase === "technical-review" ? "Chrome：化学师打开固定 V1.3 快照，核对上轮 V1.2 差异后定位技术审核" : "Chrome：领导打开固定 V1.3 快照并定位终审");
      return;
    }
    if (phase === "withdrawn") {
      await open(clients.engineer);
      await click("样品与试验");
      await until("document.body.innerText.includes('专业对象的引用资料已撤回')");
      checks.push("Chrome：资料撤回后试验结论显示明确复核原因");
      return;
    }
    await signIn(clients.engineer);
    await until("document.querySelector('[aria-label=按本人职责显示的工作队列]') && document.querySelector('[aria-label=最近方案]')");
    await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
    assert.ok(await evalJs("document.documentElement.scrollWidth <= innerWidth + 1"), "移动端工作台横向溢出");
    await evalJs("document.querySelector('button[aria-label=打开导航]').click()");
    await until("document.querySelector('dialog.mobile-navigation[open] [aria-label=我的待办]')");
    await evalJs("document.querySelector('button[aria-label=关闭导航]').click()");
    await send("Emulation.setDeviceMetricsOverride",{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
    await until("[...document.querySelectorAll('header button')].some(b=>b.innerText==='＋ 新建方案' && !b.disabled)");
    await click("＋ 新建方案");
    await until("document.querySelector('.p0-new-project [name=scene]') && document.querySelector('.p0-drop-zone')");
    await evalJs(`(() => {
      const field = document.querySelector('.p0-new-project [name=scene]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '合成客户目标');
      field.dispatchEvent(new Event('input',{bubbles:true}));
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(['kind,value\\nsynthetic,1'], 'synthetic.csv', {type:'text/csv'}));
      document.querySelector('.p0-drop-zone').dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer}));
    })()`);
    await until("document.querySelector('.p0-material-list')?.innerText.includes('synthetic.csv')");
    await evalJs("document.querySelector('.p0-new-project form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))");
    await until("document.querySelector('.p0-new-project [role=alert]')?.innerText.includes('请确认有权保存')");
    checks.push("Chrome：角色工作队列、最近方案、390 像素导航和开局拖放；无资料保存授权时不提交");
    await open(clients.engineer);
    await until("document.querySelector('[aria-label=方案首页]') && document.querySelector('#submission-precheck')?.innerText.includes('首个阻断项')");
    assert.equal(await evalJs("document.querySelector('#submission-precheck details').open"), false);
    await until("document.querySelector('.route-summary')?.innerText.includes('80.00 CNY') && document.querySelector('.route-summary').innerText.includes('3/3')");
    await until("document.querySelector('#workspace-validation-0')?.innerText.includes('核对试验记录适用范围')");
    const runsPath = `/api/proposals/${proposalId}/workspace`;
    const documentsPath = `/api/documents?proposalId=${proposalId}`;
    await evalJs(`(() => {
      const fetchOriginal = window.fetch;
      performance.clearResourceTimings();
      window.fetch = async (path, options) => {
        if (path !== ${JSON.stringify(runsPath)}) return fetchOriginal(path, options);
        window.fetch = fetchOriginal;
        const response = await fetchOriginal(path, options);
        const state = await response.json();
        state.runs[0] = { ...state.runs[0], status: 'running', modelRequests: 1, events: [
          { id: 1, type: 'queued', created_at: new Date().toISOString(), payload: {} },
          { id: 2, type: 'tool_completed', created_at: new Date().toISOString(), payload: { name: 'read_proposal' } },
        ] };
        return Response.json(state);
      };
    })()`);
    await click("刷新工作空间");
    await until("document.querySelector('.p0-run-log summary')?.innerText.includes('1 次模型请求')");
    assert.equal(await evalJs("document.querySelector('.p0-run-log').open"), false);
    await evalJs("document.querySelector('.p0-run-log summary').click()");
    await until("document.querySelector('.workspace-trace [aria-current=step]')?.innerText.includes('理解当前方案')");
    await until("!document.querySelector('.workspace-trace [aria-current=step]') && document.querySelector('#workspace-validation-0')?.innerText.includes('查看协作待办') === false");
    await new Promise(resolve => setTimeout(resolve, 2100));
    const getCount = (path: string) => evalJs(`performance.getEntriesByName(location.origin + ${JSON.stringify(path)}).length`);
    assert.equal(await getCount(runsPath), 2, "运行状态拉取一次，结束后停止轮询");
    assert.equal(await getCount(documentsPath), 1, "轮询期间只读取一次资料目录");
    assert.equal(await getCount("/api/workspace/config"), 1, "轮询期间只读取一次配置");
    checks.push("Chrome：合成运行事件呈现执行步骤，仅轮询任务状态，结束后停止");
    await click("预填验证计划 →");
    await until("document.querySelector('dialog.project-drawer[open] .project-editor input')?.value==='核对试验记录适用范围'");
    assert.ok(await evalJs("document.querySelector('dialog.project-drawer textarea').value.includes('注明合成记录的适用条件')"));
    await click("暂存草稿");
    await until("document.body.innerText.includes('待补齐 · 核对试验记录适用范围')");
    await click("继续填写 →");
    await until("document.querySelector('dialog.project-drawer[open] .project-editor input')?.value==='核对试验记录适用范围'");
    accept=true;
    await click("关闭编辑");
    await until("!document.querySelector('dialog.project-drawer[open]')");
    accept=false;
    await click("AI推进");
    await until("document.querySelector('#workspace-validation-0')");
    checks.push("Chrome：验证建议预填目标和验收口径，缺项草稿暂存和恢复");
    await evalJs("[...document.querySelectorAll('#workspace-validation-0 button')].find(b=>b.innerText.includes('转为协作待办')).click()");
    await until("document.querySelector('dialog[open][aria-label=指派协作待办] select').options.length>1");
    await evalJs(`(()=>{
      const form=document.querySelector('dialog[open] form');
      form.elements.label.value='浏览器确认验证边界';
      form.elements.description.value='提交合成记录的适用条件及核对结论';
      form.elements.assigneeId.value=${JSON.stringify(clients.quality.id)};
      form.elements.dueOn.value='2099-02-01';
      form.requestSubmit();
    })()`);
    await until("document.activeElement.id.startsWith('project-record-') && document.activeElement.innerText.includes('浏览器确认验证边界')");
    await evalJs("[...document.activeElement.querySelectorAll('button')].find(b=>b.innerText.includes('查看待办来源')).click()");
    await until("document.activeElement.id==='workspace-validation-0' && document.activeElement.innerText.includes('查看协作待办')");
    await click("方案编制与送审 →");
    await until("[...document.querySelectorAll('button')].some(x=>x.innerText==='版本对照')");
    await click("版本对照");
    await until("document.querySelector('dialog[open] .proposal-version-select')");
    await click("比较已保存版本");
    await until("document.querySelector('dialog[open] .proposal-version-changes')?.innerText.includes('V1.1 → V1.2')");
    await until("document.querySelector('dialog[open] .version-line i')");
    await evalJs("document.querySelector('dialog[open] .proposal-version-changes input').click()");
    await until("!document.querySelector('dialog[open] .version-line.same')");
    await evalJs("document.querySelector('dialog[open] button[aria-label=关闭窗口]').click()");
    await until("document.querySelector('.outline-meta')?.innerText.includes('条引用')");
    const savedBody = await evalJs("document.querySelector('#requirements textarea').value");
    const editorUrl = await evalJs("location.href");
    await evalJs(`(() => {
      const field = document.querySelector('#requirements textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, '浏览器未保存正文');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until("document.querySelector('.dirty-indicator')");
    const beforeDialog = dialogs;
    await evalJs("void setTimeout(() => history.back(), 0)");
    await until(`location.href === ${JSON.stringify(editorUrl)} && document.querySelector('#requirements textarea')?.value === '浏览器未保存正文'`);
    for (let i = 0; i < 40 && dialogs === beforeDialog; i++) await new Promise(resolve => setTimeout(resolve, 75));
    assert.equal(dialogs, beforeDialog + 1);
    await until(`location.href === ${JSON.stringify(editorUrl)} && document.querySelector('#requirements textarea')?.value === '浏览器未保存正文'`);
    accept = true;
    await evalJs("void setTimeout(() => history.back(), 0)");
    await until("document.querySelector('.workspace-composer,.manual-start')");
    accept = false;
    await evalJs("void setTimeout(() => history.forward(), 0)");
    await until(`location.href === ${JSON.stringify(editorUrl)} && document.querySelector('#requirements textarea')?.value === ${JSON.stringify(savedBody)}`);
    checks.push("Chrome：编制大纲与版本差异可读，取消后退保留草稿，确认后前进恢复已保存内容");
    await click("AI工作空间 →");
    await until("document.querySelector('#submission-precheck summary')");
    await evalJs("if (!document.querySelector('#submission-precheck details').open) document.querySelector('#submission-precheck summary').click()");
    const blockingQuestion = "[...document.querySelectorAll('#submission-precheck li')].find(x=>x.innerText.includes('确认验收方') && x.querySelector('button').innerText.includes('核对应用与路线'))";
    await until(blockingQuestion);
    await evalJs(`${blockingQuestion}.querySelector('button').click()`);
    await until("document.activeElement.id.startsWith('project-record-') && document.activeElement.innerText.includes('确认验收方')");
    assert.ok(await evalJs("document.body.innerText.includes('已排除')"));
    await evalJs("document.querySelector('.workspace-refs button').click()");
    await until("document.querySelector('dialog[open] mark')?.innerText.includes('合成技术说明')");
    assert.ok(await evalJs("document.querySelector('dialog[open]').innerText.includes('V1') && document.querySelector('dialog[open]').innerText.includes('已发布')"));
    await evalJs("document.querySelector('dialog[open] button[aria-label=关闭窗口]').click()");
    await click("＋ 应用事实");await input("名称","浏览器新增现场事实");await input("事实原话与规范表达","浏览器合成事实，待客户核实");await input("来源及核对说明","合成软件验收人工输入来源");await click("保存候选");await until("document.body.innerText.includes('专业对象已保存为候选')");
    await click("样品与试验");await until("document.body.innerText.includes('原始结果12')");
    assert.ok(await evalJs("[...document.querySelectorAll('.impact-dependency')].some(x=>/引用 r[0-9]+ → 当前 r[0-9]+/.test(x.innerText))"));
    await until("document.querySelector('.trial-progress') && document.body.innerText.includes('可比较 3/3')");
    await click("查看已排除路线A →");
    await until("document.activeElement.id.startsWith('project-record-') && document.activeElement.innerText.includes('路线A')");
    await click("样品与试验");
    await until("document.body.innerText.includes('原始结果12')");
    await click("＋ 原始结果");
    await until("document.querySelector('dialog.project-drawer[open] .project-editor')");
    await evalJs("(()=>{const s=document.querySelector('.project-editor select');s.value=[...s.options].find(o=>o.textContent==='B验证计划').value;s.dispatchEvent(new Event('change',{bubbles:true}))})()");
    await until("[...document.querySelectorAll('.project-array input')].some(x=>x.value==='合成单位')");await input("名称","浏览器原始结果");await input("原始记录、异常与缺测说明","合成原始读数和缺测说明，非真实实验");
    const enterReading = (value: string) => evalJs(`(() => {
      const field = document.querySelector('.project-array input[inputmode=decimal]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await enterReading("12.1234567");
    await click("保存候选");
    await until("document.querySelector('.project-array .project-field-error')?.innerText.includes('最多6位小数')");
    await enterReading("12");
    await click("保存候选");
    await until("!document.querySelector('dialog.project-drawer[open]') && document.body.innerText.includes('专业对象已保存为候选')");
    await click("价值与商务");await until("document.body.innerText.includes('PRIVATE-PROFIT-NOTES-DO-NOT-EXPORT')");
    const shot=await send("Page.captureScreenshot",{format:"png",captureBeyondViewport:false});await writeFile("data/qa/project/desktop.png",Buffer.from(shot.data,"base64"));
    await click("＋ 客户价值");
    await input("名称","未保存的合成测算");
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    assert.ok(await evalJs("document.querySelector('.project-drawer').scrollWidth <= innerWidth + 1"), "移动端抽屉内容可完整显示");
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    const beforeClose = dialogs;
    await click("关闭编辑");
    await until("document.querySelector('dialog.project-drawer[open] .project-editor input')?.value === '未保存的合成测算'");
    assert.equal(dialogs, beforeClose + 1);
    accept = true;
    await click("关闭编辑");
    await until("!document.querySelector('dialog.project-drawer[open]')");
    accept = false;
    await click("AI推进");
    await until("document.querySelector('.workspace-composer,.manual-start')");
    checks.push("Chrome：专业对象抽屉校验原始读数，保存关闭，取消关闭保留本地输入");
    await click("应用与路线");await until("document.body.innerText.includes('浏览器新增现场事实')");await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});assert.ok(await evalJs("document.documentElement.scrollWidth<=innerWidth+1"),"移动端横向溢出");const mobile=await send("Page.captureScreenshot",{format:"png",captureBeyondViewport:false});await writeFile("data/qa/project/mobile.png",Buffer.from(mobile.data,"base64"));
    await send("Emulation.setDeviceMetricsOverride",{width:1440,height:1000,deviceScaleFactor:1,mobile:false});await open(clients.chemist);await click("价值与商务");await until("document.body.innerText.includes('客户价值情景')");assert.equal(await evalJs("document.body.innerText.includes('PRIVATE-PROFIT-NOTES-DO-NOT-EXPORT')"),false);
    await openInboxItem(clients.quality, "打开协作待办", "已逾期");
    await until("document.activeElement.id.startsWith('project-record-') && document.activeElement.innerText.includes('逾期协作样例')");
    await openInboxItem(clients.quality, "打开协作待办", "浏览器确认验证边界");
    await until("document.activeElement.id.startsWith('project-record-') && document.activeElement.innerText.includes('浏览器确认验证边界')");
    await evalJs("(()=>{ const form=document.activeElement.querySelector('.task-completion'); form.elements.note.value='浏览器合成回执，记录验证边界'; form.requestSubmit(); })()");
    await until("document.body.innerText.includes('已保存完成依据')");
    checks.push("Chrome：从 AI 验证候选指派责任人与期限，定位来源，责任人从个人待办办理并保存回执");
    checks.push("Chrome：已保存版本对照、首页阻断、原文定位、跨工作区定位影响对象、逾期待办、成本隔离及 390 像素布局");
    await writeFile("data/qa/project/browser.json",JSON.stringify({createdAt:new Date().toISOString(),synthetic:true,realBrowser:true,checks:checks.slice(-1)},null,2));
  }finally{await send("Network.deleteCookies",{url:base,name:"sp_session"});await send("Page.navigate",{url:base});ws.close();}
}
