import type {WorkspaceResult} from "../shared/workspace";
import React,{useEffect,useId,useRef,useState} from "react";
import { createPortal } from "react-dom";
import { CitationPicker,type Api } from "./Knowledge";
import { EvidenceLinks, SourceDialog } from "./Presentation";
import { projectDataSchema,projectLabels,projectKinds,type ProjectKind } from "../shared/project";
import { roleLabels,type Role } from "../shared/workflow";
import type { Citation } from "../shared/evidence";
import type { HandoffOrigin } from "../shared/task-handoff";
import type { HandoffPrompt } from "./TaskHandoff";

export type ProjectView = "application" | "experiments" | "value" | "delivery";
const tabs: Record<ProjectView, ProjectKind[]> = {
  application: ["fact", "hypothesis", "question", "recommendation"],
  experiments: ["test_plan", "test_run", "conclusion"],
  value: ["value", "commercial"],
  delivery: ["opportunity", "task"],
};
type Field=[string,string,string?];
const fields:Record<ProjectKind,Field[]>={
  fact:[["attributeKey","可比较属性键（同一指标统一填写）"],["statement","事实原话与规范表达","area"],["value","数值（未知留空）","decimal"],["unit","单位"],["conditions","方法/工况与适用条件","area"],["origin","资料性质","origin"],["sourceNote","来源及核对说明","area"]],
  hypothesis:[["statement","可能原因与解释","area"],["support","支持证据与尚待验证之处","area"],["counterEvidence","反对证据与排除条件","area"]],
  question:[["question","需要确认的问题","area"],["reason","影响哪条判断","area"],["blocking","未解决会阻断正式方案","bool"],["resolved","已取得答复","bool"],["answer","客户答复/处理结果","area"],["sourceNote","答复来源"]],
  recommendation:[["productId","候选产品（也可仅比较路线）","product"],["rationale","推荐或候选理由","area"],["exclusions","不适用及排除条件","area"],["counterEvidence","反对证据、失败案例或尚未定位","area"],["reconsiderWhen","重新考虑所需条件","area"],["decision","工程取舍","decision"],["validationRequired","正式采用前需要试验验证","bool"]],
  test_plan:[["recommendationId","验证哪条路线","recommendation"],["objective","验证目标","area"],["sampleBatch","样品/批次编号"],["method","方法及版本"],["conditions","固定工况与条件","area"],["control","基线/对照安排","area"],["repeats","必做次数（逐次达标）","integer"]],
  test_run:[["planId","已获技术确认的计划","test_plan"],["sampleBatch","实际样品批次"],["method","实际方法及版本"],["conditions","实际工况与条件","area"],["rawNotes","原始记录、异常与缺测说明","area"]],
  conclusion:[["runId","本次原始结果","test_run"],["recommendationId","对应推荐路线","recommendation"],["scope","结论适用范围及迁移限制","area"],["interpretation","观察、可能解释及后续动作","area"]],
  value:[["basis","同一产出/处理量及合格标准","area"],["period","比较期间"],["currency","币种","currency"],["equivalence","效果等效的证据状态","equivalence"],["assumptions","假设、纳入费用与排除范围","area"],["outputQuantity","合格产出量（未知留空）","decimal"]],
  commercial:[["mode","成果类型","mode"],["currency","币种（均为不含税同口径）","currency"],["quantity","数量","decimal"],["netUnitPrice","不含税净单价","decimal"],["unitCost","单位销售成本（内部）","decimal"],["discount","未体现的额外折让","decimal"],["specialExpense","未重复计入的样品/检测/服务费用","decimal"],["validUntil","有效期","date"],["publicTerms","允许对客披露的条件与限制","area"],["internalNotes","内部评语（不进入AI和对客文件）","area"],["sourceNote","成本/价格来源、费用归类及舍入口径","area"],["supplyCommitment","是否涉及规格/批次/交期承诺","nullableBool"],["legalException","是否涉及非标准条款或保证","nullableBool"]],
  opportunity:[["problem","客户问题与价值线索","area"],["source","商机来源"],["priority","优先级","priority"],["targetDate","目标日期","nullableDate"],["stage","受理状态","stage"],["reason","受理/暂停/终止原因","area"]],
  task:[["description","目标、阻塞与完成依据","area"],["assigneeId","责任人","user"],["dueOn","期限","nullableDate"],["done","已完成","bool"],["completionNote","完成依据","area"]],
};
const choices:Record<string,[string,string][]>= {
  origin:[["customer","客户原话"],["technical","技术资料"],["compliance","安全与合规资料"],["case","脱敏案例"],["mixed","混合来源 · 需拆分"],["observation","现场观察"],["expert","专家输入"]],decision:[["candidate","候选待比较"],["selected","选定路线"],["excluded","排除"]],currency:[["CNY","CNY"],["USD","USD"],["EUR","EUR"]],equivalence:[["unknown","尚未判断"],["assumed","情景假设"],["confirmed","有依据，待独立技术确认"]],mode:[["technical","纯技术成果（核对费用与经济承诺）"],["quote","包含报价"]],priority:[["high","高"],["normal","普通"],["low","低"]],stage:[["reported","已上报"],["accepted","已受理"],["paused","暂缓"],["closed","终止/关闭"]],
};
function blank(kind:ProjectKind):any {
  const base:any={kind,label:"",citations:[]};for(const [key,,type]of fields[kind])base[key]=type==="bool"?false:["decimal","nullableBool","nullableDate","user","product"].includes(type||"")?null:type==="integer"?1:"";
  if(kind==="fact")base.origin="customer";
  if(kind==="recommendation"){base.decision="candidate";base.validationRequired=true;base.caseComparisons=[];}
  if(kind==="value"){base.currency="CNY";base.equivalence="unknown";base.baseline=[{label:"",amount:null,source:""}];base.candidate=[{label:"",amount:null,source:""}];}
  if(kind==="commercial"){base.mode="technical";base.currency="CNY";base.validUntil=new Date(Date.now()+30*86400000).toISOString().slice(0,10);}
  if(kind==="test_plan")base.criteria=[{key:"metric-1",label:"",unit:"",operator:"gte",target:""}];
  if(kind==="test_run")base.measurements=[{key:"",value:null,unit:"",note:""}];
  if(kind==="opportunity"){base.priority="normal";base.stage="reported";}
  return base;
}
const resultLabels:Record<string,string>={formulaVersion:"计算口径",currency:"币种",baseline:"基线总成本",candidate:"候选总成本",difference:"条件差额",baselineUnit:"基线单位成本",candidateUnit:"候选单位成本",savingPercent:"条件降幅（%）",claim:"结论限制",netRevenue:"净收入",cost:"销售成本",grossProfit:"毛利",contribution:"项目贡献",grossMargin:"毛利率（%）",expense:"专项费用",outcome:"判据结果",comparable:"方法/工况/样品是否一致"};
function resultText(key:string,value:any){if(value===null)return "未知/不适用";if(key==="formulaVersion")return value==="application-cost-v1"?"同期间费用合计、单位产出成本与条件差额（口径1）":"不含税净收入、毛利与专项费用后贡献（口径1）";if(key==="outcome")return ({pass:"通过约定判据",fail:"未通过约定判据",unknown:"无法判断"} as any)[value]||String(value);if(typeof value==="boolean")return value?"是":"否";return String(value);}
export function ProjectPanel({planSeed,onSeeded,onSaved,api,proposal,user,view,focusRecordId,onLocate,onOrigin,onHandoff,onChanged,onDirty,onPrepare}:{
  planSeed?:WorkspaceResult["validationPlan"][number];onSeeded:()=>void;onSaved:()=>Promise<void>;
  api:Api;proposal:any;user:any;view:ProjectView;focusRecordId?:string;
  onLocate:(view:ProjectView,id:string)=>void;onOrigin:(origin:HandoffOrigin)=>void;onHandoff:(prompt:HandoffPrompt)=>void;onChanged:()=>Promise<void>;onDirty:(v:boolean)=>void;onPrepare:(text:string)=>void;
}){
  const [state,setState]=useState<any>(null),[users,setUsers]=useState<any[]>([]),[products,setProducts]=useState<any[]>([]),[docs,setDocs]=useState<any[]>([]);
  const [draftId,setDraftId]=useState<number>();
  const [edit,setEdit]=useState<any>(null),[data,setData]=useState<any>(()=>{
    if(!planSeed)return null;
    const {task,acceptance,owner,...draft}=planSeed;
    const base=blank("test_plan");
    return {...base,...draft,label:task.slice(0,200),objective:task+" · 验收："+acceptance+" · 建议负责："+owner,
      repeats:draft.repeats??"",criteria:draft.criteria?.length?draft.criteria:base.criteria};
  }),[deps,setDeps]=useState<string[]>([]),[error,setError]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false),[history,setHistory]=useState<any>(null),[located,setLocated]=useState<any>(null);
  const [query,setQuery]=useState(""),[search,setSearch]=useState<any>(null),[sources,setSources]=useState<string[]>([]);
  const [fieldErrors,setFieldErrors]=useState<Record<string,string>>({});
  const pending=useRef<any>(null),alive=useRef(true),endpoint=`/proposals/${proposal.id}/project`;
  const load=async()=>{const [s,u,p,d]=await Promise.all([api(endpoint),api("/users"),api("/products"),api(`/documents?proposalId=${proposal.id}`)]);if(alive.current){setState(s);setUsers(u);setProducts(p);setDocs(d);}};
  useEffect(()=>{alive.current=true;void load().catch(e=>setError(e.message));return()=>{alive.current=false;};},[proposal.id,proposal.edition]);
  useEffect(()=>{if(planSeed)onSeeded();},[]);
  useEffect(()=>{onDirty(!!data);},[!!data]);
  const run=async(fn:()=>Promise<void>)=>{setBusy(true);setError("");setNotice("");try{await fn();}catch(e:any){if(alive.current)setError(e.message);}finally{if(alive.current)setBusy(false);}};
  const change=(key:string,value:any)=>{
    setData((d:any)=>({...d,[key]:value,...(key==="productId"?{specId:undefined}:{})}));
    setFieldErrors(errors=>Object.fromEntries(Object.entries(errors).filter(([path])=>path!==key&&!path.startsWith(key+"."))));
    pending.current=null;
  };
  const begin=(kind:ProjectKind,record?:any)=>{setDraftId(undefined);setEdit(record||null);setData(record?{...blank(kind),...structuredClone(record.data)}:blank(kind));setDeps(record?record.dependencies.map((d:any)=>d.id):[]);pending.current=null;setFieldErrors({});setError("");};
  const closeEditor=()=>{
    if(busy||!confirm("放弃此对象的未保存修改？"))return;
    setData(null);
    setEdit(null);
    setError("");
    onDirty(false);
  };
  const fieldError=(key:string)=>fieldErrors[key]&&<small className="project-field-error">{fieldErrors[key]}</small>;
  const records=state?.records||[];
  const taskOrigins:Record<string,HandoffOrigin>=state?.taskOrigins||{};
  const hasFocusedRecord=records.some((record:any)=>record.id===focusRecordId);
  useEffect(()=>{
    if(!hasFocusedRecord)return;
    const record=document.getElementById(`project-record-${focusRecordId}`);
    record?.scrollIntoView({block:"start"});
    record?.focus({preventScroll:true});
  },[focusRecordId,hasFocusedRecord]);
  const select=(key:string,type:string)=>{
    const list=type==="user"?users.filter(u=>u.active).map(u=>[u.id,u.name]):type==="product"?products.filter(p=>p.active).map(p=>[p.id,p.name]):records.filter((r:any)=>r.kind===type&&!r.unavailable&&(type!=="test_plan"||r.status==="confirmed")).map((r:any)=>[r.id,r.data.label]);
    return <select value={data[key]||""} onChange={e=>{const value=e.target.value||null;change(key,value);if(type==="test_plan"){const plan=records.find((r:any)=>r.id===value);if(plan){setData((d:any)=>({...d,planId:value,sampleBatch:plan.data.sampleBatch,method:plan.data.method,conditions:plan.data.conditions,measurements:plan.data.criteria.map((c:any)=>({key:c.key,value:null,unit:c.unit,note:""}))}));}}}}><option value="">请选择</option>{list.map(([id,label]:string[])=><option key={id} value={id}>{label}</option>)}</select>;
  };
  const arrayEditor = (key: string, columns: Field[], row: () => any) => {
    const titles: Record<string, string> = {
      criteria: "验收判据", measurements: "原始读数（缺测留空）", baseline: "基线费用项目", candidate: "候选费用项目",
      caseComparisons: "案例适用条件比较（不代表本项目已验证）",
    };
    return <div className={key === "caseComparisons" ? "project-array" : "project-array project-array-compact"}>
      <h3>{titles[key]}</h3>
      {fieldError(key)}
      {data[key].map((item: any, index: number) => <div className="project-array-row" key={index}>
        {columns.map(([field, label, type]) => {
          const path = `${key}.${index}.${field}`;
          const update = (value: string | null) => change(key, data[key].map((entry: any, i: number) =>
            i === index ? { ...entry, [field]: value } : entry));
          const options = type === "caseSource" ? docs
            .filter(doc => doc.kind === "case" && doc.status === "published")
            .map(doc => [doc.version_id, doc.title])
            : type === "outcome" ? [["success", "成功"], ["failure", "失败"], ["unknown", "未知"]]
            : type === "operator" ? [["gte", "≥"], ["lte", "≤"], ["eq", "＝"]] : undefined;
          return <label key={field}>
            {label}
            {options ? <select value={item[field] || ""} aria-invalid={!!fieldErrors[path]} onChange={event => update(event.target.value)}>
              {type === "caseSource" && <option value="">选择可读案例版本</option>}
              {options.map(([value, caption]) => <option key={value} value={value}>{caption}</option>)}
            </select> : <input value={item[field] ?? ""} aria-invalid={!!fieldErrors[path]}
              inputMode={type === "decimal" ? "decimal" : undefined}
              onChange={event => update(type === "decimal" && !event.target.value ? null : event.target.value)} />}
            {fieldError(path)}
          </label>;
        })}
        <button type="button" onClick={() => change(key, data[key].filter((_: any, i: number) => i !== index))}>移除</button>
      </div>)}
      <button type="button" onClick={() => change(key, [...data[key], row()])}>添加一行</button>
    </div>;
  };
  if(!state)return <p>正在读取专业工作…</p>;
  return <div className="project-panel">
    {!data&&error&&<div role="alert" className="error">{error} <button onClick={()=>void run(load)}>读取最新数据（保留本地输入）</button></div>}{notice&&<div role="status" className="notice">{notice}</div>}
    <section><div className="section-heading"><h2>{({application:"应用档案与路线",experiments:"样品、试验与结论",value:"客户价值与内部商务",delivery:"商机、待办与实际交付"} as any)[view]}</h2><button disabled={busy} onClick={()=>void run(load)}>刷新</button></div>
      <p>{view==="experiments"?"先确认计划，再登记原始值。技术人员独立确认结论；不通过和无法判断会阻断对应路线。":view==="value"?"客户价值与内部利润分别保存。计算由服务端执行；未知不补0，内部底稿仅负责人和本项目财务可读。":"所有对象保存独立修订、来源和依赖；修改后，受影响内容需要重新核对。"}</p>
      <div className="project-actions">{tabs[view].filter(kind=>kind!=="commercial"||state.canFinance).map(kind=><button disabled={!state.editable||busy} key={kind} onClick={()=>begin(kind)}>＋ {projectLabels[kind]}</button>)}</div>
    </section>
    <ImpactReview records={records} events={state.events} onLocate={onLocate} editable={state.editable} busy={busy}
      onPrepare={()=>onPrepare("请读取当前专业对象与试验结论，定位失效或被反证阻断的路线，说明应调整哪些结论、价值假设和方案正文，准备带引用的修订候选。")}
      onAcknowledge={id=>void run(async()=>{
        await api(`${endpoint}/events/${id}/resolve`,"POST",{note:"负责人已阅知影响；对象状态由后续复核更新"});
        await Promise.all([load(),onChanged()]);
      })}/>
    {view==="experiments"&&state.planDrafts.map((draft:any)=>
      <section key={draft.id}><h3>待补齐 · {draft.data.label||"未命名验证计划"}</h3>
        <p>草稿尚未进入技术确认，不计入试验进度。</p>
        <button onClick={()=>{begin("test_plan");setData(draft.data);setDraftId(draft.id);
          setDeps(draft.dependencies.filter((id:string)=>records.some((r:any)=>r.id===id)));}}>继续填写 →</button>
      </section>)}
    {view==="application"&&records.some((r:any)=>r.kind==="recommendation")&&<section><h2>路线比较与排除矩阵</h2><div className="table-wrap"><table><thead><tr><th>路线 / 产品</th><th>工程取舍</th><th>依据</th><th>排除条件</th><th>反证</th><th>当前边界</th></tr></thead><tbody>{records.filter((r:any)=>r.kind==="recommendation"&&!r.unavailable).map((r:any)=><tr key={r.id}><td>{r.data.label}<small>{products.find(p=>p.id===r.data.productId)?.name||"尚未关联产品版本"}</small></td><td>{({candidate:"候选",selected:"选定",excluded:"排除"} as any)[r.data.decision]}</td><td>{r.status==="confirmed"?"已专业确认":"待专业确认"}<EvidenceLinks citations={r.data.citations} documents={docs} onOpen={setLocated}/></td><td>{r.data.exclusions}</td><td>{r.data.counterEvidence}</td><td>{r.blocked?"试验结论阻断":r.stale?"依据变化待复核":r.data.validationRequired?"须验证并核对结论":"依据支持范围内采用"}</td></tr>)}</tbody></table></div></section>}
    {state.conflicts?.length>0&&<section><h2>已确认事实冲突</h2>{state.conflicts.map((c:any)=><p className="error" key={c.left+c.right}>{c.attributeKey}：{records.find((r:any)=>r.id===c.left)?.data.label} / {records.find((r:any)=>r.id===c.right)?.data.label}。{c.reason}</p>)}</section>}
    {data && <ProjectEditorDrawer title={(edit ? "修改" : "新建") + projectLabels[data.kind as ProjectKind]} busy={busy} onClose={closeEditor}>
      {error && <div role="alert" className="error">{error} <button onClick={() => void run(load)}>读取最新数据（保留本地输入）</button></div>}
      {Object.keys(fieldErrors).length > 0 && <p role="alert" className="error">{fieldErrors.form ?? "请检查标记的字段。"}</p>}
      <form onSubmit={event => {
        event.preventDefault();
        const parsed = projectDataSchema.safeParse(data);
        if (!parsed.success) {
          setFieldErrors(Object.fromEntries(parsed.error.issues.map(issue => [issue.path.join(".") || "form", issue.message])));
          return;
        }
        setFieldErrors({});
        void run(async () => {
          pending.current ||= {
            requestId: crypto.randomUUID(), expectedEdition: state.edition, expectedProjectRevision: state.revision,
            draftId, id: edit?.id || crypto.randomUUID(), expectedRevision: edit?.revision || 0,
            dependencies: deps.map(id => ({ id, revision: records.find((record: any) => record.id === id).revision })),
            data: parsed.data,
          };
          await api(endpoint + "/records", "POST", pending.current);
          if (!alive.current) return;
          setData(null);
          setEdit(null);
          onDirty(false);
          pending.current = null;
          await Promise.all([load(), onChanged()]);
          setNotice("专业对象已保存为候选，确认与审核另行办理。");
        });
      }}>
      <label>名称<input required maxLength={200} value={data.label} onChange={e=>change("label",e.target.value)}/>{fieldError("label")}</label>
      <div className="project-fields">{fields[data.kind as ProjectKind].map(([key,label,type])=><label key={key}>{label}{type==="area"?<textarea rows={3} value={data[key]||""} onChange={e=>change(key,e.target.value)}/>:type==="bool"?<input className="project-checkbox" type="checkbox" checked={!!data[key]} onChange={e=>change(key,e.target.checked)}/>:type==="nullableBool"?<select value={data[key]===null?"unknown":String(data[key])} onChange={e=>change(key,e.target.value==="unknown"?null:e.target.value==="true")}><option value="unknown">尚未核实（阻断正式送审）</option><option value="false">否，已核实不涉及</option><option value="true">是，需独立专业审核</option></select>:type&&choices[type]?<select value={data[key]||""} onChange={e=>change(key,e.target.value)}>{choices[type].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select>:type&&["user","product","recommendation","test_plan","test_run"].includes(type)?select(key,type):<input type={type?.includes("Date")||type==="date"?"date":type==="integer"?"number":"text"} inputMode={type==="decimal"?"decimal":undefined} value={data[key]??""} onChange={e=>change(key,type==="integer"?Number(e.target.value):e.target.value===""&&["decimal","nullableDate"].includes(type||"")?null:e.target.value)}/>} {fieldError(key)}</label>)}</div>
      {data.kind==="test_plan"&&arrayEditor("criteria",[["key","指标键"],["label","指标"],["unit","单位"],["operator","判据","operator"],["target","阈值","decimal"]],()=>({key:`metric-${data.criteria.length+1}`,label:"",unit:"",operator:"gte",target:""}))}
      {data.kind==="test_run"&&arrayEditor("measurements",[["key","计划中的指标键"],["value","原始值","decimal"],["unit","实际读数单位"],["note","异常/缺测说明"]],()=>({key:"",value:null,unit:"",note:""}))}
      {data.kind==="value"&&["baseline","candidate"].map(k=><React.Fragment key={k}>{arrayEditor(k,[["label","费用项目"],["amount","期间金额","decimal"],["source","数据来源与口径"]],()=>({label:"",amount:null,source:""}))}</React.Fragment>)}
      {data.kind==="recommendation"&&arrayEditor("caseComparisons",[["sourceVersionId","案例版本","caseSource"],["outcome","案例结果","outcome"],["sourceConditions","案例方法/条件"],["targetConditions","本项目方法/条件"],["differences","迁移差异与尚需验证"]],()=>({sourceVersionId:"",outcome:"unknown",sourceConditions:"",targetConditions:"",differences:""}))}
      <details><summary>关联依据与受影响对象（{deps.length}）</summary>{records.filter((r:any)=>r.id!==edit?.id&&r.kind!=="commercial"&&!r.unavailable).map((r:any)=><label className="workspace-check" key={r.id}><input type="checkbox" checked={deps.includes(r.id)} onChange={e=>{setDeps(e.target.checked?[...deps,r.id]:deps.filter(id=>id!==r.id));pending.current=null;}}/>{projectLabels[r.kind as ProjectKind]}：{r.data.label} · 修订{r.revision}</label>)}</details>
      <details><summary>绑定原文引用（{data.citations.length}）</summary><CitationPicker api={api} proposalId={proposal.id} value={data.citations} onChange={v=>change("citations",v)} disabled={busy}/></details>
      <div className="project-actions">
        <button className="primary" disabled={busy}>保存候选</button>
        {data.kind==="test_plan"&&!edit&&<button type="button" disabled={busy} onClick={()=>void run(async()=>{
          await api(endpoint+"/plan-drafts","POST",{expectedEdition:state.edition,draftId,data,dependencies:deps});
          setData(null);setDraftId(undefined);pending.current=null;onDirty(false);await load();
          setNotice("已暂存验证计划，补齐方法和判据后再提交候选。");
        })}>暂存草稿</button>}
        <button type="button" disabled={busy} onClick={closeEditor}>放弃本地修改</button>
      </div>
      </form>
    </ProjectEditorDrawer>}
    {records.filter((r:any)=>tabs[view].includes(r.kind)).map((r:any)=><section className="project-record" key={r.id} id={`project-record-${r.id}`} tabIndex={-1}><div className="section-heading"><h2>{r.data.label}</h2><span className="badge">{projectLabels[r.kind as ProjectKind]} · 修订{r.revision} · {r.kind==="task"&&!r.unavailable?(r.data.done?"已完成":"待办理"):r.status==="confirmed"?"已确认":r.status==="rejected"?"已否决":"候选"}</span></div>
      {(r.stale||r.blocked||r.unavailable)&&<p className="error">{r.unavailable?r.unavailableReason:r.data.decision==="excluded"?"已排除 · 保留失败及限制记录":r.blocked?"确认的试验结论不支持该路线，暂停推荐。":"上游依据已变化，需要复核并保存新的依赖版本。"}</p>}
      {!r.unavailable&&<><dl className="project-details">{fields[r.kind as ProjectKind].map(([key,label,type])=><React.Fragment key={key}><dt>{label}</dt><dd>{type==="bool"||type==="nullableBool"?r.data[key]===null?"尚未核实":r.data[key]?"是":"否":type&&choices[type]?choices[type].find(([v])=>v===r.data[key])?.[1]:type&&["recommendation","test_plan","test_run"].includes(type)?records.find((p:any)=>p.id===r.data[key])?.data.label||"未关联":type==="user"?users.find(u=>u.id===r.data[key])?.name||"未分派":type==="product"?products.find(p=>p.id===r.data[key])?.name||"仅路线":String(r.data[key]??"未知")}</dd></React.Fragment>)}</dl>
        {r.data.specId&&<p>候选参数版本 · {r.data.specId}</p>}
        {r.kind==="fact"&&r.status==="confirmed"&&r.data.origin==="customer"&&r.data.citations.length>0&&state.editable&&
          <button disabled={busy||r.stale||proposal.body.confirmedRequirements?.some((v:any)=>v.text===r.data.statement)}
            onClick={()=>void run(async()=>{
              await api("/proposals/"+proposal.id,"PUT",{expectedRevision:proposal.revision,body:proposal.body,reuseFact:r.id});
              await onSaved();setNotice("已写入客户需求并保留原文出处。");
            })}>复用至客户需求 →</button>}
        {state.deliveries.flatMap((d:any)=>d.feedback.filter((f:any)=>f.recordId===r.id).map((f:any,i:number)=>
          <p key={d.id+i}>客户反馈 · {d.recipient} · {f.note}</p>))}
        {r.data.caseComparisons?.length>0&&<div><h3>案例迁移比较</h3>{r.data.caseComparisons.map((c:any,i:number)=><p key={i}>{c.outcome==="success"?"成功案例":c.outcome==="failure"?"失败案例":"结果未知"}：{c.sourceConditions} → {c.targetConditions}；差异与验证：{c.differences}</p>)}</div>}
        {r.progress&&<div className="trial-progress">
          <strong>{r.progress.passed?"计划达标":r.progress.failed?"存在失败":"待验证"} · 可比较 {r.progress.comparable}/{r.progress.required} 次</strong>
          <p>记录 {r.progress.recorded} 次 · 缺测 {r.progress.missing} 次 · 失败 {r.progress.failed} 次 · 结论须独立确认</p>
          {records.filter((run:any)=>run.data.planId===r.id).map((run:any)=>
            <button key={run.id} onClick={()=>onLocate("experiments",run.id)}>{run.data.label} →</button>)}
        </div>}
        {r.data.criteria&&<div className="table-wrap"><table><thead><tr><th>指标</th><th>单位</th><th>判据</th></tr></thead><tbody>{r.data.criteria.map((c:any)=><tr key={c.key}><td>{c.key} · {c.label}</td><td>{c.unit}</td><td>{({gte:"≥",lte:"≤",eq:"="} as any)[c.operator]} {c.target}</td></tr>)}</tbody></table></div>}
        {r.calculation&&<div className="project-calculation"><h3>{r.kind==="test_run"?"单次结果 · 不代表计划通过":"计算结果与判据比较"}</h3><dl>{Object.entries(r.calculation).filter(([k])=>resultLabels[k]).map(([k,v])=><React.Fragment key={k}><dt>{resultLabels[k]}</dt><dd>{resultText(k,v)}</dd></React.Fragment>)}</dl>{r.calculation.results?.map((v:any)=><p key={v.key}>{v.label}：{v.actual??"缺测"} {v.unit} · {resultText("outcome",v.status)} · {v.reason}</p>)}{r.calculation.sensitivity?.map((s:any)=><p key={s.candidateCostChange}>候选成本变化 {s.candidateCostChange} → 条件差额 {s.difference}</p>)}</div>}
        <EvidenceLinks citations={r.data.citations} documents={docs} onOpen={setLocated}/>
        <div className="project-actions"><button disabled={!state.editable||busy||r.kind==="test_run"} onClick={()=>begin(r.kind,r)}>{r.kind==="question"&&!r.data.resolved?"填写答复及来源":r.kind==="test_run"?"原始记录只读":"核对并修改"}</button><button disabled={busy} onClick={()=>void run(async()=>setHistory({record:r,versions:await api(`${endpoint}/records/${r.id}/history`)}))}>修订历史</button></div>
        {r.kind==="question"&&<QuestionHandoff id={r.id} origins={taskOrigins}
          editable={state.editable&&!r.data.resolved&&r.status!=="rejected"} onLocate={id=>onLocate("delivery",id)}
          onHandoff={()=>onHandoff({path:`${endpoint}/questions/${r.id}/handoff`,item:r.data.question,context:r.data.reason})}/>}
        {r.kind==="task"&&taskOrigins[r.id]&&<button type="button" onClick={()=>onOrigin(taskOrigins[r.id])}>查看待办来源 →</button>}
        {r.kind==="task"&&state.taskReceipts?.[r.id]&&<div><h3>完成依据原文</h3>
          {state.taskReceipts[r.id].unavailableReason
            ? <p className="notice">{state.taskReceipts[r.id].unavailableReason}</p>
            : <EvidenceLinks citations={state.taskReceipts[r.id].citations} documents={docs} onOpen={setLocated}/>}
        </div>}
        {r.kind==="task"&&!r.data.done&&(r.data.assigneeId===user.id||proposal.owner_id===user.id)&&
          <CompleteTask api={api} proposalId={proposal.id} busy={busy} onComplete={(note,citations)=>void run(async()=>{
            await api(`${endpoint}/records/${r.id}/complete`,"POST",{requestId:crypto.randomUUID(),expectedEdition:state.edition,expectedRevision:r.revision,note,citations});
            await Promise.all([load(),onChanged()]);setNotice("已保存完成依据。关联问题或验证结论可由负责人另行确认。");
          })}/>}
        {r.kind!=="commercial"&&r.kind!=="task"&&editableStatus(proposal.status)&&((user.roles.includes("chemist")&&["recommendation","test_plan","conclusion","value"].includes(r.kind)&&user.id!==proposal.owner_id&&user.id!==r.created_by)||state.editable&&!["recommendation","test_plan","conclusion","value"].includes(r.kind))&&<form className="project-confirm" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void run(async()=>{await api(`${endpoint}/records/${r.id}/confirm`,"POST",{requestId:crypto.randomUUID(),expectedEdition:state.edition,expectedProjectRevision:state.revision,expectedRevision:r.revision,decision:f.get("decision"),note:f.get("note")});await Promise.all([load(),onChanged()]);setNotice("判断已保存；关联对象需要按新修订复核。");});}}><label>独立确认/否决说明<input name="note" required minLength={4} maxLength={2000}/></label><select name="decision"><option value="confirmed">确认（保留对象性质与结论范围）</option><option value="rejected">否决并保留历史</option></select><button disabled={busy}>保存判断</button></form>}
      </>}
    </section>)}
    {view==="application"&&<section><h2>全文片段检索</h2><p>搜索范围覆盖所选资料的已解析全文，结果带整份原文偏移；此处只供人工核对。</p><input aria-label="专业资料检索词" value={query} onChange={e=>setQuery(e.target.value)} placeholder="指标、方法、反证或应用条件"/>{docs.filter(d=>d.status==="published").map(d=><label className="workspace-check" key={d.version_id}><input type="checkbox" checked={sources.includes(d.version_id)} onChange={e=>setSources(e.target.checked?[...sources,d.version_id]:sources.filter(id=>id!==d.version_id))}/>{d.title} · V{d.version}</label>)}<button disabled={busy||!sources.length} onClick={()=>void run(async()=>setSearch(await api(endpoint+"/evidence-search","POST",{query,versionIds:sources})))}>检索全文片段</button>{search?.matches.map((m:any,i:number)=><blockquote key={i}><b>{m.title} · 字符{m.start}</b><p>{m.text}</p><button onClick={()=>setLocated({versionId:m.versionId,start:m.start,quote:m.text})}>定位片段 ↗</button></blockquote>)}</section>}
    {view==="value"&&state.editable&&<section><h2>独立财务及条件审核分工</h2><form key={state.revision} onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void run(async()=>{await api(endpoint+"/reviewers","PUT",{requestId:crypto.randomUUID(),expectedEdition:state.edition,expectedProjectRevision:state.revision,financeId:f.get("finance"),qualityId:f.get("quality")||null,legalId:f.get("legal")||null});await Promise.all([load(),onChanged()]);setNotice("审核分工已保存，正式送审时固定。");});}}>{["finance","quality","legal"].map(role=><label key={role}>{roleLabels[role as Role]}{role==="finance"?"（必经）":"（承诺触发时必经）"}<select name={role} required={role==="finance"} defaultValue={state.control[role+"_id"]||""}><option value="">未分配</option>{users.filter(u=>u.active&&u.roles.includes(role)&&u.id!==proposal.owner_id).map(u=><option value={u.id} key={u.id}>{u.name}</option>)}</select></label>)}<button className="primary" disabled={busy}>保存独立审核分工</button></form></section>}
    {view==="delivery"&&<section><h2>批准与跟进</h2>
      {proposal.requests.filter((r:any)=>r.status==="approved").map((r:any)=>
        <p key={r.id}>V{r.edition}.{r.revision} · 已批准 · {state.downloads.includes(r.id)?"已下载":"尚未下载"} · {state.deliveries.some((d:any)=>d.approval_id===r.id)?"已登记交付":"待登记交付"}</p>)}
      {state.editable&&state.outstanding.map((task:any)=><form key={task.id} onSubmit={e=>{
        e.preventDefault();const fields=Object.fromEntries(new FormData(e.currentTarget));
        void run(async()=>{
          const next=await api(endpoint+"/carry/"+task.id,"POST",{...fields,label:task.label,expectedEdition:state.edition});
          await Promise.all([load(),onChanged()]);onLocate("delivery",next.id);
        });
      }}><h3>承接 V{task.edition} · {task.label}</h3>
        <label>交付要求<textarea name="description" required minLength={4} maxLength={4000} defaultValue={task.description}/></label>
        <label>承接人<select name="assigneeId" required defaultValue=""><option value="">选择项目成员</option>
          {users.filter(u=>u.active).map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
        <label>新期限<input type="date" name="dueOn" required/></label><button disabled={busy}>承接到当前版本</button></form>)}
      {state.deliveries.map((d:any)=><article key={d.id}><h3>V{d.edition}.{d.revision} · {d.recipient}</h3>
        {d.followUp&&<p className="error">依据已变化，请跟进该接收人并复核交付范围。</p>}
        {d.feedback.map((f:any,i:number)=><p key={i}>{d.targets.find((t:any)=>t.id===f.recordId)?.label} · {f.note}</p>)}
        {proposal.owner_id===user.id&&d.targets.length>0&&<form onSubmit={e=>{
          e.preventDefault();const form=e.currentTarget;const fields=Object.fromEntries(new FormData(form));
          void run(async()=>{await api(endpoint+"/feedback","POST",{...fields,deliveryId:d.id});form.reset();await load();});
        }}><label>反馈对应路线或试验<select name="recordId" required>{d.targets.map((t:any)=>
          <option key={t.id} value={t.id}>{t.label} · r{t.revision}</option>)}</select></label>
          <label>客户反馈<textarea name="note" required maxLength={2000}/></label><button disabled={busy}>登记客户反馈</button></form>}
      </article>)}
    </section>}
    {view==="delivery"&&<section><h2>登记实际交付</h2><p>批准文件下载后，在既有渠道人工发送，再登记接收对象、时间、版本和指纹。</p><form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void run(async()=>{await api(endpoint+"/deliveries","POST",{requestId:crypto.randomUUID(),approvalId:f.get("approvalId"),recipient:f.get("recipient"),channel:f.get("channel"),deliveredAt:new Date(String(f.get("deliveredAt"))).toISOString(),note:f.get("note")});await Promise.all([load(),onChanged()]);setNotice("交付记录已登记，未自动发送任何文件。");});}}><label>批准版本<select name="approvalId" required><option value="">请选择已生成文件的批准版本</option>{proposal.requests.filter((r:any)=>r.status==="approved").map((r:any)=><option key={r.id} value={r.id}>V{r.edition}.{r.revision}</option>)}</select></label><label>接收对象<input name="recipient" required maxLength={240}/></label><label>交付渠道<input name="channel" required maxLength={100}/></label><label>实际交付时间<input name="deliveredAt" type="datetime-local" required/></label><label>说明<textarea name="note" maxLength={2000}/></label><button disabled={busy||proposal.owner_id!==user.id}>登记交付记录</button></form>{state.deliveries.map((d:any)=><p key={d.id}>{d.recipient} · {d.channel} · {new Date(d.delivered_at).toLocaleString()}<small>文件指纹 {d.artifact_hash}</small></p>)}</section>}
    {history&&<section><h2>{history.record.data.label} · 历史修订</h2>{history.versions.map((v:any)=><details key={v.revision}><summary>修订{v.revision} · {new Date(v.created_at).toLocaleString()}</summary><p>{v.unavailable?"来源失效，历史正文隐藏":v.snapshot.data.statement||v.snapshot.data.rationale||v.snapshot.data.interpretation||v.snapshot.data.label}</p><p>{v.snapshot?.confirmationNote}</p></details>)}<button onClick={()=>setHistory(null)}>收起历史</button></section>}
    {located&&<SourceDialog api={api} citation={located} onClose={()=>setLocated(null)}/>}
  </div>;
}

function ProjectEditorDrawer({ title, busy, onClose, children }: {
  title: string;
  busy: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(<dialog ref={ref} className="project-drawer" aria-labelledby={headingId} onCancel={event => {
    event.preventDefault();
    onClose();
  }}>
    <section className="project-editor">
      <div className="modal-heading">
        <h2 id={headingId}>{title}</h2>
        <button type="button" disabled={busy} onClick={onClose}>关闭编辑</button>
      </div>
      <div className="modal-body">{children}</div>
    </section>
  </dialog>, document.body);
}

function QuestionHandoff({id,origins,editable,onLocate,onHandoff}:{
  id:string;origins:Record<string,HandoffOrigin>;editable:boolean;
  onLocate:(id:string)=>void;onHandoff:()=>void;
}){
  const linked=Object.entries(origins).find(([,origin])=>origin.kind==="project-question"&&origin.id===id);
  if(linked)return <button type="button" onClick={()=>onLocate(linked[0])}>查看协作待办 →</button>;
  return editable ? <button type="button" onClick={onHandoff}>转为协作待办 →</button> : null;
}

function CompleteTask({api,proposalId,busy,onComplete}:{
  api:Api;proposalId:string;busy:boolean;
  onComplete:(note:string,citations:Citation[])=>void;
}){
  const [citations,setCitations]=useState<Citation[]>([]);
  return <form className="task-completion" onSubmit={event=>{
    event.preventDefault();
    const note=String(new FormData(event.currentTarget).get("note"));
    onComplete(note,citations);
  }}>
    <label>完成依据<textarea name="note" required minLength={4} maxLength={2000} rows={2}/></label>
    <details><summary>绑定完成依据原文（{citations.length}）</summary>
      <CitationPicker api={api} proposalId={proposalId} value={citations} onChange={setCitations} disabled={busy}/>
    </details>
    <button disabled={busy}>完成此待办</button>
  </form>;
}

type ImpactRecord = {
  id: string; kind: ProjectKind; revision: number; status: string;
  data: { label: string; decision?: string };
  dependencies: { id: string; revision: number }[];
  stale?: boolean; blocked?: boolean; unavailable?: boolean; unavailableReason?: string;
};
type ImpactEvent = { id: number; type: string; resolved: number; payload: { affected?: string[]; reason?: string } };

function ImpactReview({ records, events, onLocate, editable, busy, onPrepare, onAcknowledge }: {
  records: ImpactRecord[]; events: ImpactEvent[]; onLocate: (view: ProjectView, id: string) => void;
  editable: boolean; busy: boolean; onPrepare: () => void; onAcknowledge: (id: number) => void;
}) {
  const byId = new Map(records.map(record => [record.id, record]));
  const flagged = records.filter(record => record.data.decision!=="excluded" && (record.unavailable || record.stale || record.blocked));
  const unread = events.filter(event => !event.resolved && (event.payload.affected?.length || event.type === "solution_review"));
  function locate(record: ImpactRecord) {
    const views = Object.keys(tabs) as ProjectView[];
    const target = views.find(view => tabs[view].includes(record.kind));
    if (target) onLocate(target, record.id);
  }
  return <section className="project-impact-review" aria-label="变化影响与复核待办">
    <h2>变化影响与复核待办</h2>
    {flagged.length > 0 ? <details open>
      <summary>需核对的对象（{flagged.length}）</summary>
      <ul className="impact-review-list">{flagged.map(record => <li key={record.id}>
        <div><strong>{projectLabels[record.kind]} · {record.data.label} · r{record.revision}</strong>
          <p>{record.unavailable ? record.unavailableReason : record.blocked ? "试验结论阻断该路线" : "依赖已变化，须复核"}</p>
          {record.stale && record.dependencies.map(dependency => {
            const current = byId.get(dependency.id);
            if (current && current.revision === dependency.revision && !current.stale && current.status !== "rejected") return null;
            return <div key={dependency.id} className="impact-dependency">
              <span>{current?.data.label || "关联依据"} · 引用 r{dependency.revision}
                {current ? ` → 当前 r${current.revision}` : " · 当前不可用"}
                {current?.status === "rejected" ? " · 已否决" : current?.stale ? " · 上游待复核" : ""}</span>
              {current && <button type="button" onClick={() => locate(current)}>定位依据 →</button>}
            </div>;
          })}
        </div>
        <button type="button" onClick={() => locate(record)}>定位对象 →</button>
      </li>)}</ul>
    </details> : <p>当前无受阻或失效的专业对象。</p>}
    {records.filter(r=>r.data.decision==="excluded").map(r=>
      <button key={r.id} onClick={()=>locate(r)}>查看已排除{r.data.label} →</button>)}
    {unread.length > 0 && <details>
      <summary>最近未阅知的变更（{unread.length}）</summary>
      {unread.map(event => <div className="project-impact" key={event.id}>
        <p>{event.payload.reason || "专业依据变化"}</p>
        <div className="project-actions">{(event.payload.affected || []).map(id => {
          const record = byId.get(id);
          return record && <button type="button" key={id} onClick={() => locate(record)}>{record.data.label} →</button>;
        })}</div>
        <button type="button" disabled={!editable} onClick={onPrepare}>交给AI准备修订</button>
        <button type="button" disabled={!editable || busy} onClick={() => onAcknowledge(event.id)}>标记已阅知</button>
      </div>)}
      <p className="hint">阅知会登记处理记录。受影响的对象仍需复核。</p>
    </details>}
  </section>;
}

function editableStatus(status:string){return ["DRAFT","CHANGES_REQUESTED","REJECTED"].includes(status);}
