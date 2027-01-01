import {diffLines} from "../shared/presentation";
import React, { useEffect, useRef, useState } from "react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Knowledge, type Api } from "./Knowledge";
import { EvidenceLinks, ReviewHints, SourceDialog } from "./Presentation";
import { statusLabels, jobLabels, roleLabels, type Role } from "../shared/workflow";
import { kindLabels, type Citation } from "../shared/evidence";
import { pcbaScene, type PcbaFollowup, type PcbaTarget, type pcbaComparisons, type WorkspaceResult } from "../shared/workspace";
import type { valueCalculation } from "../shared/project";
import { matchLabels } from "../shared/matching";
import type { ReviewHint } from "../shared/review-hints";
import { ProjectPanel, type ProjectView } from "./ProjectPanel";
import { TaskHandoffForm, type HandoffPrompt } from "./TaskHandoff";
import type { HandoffOrigin } from "../shared/task-handoff";
import type { WorkspaceTarget, WorkspaceView } from "./app/routes";
import { WorkspaceRunTrace } from "./features/WorkspaceRunTrace";
import { PcbaProposalPreview } from "./features/PcbaProposalPreview";
import type { PcbaReviewDocument } from "../shared/pcba-proposal";
import { ProjectNextAction, pcbaStages, projectNextAction, submissionPrecheckItems, type PcbaStage, type SubmissionCheck } from "./features/ProjectNextAction";
import { WorkspaceAutomation } from "./features/WorkspaceAutomation";
import { WorkspaceEvidenceDiscovery } from "./features/WorkspaceEvidenceDiscovery";
import { WorkspacePatchPreview } from "./features/WorkspacePatchPreview";
import "./features/workspace-assist.css";

type WorkspaceProps = {
  api:Api; proposal:any; user:any; precheck: SubmissionCheck | null;
  target: WorkspaceTarget;
  onNavigate: (target: WorkspaceTarget) => void;
  onEdit:(anchor?:string, jobId?:string)=>void; onReview:(requestId:string,stepId:string)=>void;
  onCheck:()=>Promise<void>; onSaved:()=>Promise<void>; onDirty:(prompt:boolean,project:boolean)=>void;
};

export function Workspace(props: WorkspaceProps) {
  const [client] = useState(() => new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  }));
  return <QueryClientProvider client={client}><WorkspaceContent {...props} /></QueryClientProvider>;
}

function WorkspaceContent({ api, proposal, user, precheck, target, onNavigate, onEdit, onReview, onCheck, onSaved, onDirty }: WorkspaceProps) {
  const { view, recordId, runId, anchor } = target;
  const showDocs = view === "evidence";
  const [selected,setSelected]=useState<string[]>([]),[instruction,setInstruction]=useState("");
  const [pcbaTask, setPcbaTask] = useState(false);
  const [pcbaNext, setPcbaNext] = useState<(PcbaTarget & { task: "pcba-validation" | "pcba-review" | "pcba-proposal" }) | null>(null);
  const [previewRunId, setPreviewRunId] = useState<string>();
  const [consent,setConsent]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
  const [located,setLocated]=useState<any>(null);
  const [facts,setFacts]=useState<number[]>([]),[chapters,setChapters]=useState<number[]>([]);
  const [selection,setSelection]=useState<string[]>([]);
  const [planSeed,setPlanSeed]=useState<WorkspaceResult["validationPlan"][number]>();
  const [projectDirty,setProjectDirty]=useState(false);
  const [handoff,setHandoff]=useState<HandoffPrompt|null>(null);
  const previousView=useRef(view);
  const returnView=useRef<Exclude<WorkspaceView,"evidence">>("ai");
  const mounted=useRef(true),pending=useRef<any>(null),initialized=useRef(false);
  const endpoint=`/proposals/${proposal.id}/workspace`;
  const runs = useQuery({
    queryKey: ["workspace", proposal.id],
    queryFn: ({ signal }) => api(endpoint, "GET", undefined, signal),
    refetchInterval: query => query.state.data?.runs.some((run: any) => ["queued", "running"].includes(run.status)) ? 1800 : false,
  });
  const settings = useQuery({
    queryKey: ["workspace-config"],
    queryFn: ({ signal }) => api("/workspace/config", "GET", undefined, signal),
  });
  const documents = useQuery({
    queryKey: ["workspace-documents", proposal.id],
    queryFn: ({ signal }) => api(`/documents?proposalId=${proposal.id}`, "GET", undefined, signal),
  });
  const project=useQuery({
    queryKey:["route-summary",proposal.id,proposal.edition],
    queryFn:({signal})=>api("/proposals/"+proposal.id+"/project","GET",undefined,signal),
  });
  const visible: any[] = project.data?.records.filter((r:any)=>!r.unavailable && r.status!=="rejected") ?? [];
  const routes=visible.filter((r:any)=>r.kind==="recommendation");
  const values=visible.filter((r:any)=>r.kind==="value" && !r.stale);
  const { data: state } = runs;
  const { data: config } = settings;
  const docs: any[] = documents.data ?? [];
  const eligible = docs.filter(d => d.status === "published" && d.allow_model && (!d.expires_on ||
    String(d.expires_on).slice(0, 10) >= new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date())));
  const sentDocs = eligible.filter(d => selected.includes(d.version_id));
  const queryError = runs.error ?? project.error ?? settings.error ?? documents.error;
  const reload = () => runs.refetch({ throwOnError: true });
  const reloadDocuments = () => documents.refetch({ throwOnError: true });
  useEffect(() => {
    if (initialized.current || !documents.data) return;
    initialized.current = true;
    setSelected(eligible.filter(v => v.proposal_id === proposal.id && v.kind === "customer").map(v => v.version_id).slice(0, 8));
  }, [documents.data]);
  useEffect(() => {
    if (!documents.data || sentDocs.length === selected.length) return;
    setSelected(ids => ids.filter(id => eligible.some(d => d.version_id === id)));
    setConsent(false);
    pending.current = null;
  }, [documents.data, selected]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{onDirty(!!instruction.trim(),projectDirty);},[instruction,projectDirty]);
  const active=state?.runs.some((r:any)=>["queued","running"].includes(r.status));
  useEffect(()=>{setFacts([]);setChapters([]);},[runId]);
  const run=async(fn:()=>Promise<void>)=>{setBusy(true);setError("");setNotice("");try{await fn();}catch(e:any){if(mounted.current)setError(e.message);}finally{if(mounted.current)setBusy(false);}};
  const changePrompt=(text:string)=>{setInstruction(text);setConsent(false);pending.current=null;};
  const changeSource = (id: string, checked: boolean) => {
    setSelected(ids => checked ? ids.includes(id) || ids.length >= 8 ? ids : [...ids, id] : ids.filter(value => value !== id));
    setConsent(false);pending.current=null;
  };
  const current=runId ? state?.runs.find((r:any)=>r.id===runId) : state?.runs[0];
  const result:WorkspaceResult|undefined=current?.result;
  const canPreviewPatch = !!result?.chapters.length && current.status === "completed" &&
    current.edition === proposal.edition && state?.editable;
  const pcba = result?.pcbaDiagnosis;
  const followup: PcbaFollowup | undefined = current?.pcbaFollowup;
  const pcbaValue: {reason: string | null; calculation: ReturnType<typeof valueCalculation> | null} | undefined = current?.pcbaValue;
  const pcbaDraft: { document: PcbaReviewDocument; citations: Citation[] } | undefined = current?.pcbaDraft;
  const pcbaMatches: ReturnType<typeof pcbaComparisons> = current?.pcbaComparisons ?? [];
  useEffect(()=>{setSelection([]);setFacts([]);setChapters([]);},[current?.id]);
  const selectable=current?.status==="completed"&&!current.stale&&state.editable;
  const choose=(key:string)=>selectable&&<label className="workspace-check"><input type="checkbox"
    checked={selection.includes(key)} onChange={e=>setSelection(e.target.checked?[...selection,key]:selection.filter(k=>k!==key))}/>保存为待核对记录</label>;
  const suggested=visible.some((r:any)=>r.kind==="test_run")?"解释试验结果、反证和适用范围，只准备需要更新的章节。":
    routes.length>=2?"逐条比较路线的支持依据、反证和待验证条件。":"整理已知条件，按优先级提出会改变判断的问题。";
  const returned=proposal.requests.find((r:any)=>r.edition===proposal.edition && ["changes_requested","rejected"].includes(r.status));
  const returnStep=returned?.steps.find((s:any)=>s.status==="changes_requested"||s.status==="rejected");
  const chapterHints: { sectionIndex: number; hints: ReviewHint[] }[] = current?.chapterHints || [];
  useEffect(()=>{
    if(view!=="ai"||!anchor||(!result&&anchor!=="workspace-composer"))return;
    const item=document.getElementById(anchor);
    item?.scrollIntoView({block:"start"});
    item?.focus({preventScroll:true});
  },[view,anchor,current?.id,!!result,state?.editable]);
  useEffect(()=>{
    setProjectDirty(false);
    if(view!=="evidence"){
      returnView.current=view;
      if(previousView.current==="evidence")void run(async()=>{await Promise.all([reload(),reloadDocuments(),project.refetch(),onCheck()]);});
    }
    previousView.current=view;
  },[view]);
  const selectView=(next:WorkspaceView)=>{
    if(next!==view)onNavigate({view:next});
    else document.querySelector(".project-panel")?.scrollIntoView({ block: "start" });
  };
  const locateRecord=(next:ProjectView,id:string)=>{
    if(next===view&&recordId===id){
      const element=document.getElementById(`project-record-${id}`);
      element?.scrollIntoView({block:"start"});
      element?.focus({preventScroll:true});
      return;
    }
    onNavigate({view:next,recordId:id});
  };
  const openOrigin=(origin:HandoffOrigin)=>{
    if(origin.kind==="previous-task"){setNotice("承接自历史待办 "+origin.id);return;}
    if(origin.kind==="project-question"){locateRecord("application",origin.id);return;}
    if(origin.kind==="chapter-gap"){onEdit("legacy-jobs",origin.id);return;}
    if(!state?.runs.some((run:any)=>run.id===origin.id)){setError("来源任务超出工作区最近记录");return;}
    onNavigate({view:"ai",runId:origin.id,anchor:`${origin.kind}-${origin.index}`});
  };
  const handoffAction=(kind:"workspace-question"|"workspace-validation",index:number,item:string,context:string)=>{
    const origins:Record<string,HandoffOrigin>=state?.taskOrigins||{};
    const linked=Object.entries(origins).find(([,origin])=>origin.kind===kind&&origin.id===current.id&&origin.index===index);
    if(linked)return <button type="button" onClick={()=>locateRecord("delivery",linked[0])}>查看协作待办 →</button>;
    if(!state?.editable||current.edition!==state.edition||!["completed","applied"].includes(current.status)||
      (current.revision!==state.revision&&current.appliedRevision!==state.revision))return null;
    return <button type="button" onClick={()=>setHandoff({path:`${endpoint}/runs/${current.id}/handoff`,item,context,selection:{kind,index}})}>转为协作待办 →</button>;
  };
  const pendingReview=proposal.requests.find((r:any)=>r.status==="pending");
  const myStep=pendingReview?.steps.find((s:any)=>s.status==="pending"&&s.assignee_id===user.id&&user.roles.includes(s.role));
  const precheckItems = precheck ? submissionPrecheckItems(precheck) : [];
  const [checkOpen, setCheckOpen] = useState(false);
  const modelReady = Boolean(config?.configured && config?.workerReady);
  const offline = settings.isError || Boolean(config && !modelReady);
  const pcbaProject = pcbaScene.test(proposal.scene);
  const composer = useRef<HTMLTextAreaElement>(null);
  const focusComposer = () => {
    if (view === "ai") {
      composer.current?.scrollIntoView({ block: "center" });
      composer.current?.focus({ preventScroll: true });
    } else {
      // Going through the normal route preserves the project drawer's draft guard.
      onNavigate({ view: "ai", anchor: "workspace-composer" });
    }
  };
  const diagnosis = () => {
    setPcbaNext(null);setPcbaTask(true);
    changePrompt("根据客户资料诊断残留现象，主动查证产品与案例、寻找反证，给出路线取舍和会改变取舍的关键追问。");
    focusComposer();
  };
  const prepareValidation = (route: any, diagnosticRun: any) => {
    setPcbaTask(false);setPcbaNext({ task:"pcba-validation", routeId:route.id, basisId:diagnosticRun.id });
    setSelected(diagnosticRun.sources.map((s: { id: string }) => s.id));
    changePrompt("沿用诊断中的关键疑点和客户判据，为「"+route.data.label+"」制定对照验证计划。");
    focusComposer();
  };
  const prepareReassessment = (route: any, plan: any) => {
    setPcbaTask(false);setPcbaNext({ task:"pcba-review", routeId:route.id, basisId:plan.id });
    changePrompt("根据「"+plan.data.label+"」重评路线，比较客户现用方案和候选方案在同等合格产出下的成本。");
    focusComposer();
  };
  const prepareProposal = (basis: any) => {
    if (basis?.pcbaFollowup?.stage !== "review") return;
    setPcbaTask(false);setPcbaNext({ task:"pcba-proposal", routeId:basis.pcbaFollowup.route.id, basisId:basis.id });
    setSelected(basis.sources.map((s: {id:string})=>s.id));
    changePrompt("整合本轮客户问题、路线取舍、试验与成本，编写供客户审阅的方案和下一步联合验证。");
    focusComposer();
  };
  const routeProgress = routes.map((route: any) => {
    const excluded = route.data.decision === "excluded";
    const plans = visible.filter((r: any) => r.kind === "test_plan" && r.data.recommendationId === route.id);
    const conclusions = visible.filter((r: any) => r.kind === "conclusion" && r.data.recommendationId === route.id && r.status === "confirmed" && !r.stale);
    const origin = project.data?.events.find((e: any) => e.type === "workspace_import" && e.payload.ids?.includes(route.id))?.payload;
    const diagnosticRun = origin && state?.runs.find((r: any) => r.id === origin.runId && !r.unavailable && r.result?.pcbaDiagnosis);
    const diagnosticDecision = diagnosticRun?.result.pcbaDiagnosis.decisions.find((d: any) =>
      origin.selection?.[origin.ids.indexOf(route.id)] === "route:" + d.routeIndex);
    return {
      route, excluded, plans, conclusions, diagnosticRun,
      canValidate: diagnosticDecision && diagnosticDecision.disposition !== "exclude" && !excluded && !route.stale && !route.blocked,
      reviewPlans: pcbaProject && !route.stale
        ? plans.filter((plan: any) => plan.status === "confirmed" && !plan.stale && plan.progress.recorded > 0) : [],
    };
  });
  const validation = routeProgress.find(r => r.canValidate && !r.plans.some((p: any) => !p.stale));
  const reassessment = routeProgress.find(r => !r.excluded && r.reviewPlans.length);
  const waitingForTrials = routeProgress.find(r => !r.excluded && r.plans.some((p: any) => !p.stale));
  const currentRuns = state?.runs.filter((r: any) => !r.stale && !r.unavailable) || [];
  const previewBasis = currentRuns.find((r: any) => r.pcbaDraft);
  const reviewBasis = state?.editable && currentRuns.find((r: any) => r.pcbaFollowup?.stage === "review" && r.result?.pcbaReview);
  const previewDraft: typeof pcbaDraft = previewRunId && currentRuns.find((r: any) => r.id === previewRunId)?.pcbaDraft;
  const canPrepareProposal = Boolean(reviewBasis);
  const canPreview = Boolean(previewBasis);
  const stage: PcbaStage = canPreview || canPrepareProposal ? "proposal" : reassessment ? "reassessment"
    : waitingForTrials || validation || result?.pcbaValidation ? "validation" : "diagnosis";
  const hasCustomerEvidence = eligible.some(d => d.kind === "customer");
  const canPrepare = stage === "diagnosis" || stage === "proposal" && canPrepareProposal ||
    stage === "reassessment" && !!reassessment || stage === "validation" && !!validation;
  const pcbaCandidate = current && !current.stale && (stage === "diagnosis" && pcba ? "pcba-diagnosis-result"
    : stage === "validation" && result?.pcbaValidation && !waitingForTrials ? "workspace-validation-0" : undefined);
  const confirmedRequirements = proposal.body.confirmedRequirements?.length || 0;
  const projectDocuments = docs.filter(d => d.proposal_id === proposal.id);
  const showApprovalPreparation = ["DRAFT", "CHANGES_REQUESTED", "REJECTED"].includes(proposal.status);
  const next = projectNextAction({
    status: proposal.status, hasPendingReview: !!pendingReview, myReview: !!myStep,
    editable: state?.editable, returned: !!returnStep, readyToSubmit: !!precheck && !precheckItems.length,
    requirementsSaved: !!proposal.body.requirements?.trim(), hasRoutes: !!routes.length,
    hasTrialBlocker: precheckItems.some(i => i.blocker?.view === "experiments"), modelReady,
    pcba: pcbaProject ? {
      stage, hasCustomerEvidence, hasPreview: canPreview, canPrepare, candidate: Boolean(pcbaCandidate),
      evidence: canPreview ? "已有基于当前路线重评的客户审阅稿。"
        : canPrepareProposal ? "已有仍有效的路线重评与试验依据。"
        : reassessment ? `「${reassessment.route.data.label}」已有确认的计划及试验记录。`
        : pcbaCandidate ? "已有本轮候选，先核对内容与引用，再决定是否采用。"
        : validation ? `「${validation.route.data.label}」已有可追溯诊断，仍缺当前验证计划。`
        : stage === "validation" ? "现有计划或候选仍需核对、记录原始试验结果。"
        : "先区分客户现状、候选路线和技术反证。",
    } : undefined,
  });
  const pcbaActions: Record<PcbaStage, { label: string; invoke?: () => void }> = {
    diagnosis: { label: "准备 PCBA 诊断 →", invoke: diagnosis },
    validation: { label: "准备验证任务 →", invoke: validation && (() => prepareValidation(validation.route, validation.diagnosticRun)) },
    reassessment: { label: "准备重评任务 →", invoke: reassessment && (() => prepareReassessment(reassessment.route, reassessment.reviewPlans[0])) },
    proposal: { label: canPreview ? "查看客户审阅稿 →" : "准备审阅稿任务 →",
      invoke: canPreview ? () => setPreviewRunId(previewBasis.id) : canPrepareProposal ? () => prepareProposal(reviewBasis) : undefined },
  };
  const actionButtons = {
    ...pcbaActions,
    review: { label: "查看送审快照 →", invoke: () => onReview(pendingReview.id, myStep.id) },
    waiting: { label: "查看审核进度 →", invoke: () => onEdit("review-controls") },
    delivery: { label: "查看批准交付 →", invoke: () => user.roles.includes("leader") || proposal.owner_id === user.id && user.roles.includes("engineer") ? onEdit("artifacts") : selectView("delivery") },
    returned: { label: "定位修改处 →", invoke: () => onEdit(returnStep.sectionIndex != null ? "section-" + returnStep.sectionIndex : "review-controls") },
    submission: { label: "查看送审准备 →", invoke: () => onEdit("review-controls") },
    inspect: { label: "核对已保存方案 →", invoke: () => onEdit() },
    requirements: { label: "核对客户需求 →", invoke: () => onEdit("requirements") },
    application: { label: "核对应用与路线 →", invoke: () => selectView("application") },
    experiments: { label: "核对验证计划 →", invoke: () => selectView("experiments") },
    composer: { label: "准备下一步任务 →", invoke: focusComposer },
    "pcba-result": { label: "核对本轮候选 ↓", invoke: () => {
      if (!pcbaCandidate) return;
      if (view !== "ai") return onNavigate({ view: "ai", runId: current.id, anchor: pcbaCandidate });
      const element = document.getElementById(pcbaCandidate);
      element?.scrollIntoView({ block: "start" });
      element?.focus({ preventScroll: true });
    } },
  };
  const nextButton = actionButtons[next.action];
  const nextIsPcbaTask = next.action in pcbaActions && !(next.action === "proposal" && canPreview);
  const nextEvidence = myStep ? `V${pendingReview.edition}.${pendingReview.revision} · ${roleLabels[myStep.role as Role]}`
    : next.action === "returned" ? returnStep.comment || "上轮审核已退回" : `${confirmedRequirements} 条已确认需求来源 · ${documents.data ? `${projectDocuments.length} 个方案资料版本` : "方案资料状态待查询"}`;
  const refs=(citations:any[])=><EvidenceLinks citations={citations} documents={docs} onOpen={setLocated}/>;
  return <div className="ai-workspace">
    <div className="heading"><div><small>{proposal.code} · V{state?.edition || proposal.edition}.{state?.revision || proposal.revision}</small><h1>{proposal.title}</h1><p>{proposal.scene} <span className={`badge ${proposal.status}`}>{statusLabels[proposal.status]}</span></p></div>
      <div className="actions"><button onClick={()=>void run(async()=>{await Promise.all([reload(),reloadDocuments(),project.refetch(),settings.refetch({throwOnError:true}),onSaved()]);})} disabled={busy}>刷新工作空间</button><button onClick={()=>selectView(showDocs?returnView.current:"evidence")}>{showDocs?"返回工作空间":"方案资料"}</button><button onClick={()=>onEdit()}>方案编制与送审 →</button></div></div>
    {(error || queryError) && <div className="error" role="alert">{error || queryError?.message}</div>}{notice && <div className="notice" role="status">{notice}</div>}
    <ProjectNextAction next={next} firstBlocker={showApprovalPreparation && !!precheckItems.length}
      onOpenPrecheck={() => setCheckOpen(true)}
      evidence={<>{next.action === "returned" && <strong>上轮退回意见 · </strong>}{nextEvidence}{" "}
        {!showDocs && <button className="p0-text-button" type="button" onClick={() => selectView("evidence")}>查阅依据 →</button>}</>}
      action={<button className="primary" type="button"
        disabled={!nextButton.invoke || nextIsPcbaTask && (busy || active)}
        onClick={() => nextIsPcbaTask && view !== "ai" ? focusComposer() : nextButton.invoke?.()}>
        {nextIsPcbaTask && view !== "ai" ? "前往 AI 推进 →" : nextButton.label}
      </button>}
      stages={pcbaProject && <ol className="p0-pcba-stages" aria-label="PCBA 推进阶段">{pcbaStages.map(item =>
        <li key={item.id} aria-current={item.id === stage ? "step" : undefined}>
          <strong>{item.label}</strong><small>{item.id === stage ? "当前阶段 · " : ""}{item.effect}</small>
        </li>)}</ol>}/>
    {showApprovalPreparation && <section className="p0-submission" aria-labelledby="submission-precheck-title" id="submission-precheck" tabIndex={-1}>
      <div className="section-heading">
        <h2 id="submission-precheck-title">送审预检</h2>
        <span className={precheckItems.length ? "status-warning" : precheck ? "status-success" : "badge"}>
          {precheckItems.length ? `${precheckItems.length} 项待处理` : precheck ? "未发现阻断项" : "尚未完成检查"}
        </span>
        <button type="button" disabled={busy} onClick={() => void run(onCheck)}>重新检查</button>
      </div>
      <p className="hint">检查当前已保存版本。可继续推进其他工作；有阻断项时无法正式送审。</p>
      {!!precheckItems.length && <details open={checkOpen} onToggle={e => setCheckOpen(e.currentTarget.open)}>
        <summary>首个阻断项 · {precheckItems[0].message}</summary>
        <ul>{precheckItems.map(({ message, blocker, anchor }, i) => {
          const destination = anchor ? { view: "editor" as const, anchor, label: "检查章节" } : issueDestination(message);
          const label = blocker ? blocker.view === "experiments" ? "核对试验" : "核对应用与路线" : destination.label;
          return <li key={`${blocker?.recordId ?? message}:${i}`}>
            <span>{message}</span><button type="button" onClick={() => blocker ? locateRecord(blocker.view, blocker.recordId)
              : destination.view === "editor" ? onEdit(destination.anchor) : selectView(destination.view)}>{label} →</button>
          </li>;
        })}</ul>
      </details>}
    </section>}
    <nav className="project-tabs" aria-label="专业工作区">{([["ai","AI推进"],["application","应用与路线"],["experiments","样品与试验"],["value","价值与商务"],["delivery","商机、待办与交付"]] as const).map(([id,label])=><button className={!showDocs&&view===id?"selected":""} key={id} aria-pressed={!showDocs&&view===id} onClick={()=>selectView(id)}>{label}</button>)}</nav>
    {!!project.data?.outstanding?.length&&view==="ai"&&state?.editable&&<button onClick={()=>selectView("delivery")}>有 {project.data.outstanding.length} 项历史待办可承接 →</button>}
    {view==="evidence" ? <Knowledge api={api} user={user} proposalId={proposal.id}/> : view!=="ai"?<ProjectPanel key={view} planSeed={view==="experiments"?planSeed:undefined} onSeeded={()=>setPlanSeed(undefined)} onSaved={onSaved} api={api} proposal={proposal} user={user} view={view} focusRecordId={recordId} onLocate={locateRecord} onOrigin={openOrigin} onHandoff={setHandoff}
      onChanged={async()=>{await Promise.all([reload(),project.refetch(),onCheck()]);}}
      onDirty={setProjectDirty} onPrepare={text=>{
      if(projectDirty){setError("请先保存或放弃当前专业对象的修改");return;}
      setPcbaTask(false);setPcbaNext(null);onNavigate({view:"ai"});changePrompt(text);
    }}/> : <>
      <WorkspaceAutomation api={api} proposalId={proposal.id} edition={proposal.edition}
        changeToken={project.data?.revision} documents={eligible}
        onPrepare={text=>{setPcbaTask(false);setPcbaNext(null);changePrompt(text);focusComposer();}}
        onOpenRun={id=>void run(async()=>{await reload();onNavigate({view:"ai",runId:id});})}
        onOpenAction={item=>{
          if(item.kind==="source_changed" && item.chapters.length)onEdit(`section-${item.chapters[0].index}`);
          else if(item.recordId && item.kind!=="source_changed" && visible.some(r=>r.id===item.recordId))
            locateRecord(item.kind==="test_result"?"experiments":"application",item.recordId);
          else selectView(item.kind==="source_changed"?"evidence":"delivery");
        }} />
      {!!routes.length && <section className="route-summary" aria-label="路线与验证进度">
        <h2>路线与验证进度</h2>
        {routeProgress.map(({ route, excluded, plans, conclusions, canValidate, diagnosticRun, reviewPlans })=>{
          return <article key={route.id}>
            <button onClick={()=>locateRecord("application",route.id)}>{route.data.label} →</button>
            <div><strong>{excluded?"已排除":route.blocked?"试验阻断":route.stale?"依据变化":route.data.decision==="selected"?"已选定":"候选"}</strong>
              <p>{excluded?route.data.exclusions:route.data.rationale}</p>
              {!excluded&&conclusions.map((c:any)=><p key={c.id}>{c.data.interpretation} · {c.data.scope}</p>)}
            </div>
            <div>
              {canValidate && <button disabled={busy || active || !state?.editable} onClick={() => prepareValidation(route, diagnosticRun)}>准备针对性验证 →</button>}
              {plans.map((plan:any)=><div key={plan.id}>
                <button onClick={()=>locateRecord("experiments",plan.id)}>
                  {plan.data.label} · {plan.progress.comparable}/{plan.progress.required} 次可比较 · {plan.stale?"历史记录":plan.progress.failed?"存在失败":plan.progress.passed?"计划达标":"待验证"} →
                </button>
                {reviewPlans.includes(plan) && <button disabled={busy || active || !state?.editable} onClick={() => prepareReassessment(route, plan)}>重评路线与客户成本 →</button>}
              </div>)}
            </div>
          </article>;
        })}
        {values.map((v:any)=><article key={v.id}><button onClick={()=>locateRecord("value",v.id)}>客户价值 →</button>
          <div>条件差额 {v.calculation.difference??"未知"} {v.data.currency}<p>{v.calculation.claim}</p></div></article>)}
      </section>}
      {offline ? <section className="manual-start"><h2>继续人工办理</h2>
        <p>{settings.isError ? "无法确认模型是否可用" : config.configured ? "任务服务未就绪" : "模型未配置"}。可直接核对需求、试验和客户资料。</p>
        <div className="actions"><button onClick={()=>selectView("application")}>整理需求与路线</button>
        <button onClick={()=>selectView("experiments")}>核对验证计划</button>
        <button onClick={()=>selectView("evidence")}>查阅依据</button>
        <button onClick={()=>selectView("delivery")}>分派协作任务</button></div></section> : <div className="workspace-intro"><div><small>AI APPLICATION WORKSPACE</small><h2>围绕客户目标，推进下一步</h2><p>告诉 AI 需要解决什么。它会读取你许可的资料，检查依据、发现缺项并准备可核对的结果。</p></div><span className="workspace-model">{config?.configured ? config.model : "模型未配置"} · {config?.workerReady ? "Agent已就绪" : "任务服务未就绪"}</span></div>}
      <div className="workspace-grid"><div className="workspace-main">
        {(!offline||instruction)&&<section className="workspace-composer"><h2>这一步，要推进什么？</h2>
          {pcbaProject && <button type="button" aria-pressed={pcbaTask} disabled={!state?.editable || busy}
            onClick={diagnosis}>
            PCBA 应用诊断与选型
          </button>}
          <button disabled={!state?.editable||busy} onClick={()=>{setPcbaNext(null);setPcbaTask(false);changePrompt(suggested);}}>建议任务 · {suggested}</button>
          <div className="workspace-shortcuts">{["诊断当前客户需求，找出阻断方案的缺项并给出优先追问。","结合已选资料核对候选产品，说明证据差距并制定验证计划。","基于当前需求和有效技术、合规资料，准备可追溯的方案正文候选。"].map((t,i)=><button key={i} disabled={!state?.editable || busy} onClick={()=>{setPcbaNext(null);setPcbaTask(false);changePrompt(t);}}>{["诊断与追问","产品与验证","准备方案候选"][i]}</button>)}</div>
          <textarea id="workspace-composer" ref={composer} aria-label="给AI的任务或补充信息" rows={4} value={instruction} maxLength={4000} disabled={!state?.editable || busy} onChange={e=>changePrompt(e.target.value)} placeholder="例如：客户希望解决什么问题？补充了哪些现场信息？这次需要AI帮你推进到哪一步？"/>
          <p className="hint">后续可在这里回答 AI 的追问。相同资料范围内的最近讨论会接续到下一次任务；尚未采用的信息保留为候选。</p>
          <p>将发送的资料 · {sentDocs.map(d=>d.title+" V"+d.version).join("、")||"未选资料"}
          <br/>尚未选择 · {(pcbaTask ? ["customer","tds","application","case"] : ["customer","tds","application","sds"]).filter(k=>!eligible.some(d=>d.kind===k&&selected.includes(d.version_id))).map(k=>kindLabels[k]).join("、")||"无"}</p>
          <WorkspaceEvidenceDiscovery api={api} proposalId={proposal.id} scene={proposal.scene} selected={selected}
            eligibleIds={eligible.map(d=>d.version_id)} disabled={busy || !state?.editable}
            onSelect={id=>changeSource(id,true)} />
          <details className="workspace-source-select"><summary>本次资料 · 已选择 {selected.length} 份</summary>
            <p className="hint">仅使用已发布且许可模型使用的资料；最多8份、已解析全文总计60万字符。AI按相关片段检索和分段读取，引用使用整份原文位置。</p>
            {eligible.map(d=><label className="workspace-check" key={d.version_id}><input type="checkbox" checked={selected.includes(d.version_id)} disabled={busy || !state?.editable || (!selected.includes(d.version_id)&&selected.length>=8)} onChange={e=>changeSource(d.version_id,e.target.checked)}/><span>{d.title} · V{d.version}<small>{kindLabels[d.kind as keyof typeof kindLabels]}</small></span></label>)}
            {!eligible.length && <p>没有可供模型使用的资料。可先诊断缺项，或在「方案资料」上传、复核并许可使用资料。</p>}
          </details>
          <label className="workspace-check workspace-consent"><input type="checkbox" checked={consent} disabled={!state?.editable || busy} onChange={e=>{setConsent(e.target.checked);pending.current=null;}}/><span>允许将本次任务、当前方案内容及选定资料发送至已配置的模型服务</span></label>
          {pcbaTask && <p className="hint">请选择客户资料，并按需要加入产品技术资料及成功、失败案例。</p>}
          {pcbaNext && <p className="hint">{pcbaNext.task === "pcba-validation"
            ? "PCBA 验证计划 · 选齐原诊断使用的资料。"
            : pcbaNext.task === "pcba-review"
              ? "PCBA 路线重评 · 选齐路线、计划和原始试验依据，并选择客户成本与合格产出资料。"
              : "PCBA 对客成稿 · 保留诊断和重评使用的获准资料。请先核对发送范围。"}</p>}
          <div className="workspace-submit"><small>候选由工程师核对后采用。</small><button className="primary" disabled={busy || active || !state?.editable || !config?.configured || !config?.workerReady || !consent || !instruction.trim() || ((pcbaTask || pcbaNext) && !eligible.some(d => d.kind === "customer" && selected.includes(d.version_id)))} onClick={()=>void run(async()=>{
            pending.current ||= {requestKey:crypto.randomUUID(),expectedEdition:state.edition,expectedRevision:state.revision,instruction,versionIds:sentDocs.map(d => d.version_id),consent:true,
              task:pcbaNext?.task ?? (pcbaTask?"pcba-diagnosis":undefined),
              pcbaTarget:pcbaNext?{routeId:pcbaNext.routeId,basisId:pcbaNext.basisId}:undefined};
            const r=await api(endpoint+"/runs","POST",pending.current);
            if(!mounted.current)return;
            pending.current=null;setInstruction("");setConsent(false);setPcbaTask(false);setPcbaNext(null);onDirty(false,false);onNavigate({view:"ai",runId:r.id});await reload();
          })}>{active?"Agent正在处理…":"交给 AI 推进 →"}</button></div>
          {!state?.editable && <p className="hint">当前账号或方案状态仅允许查看。负责人可在可编辑版本发起任务。</p>}
        </section>}
        {current ? <section className="workspace-result" aria-label="AI任务结果"><div className="section-heading"><h2>AI 工作记录</h2><span className="badge" role="status">{jobLabels[current.status] || current.status}</span></div>
          <div className="workspace-user-message">{current.instruction}</div>
          <details className="p0-run-log" key={current.id}>
            <summary>执行轨迹 · {current.modelRequests} 次模型请求 · {current.events.length} 条事件</summary>
            <WorkspaceRunTrace run={current} />
          </details>
          {current.error && <p className="error">{current.error}</p>}{current.unavailable && <p className="notice">关联资料已撤回、过期或取消模型许可，原结果已隐藏，请核对资料后重新运行。</p>}
          {result && <><div className="workspace-summary"><small>诊断摘要 · 待人工核对</small><p>{result.summary}</p></div>
            {followup?.stage === "validation" && result.pcbaValidation && <section className="workspace-block" aria-label="针对性验证设计">
              <h3>{followup.route.label} · 针对性验证</h3><p>上轮取舍 · {followup.decision}</p><p>待排除的反证 · {followup.counterEvidence}</p>
              <p>现用方案对照 · {result.validationPlan[0].control}</p>
              <p>方法及工况 · {result.validationPlan[0].method ?? "方法待确认"} · {result.validationPlan[0].conditions ?? "工况待确认"}</p>
              <p>样品批次 · {result.validationPlan[0].sampleBatch ?? "待确认"} · 重复次数 {result.validationPlan[0].repeats ?? "待确认"}</p>
              {result.pcbaValidation.observations.map(o => <article className="workspace-question" key={o.key}>
                {result.validationPlan[0].criteria?.filter(c=>c.key===o.key).map(c => <strong key={c.key}>
                  {c.label} · {c.operator==="lte"?"≤":c.operator==="gte"?"≥":"="} {c.target} {c.unit}
                </strong>)}
                <p>{followup.questions[o.questionIndex].question}</p><p>{o.contrast}</p>
              </article>)}
              <p>前置条件 · {result.pcbaValidation.prerequisites}</p>
              <p>达标时 · {result.pcbaValidation.ifPass}</p><p>失败时 · {result.pcbaValidation.ifFail}</p>
              <p>不可比或缺测时 · {result.pcbaValidation.ifInconclusive}</p>
            </section>}
            {followup?.stage === "review" && result.pcbaReview && <section className="workspace-block" aria-label="路线重评与成本对照">
              <h3>{followup.route.label} · {({advance:"在确认范围内推进",hold:"暂缓",exclude:"排除"})[followup.disposition]}</h3>
              <p>{followup.reason} · {followup.progress.comparable}/{followup.progress.required} 次可比较，{followup.progress.failed} 次失败</p>
              <p>{result.pcbaReview.interpretation}</p><p>适用范围 · {result.pcbaReview.scope}</p>{refs(result.pcbaReview.citations)}
              {followup.runIds.map((id,i)=><button type="button" key={id} onClick={()=>locateRecord("experiments",id)}>原始试验 {i+1} →</button>)}
              <h3>同等合格产出成本</h3><p>{result.pcbaReview.costNote}</p>
              {result.pcbaReview.cost && <div className="table-wrap"><table>
                <thead><tr><th>方案</th><th>期间及口径</th><th>合格产出</th><th>成本项目</th><th>总成本</th><th>单位合格产出成本</th></tr></thead>
                <tbody>{(["baseline","candidate"] as const).map(key=>{
                  const side = result.pcbaReview!.cost![key];
                  return <tr key={key}><th>{key==="baseline"?"现用方案":followup.route.label}</th>
                    <td>{side.period} · {side.qualityBasis}</td>
                    <td>{side.qualifiedOutput??"未知"} {side.unit}{refs([side.outputCitation])}</td>
                    <td>{side.items.map(i=><div key={i.label}>{i.label} · {i.amount??"未知"} {side.currency}{refs([i.citation])}</div>)}</td>
                    <td>{pcbaValue?.calculation?.[key]??"待核对"}</td>
                    <td>{(key==="baseline"?pcbaValue?.calculation?.baselineUnit:pcbaValue?.calculation?.candidateUnit)??"待核对"}</td>
                  </tr>;
                })}</tbody>
              </table></div>}
              {pcbaValue?.reason && <p className="notice">{pcbaValue.reason}</p>}
              {pcbaValue?.calculation && <><p>条件差额 · {pcbaValue.calculation.difference} {pcbaValue.calculation.currency}</p><p>{pcbaValue.calculation.claim}</p></>}
              {!current.stale && state?.editable && <button type="button" disabled={busy || active}
                onClick={() => prepareProposal(current)}>准备对客审阅稿 →</button>}
            </section>}
            {result.pcbaProposal && <section className="workspace-block">
              <h3>PCBA 对客审阅稿</h3>
              {pcbaDraft ? <>
                <p>{pcbaDraft.document.recommendation}</p>
                <button type="button" className="primary" onClick={()=>setPreviewRunId(current.id)}>预览对客审阅稿 →</button>
                <details><summary>内部依据核对</summary>{refs(pcbaDraft.citations)}{refs(result.pcbaProposal.citations)}</details>
              </> : <p className="notice">方案或依据已变化，请重新核对后成稿。</p>}
            </section>}
            {pcba && <>
              <section className="workspace-block" aria-label="PCBA 应用诊断" id="pcba-diagnosis-result" tabIndex={-1}>
                <h3>客户现状</h3><p>{pcba.baseline.observation}</p>{refs(pcba.baseline.citations)}
                <h3>待区分的解释</h3>
                {pcba.hypotheses.map(h => <article key={h.explanation} className="workspace-question">
                  <strong>{h.explanation}</strong><p>线索 · {h.support}</p>
                  <p>反证或限制 · {h.limitation}</p><p>如何区分 · {h.discriminator}</p>{refs(h.citations)}
                </article>)}
              </section>
              <section className="workspace-block" aria-label="案例与反证">
                <h3>案例与反证</h3>
                {pcba.cases.length === 0 && <p>本轮未提供获准案例。</p>}
                {pcba.cases.map(c => <article key={c.citation.versionId} className="workspace-question">
                  <strong>{({success:"成功案例",failure:"失败案例",unknown:"结果未知"})[c.outcome]} · {c.sourceConditions}</strong>
                  <p>与客户现场的差异 · {c.differences}</p><p>对取舍的影响 · {c.implication}</p>{refs([c.citation])}
                </article>)}
              </section>
            </>}
            {!!result.facts.length && <div className="workspace-block"><h3>有依据的候选事实</h3><p className="hint">可勾选客户资料中的事实作为已确认需求。技术资料中的事实供核对，须随正文完成专业审核。</p>{result.facts.map((f,i)=>{
              const adoptable=f.citations.every(c=>current.sources.find((s:any)=>s.id===c.versionId)?.kind==="customer" && c.quote.length<=1200);
              return <div className="workspace-fact" key={i}><label className="workspace-check"><input type="checkbox" aria-label={`确认事实：${f.label}`} disabled={!current.canApply || busy || !adoptable} checked={facts.includes(i)} onChange={e=>setFacts(e.target.checked?[...facts,i]:facts.filter(x=>x!==i))}/><span><b>{f.label}</b><p>{f.text}</p></span></label>{refs(f.citations)}{choose("fact:"+i)}</div>;
            })}</div>}
            {!!result.questions.length && <div className="workspace-block"><h3>需追问与补证</h3>{result.questions.map((q,i)=><div className="workspace-question" key={i} id={`workspace-question-${i}`} tabIndex={-1}><span className={`badge ${q.priority==="blocking"?"CHANGES_REQUESTED":"DRAFT"}`}>{({blocking:"阻断项",important:"需确认",optional:"可补充"})[q.priority]}</span><b>{q.question}</b><p>{q.reason}</p>{choose("question:"+i)}<div className="actions"><button disabled={!state.editable} onClick={()=>{setPcbaNext(null);setPcbaTask(!!pcba);changePrompt(`针对上一轮问题「${q.question}」，客户补充：`);document.querySelector<HTMLTextAreaElement>('[aria-label="给AI的任务或补充信息"]')?.focus();}}>补充这条信息 ↑</button>{handoffAction("workspace-question",i,q.question,q.reason)}</div></div>)}</div>}
            {result.comparison && <div className="workspace-block"><h3>产品与证据比较</h3><p className="workspace-prose">{result.comparison}</p></div>}
            {result.routes?.map((route,i)=><section className="workspace-block" key={i}><h3>{route.label}</h3>
              {pcba?.decisions.filter(d => d.routeIndex === i).map(d => <p key={d.routeIndex}>
                <strong>{({advance:"优先验证",hold:"暂缓",exclude:"排除"})[d.disposition]}</strong> · {d.decidingFactor}
              </p>)}
              <p>{route.rationale}</p><p>反证 · {route.counterEvidence}</p><p>排除条件 · {route.exclusions}</p>
              <p>重评条件 · {route.reconsiderWhen}</p>
              {route.productId && <p>关联产品 · {pcbaMatches[i]?.name ?? route.productId}</p>}
              {pcbaMatches[i]?.fromCustomer.map((m, j) => <article className="workspace-question" key={j}>
                <strong>{m.label} · {matchLabels[m.status]}</strong>
                <p>客户要求 {m.requirement} · 产品参数 {m.actual} · {m.reason}</p>
                {refs(m.parameterCitation ? [m.requirementCitation, m.parameterCitation] : [m.requirementCitation])}
              </article>)}
              {pcbaMatches[i]?.saved.map((m, j) => <p key={j}>已登记要求 · {m.label} · {matchLabels[m.status]} · {m.reason}</p>)}
              {route.recordIds.map(id=><p key={id}>依据 · {visible.find((r:any)=>r.id===id)?.data.label||id}</p>)}
              {refs(route.citations)}{choose("route:"+i)}</section>)}
            {selectable && !!selection.length && <section><p>本轮仅保存勾选项，专业版本更新后其余候选需重新核对。不会改写正文。</p>
              <button disabled={busy||active} onClick={()=>void run(async()=>{
                const saved=await api("/proposals/"+proposal.id+"/project/import-workspace","POST",{
                  requestId:crypto.randomUUID(),runId:current.id,expectedEdition:proposal.edition,
                  expectedProjectRevision:project.data.revision,selection});
                setSelection([]);await Promise.all([reload(),project.refetch(),onCheck()]);locateRecord("application",saved.ids[0]);
              })}>保存 {selection.length} 条待核对记录 →</button></section>}
            {!!result.validationPlan.length && <div className="workspace-block"><h3>验证计划候选</h3>{result.validationPlan.map((v,i)=><div className="workspace-validation" key={i} id={`workspace-validation-${i}`} tabIndex={-1}><b>{i+1}. {v.task}</b><p>验收：{v.acceptance}</p><small>建议负责：{v.owner} · 待专业确认</small>{refs(v.citations??[])}
              {state.editable&&current.edition===proposal.edition&&(!result.pcbaValidation||!current.stale)&&<button onClick={()=>{
                const design = result.pcbaValidation;
                const acceptance = design
                  ? [v.acceptance,"前置条件 "+design.prerequisites,"达标 "+design.ifPass,"失败 "+design.ifFail,"不可比 "+design.ifInconclusive].join("。").slice(0,2000)
                  : v.acceptance;
                setPlanSeed({...v,acceptance});selectView("experiments");
              }}>预填验证计划 →</button>}
              {handoffAction("workspace-validation",i,v.task,v.acceptance)}</div>)}</div>}
            {!!result.chapters.length && <div className="workspace-block"><h3>方案正文候选</h3>{result.chapters.map(c=>
              <div className="workspace-chapter" key={c.sectionIndex}>
                <label className="workspace-check">
                  <input type="checkbox" aria-label={`采用章节：${proposal.body.sections[c.sectionIndex].title}`} disabled={!current.canApply || busy}
                    checked={chapters.includes(c.sectionIndex)} onChange={e=>setChapters(e.target.checked?[...chapters,c.sectionIndex]:chapters.filter(x=>x!==c.sectionIndex))}/>
                  <b>{proposal.body.sections[c.sectionIndex].title}</b>
                </label>
                <ReviewHints hints={chapterHints.find(chapter => chapter.sectionIndex === c.sectionIndex)?.hints} />
                <details>
                  <summary>逐段对照 · 未勾选则保留原文</summary>
                  {diffLines(proposal.body.sections[c.sectionIndex].content,c.content).map((line,k)=>
                    <p key={k} className={"revision-line "+line.kind}>{line.kind==="added"?"＋ ":line.kind==="removed"?"− ":""}{line.text}</p>)}
                  <h4>候选正文</h4><p className="workspace-prose">{c.content}</p>
                  <h4>当前保存正文</h4><p className="workspace-prose">{proposal.body.sections[c.sectionIndex].content || "尚无正文"}</p>
                </details>
                {refs(c.citations)}
              </div>
            )}</div>}
            {canPreviewPatch && <WorkspacePatchPreview api={api} proposalId={proposal.id} runId={current.id}
              disabled={busy || active} onApplied={async()=>{
                setFacts([]);setChapters([]);await Promise.all([onSaved(),reload()]);
                setNotice("已采用所选段落到方案新修订，可继续在方案编制与送审核对。");
              }} />}
            {!!result.nextActions.length && <div className="workspace-block"><h3>下一步行动</h3><ol>{result.nextActions.map((a,i)=><li key={i}>{a}</li>)}</ol></div>}
            {current.canApply && <div className="workspace-apply"><p>新增需求 · {facts.map(i=>result.facts[i].label).join("、")||"无"}。替换章节 · {chapters.map(i=>proposal.body.sections[i].title).join("、")||"无"}。采用后生成新修订，仍须原有专业审核。</p><button className="primary" disabled={busy || active || (!facts.length&&!chapters.length)} onClick={()=>void run(async()=>{
              if(chapters.length && !confirm(`将替换${chapters.length}个章节正文，是否采用已勾选候选？`))return;
              await api(`${endpoint}/runs/${current.id}/apply`,"POST",{expectedEdition:state.edition,expectedRevision:state.revision,factIndexes:facts,sectionIndexes:chapters});
              if(!mounted.current)return;
              setFacts([]);setChapters([]);await onSaved();await reload();setNotice("已采用到方案新修订，可进入方案编制与送审核对。");
            })}>确认采用 {facts.length} 条事实、{chapters.length} 个章节</button></div>}
            {current.stale && current.status!=="applied" && <p className="notice">{canPreviewPatch
              ? "方案已更新，不可整章替换。按段落核对时会检查原稿、依据和重叠修改。"
              : "方案已更新，此结果作为历史参考。请基于最新修订继续推进。"}</p>}
            {current.status==="applied" && <p className="notice">已采用到 V{current.edition}.{current.appliedRevision}，可在方案版本历史中追溯。</p>}
          </>}
          {["running","queued"].includes(current.status) && state.editable && <button disabled={busy} onClick={()=>void run(async()=>{await api(`${endpoint}/runs/${current.id}/cancel`,"POST");await reload();})}>取消此任务</button>}
        </section> : offline ? null : <section className="workspace-empty"><h2>从客户问题开始</h2><p>不需要先填满表格。先给出目标，让 AI 找出当前缺少的资料、关键边界和下一步。</p><p>所有应用场景共用此工作空间，诊断内容随场景和证据变化。</p></section>}
      </div><div className="workspace-sidebar" role="complementary" aria-label="方案上下文与任务历史">
        <section><h2>当前方案</h2><p>{proposal.body.requirements || "尚未保存客户需求，可先与AI梳理，再确认采用。"}</p><small>已确认来源 {proposal.body.confirmedRequirements?.length || 0} 条 · 已有正文 {proposal.body.sections.filter((s:any)=>s.content?.trim()).length} / {proposal.body.sections.length} 章</small><button onClick={()=>onEdit()}>核对需求、产品与正文 →</button></section>
        <section className="p0-evidence"><h2>方案依据</h2>
          <p>保存在本方案中的资料版本；所选引用仍可直接打开原文。</p>
          {projectDocuments.length ? <ul>
            {projectDocuments.slice(0, 3).map(d => <li key={d.version_id}>
              <strong>{d.title}</strong><small>V{d.version} · {d.status === "published" ? "已发布" : d.status === "draft" ? "待复核" : "已撤回"}</small>
            </li>)}
          </ul> : <p className="hint">{documents.isPending ? "正在读取方案资料…" : documents.isError ? "暂时无法列出资料。" : "尚无私有资料版本。"}</p>}
          <button onClick={() => selectView("evidence")}>打开方案资料 →</button>
        </section>
        <section><h2>任务历史</h2>{state?.runs.map((r:any)=><button className={`workspace-history ${current?.id===r.id?"selected":""}`} key={r.id} onClick={()=>onNavigate({view:"ai",runId:r.id})}><span>{r.instruction}</span><small>{jobLabels[r.status] || r.status} · V{r.edition}.{r.revision}</small></button>)}{!state?.runs.length && <p className="hint">任务、工具执行过程和可采用结果会持续保存在这里。</p>}</section>
      </div></div>
    </>}
    {previewDraft && <PcbaProposalPreview document={previewDraft.document} onClose={()=>setPreviewRunId(undefined)}/>}
    {located && <SourceDialog api={api} citation={located} onClose={()=>setLocated(null)}/>}
    {handoff && <TaskHandoffForm api={api} prompt={handoff} edition={proposal.edition} ownerId={proposal.owner_id} onClose={()=>setHandoff(null)}
      onSaved={id=>{setHandoff(null);locateRecord("delivery",id);void run(async()=>{await Promise.all([reload(),onCheck()]);setNotice("可在个人待办查看办理责任、期限和完成依据。");});}}/>}
  </div>;
}

function issueDestination(issue = ""): { view: "editor"; anchor: string; label: string } | { view: WorkspaceView | "evidence"; label: string } {
  const chapter = issue.match(/第(\d+)章/);
  if (chapter) return { view: "editor", anchor: `section-${Number(chapter[1])-1}`, label: "检查章节" };
  if (/风险|补证/.test(issue)) return { view: "editor", anchor: "risk-editor", label: "核对风险" };
  if (/商务|财务|专项费用|报价|法务|供应/.test(issue)) return { view: "value", label: "核对价值与商务" };
  if (/试验|样品/.test(issue)) return { view: "experiments", label: "核对试验" };
  if (/资料|原文|引文/.test(issue)) return { view: "evidence", label: "核对关联资料" };
  if (/路线|阻断问题|数值冲突|专业对象/.test(issue)) return { view: "application", label: "核对应用与路线" };
  return { view: "editor", anchor: "review-controls", label: "查看预检详情" };
}
