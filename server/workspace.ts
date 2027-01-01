import { sectionBasis, sectionChanges } from "../shared/section-basis.js";
import { Router } from "express";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { dataDir, pool, rows, tx, parse } from "./db.js";
import { ApiError, requireRole, hash } from "./security.js";
import { loadAiSource } from "./jobs.js";
import { matchingReport } from "./matching.js";
import { editableStatus } from "../shared/ai.js";
import { validQuote, type Citation } from "../shared/evidence.js";
import { reviewHints } from "../shared/review-hints.js";
import { modelReady, modelConfig, providerFingerprint } from "./model.js";
import { workspaceStartSchema, workspaceApplySchema, parseWorkspaceResult, workspaceCanonical, pcbaScene, pcbaComparisons, type WorkspaceInput, type WorkspaceResult } from "../shared/workspace.js";
import { applyWorkspaceParagraphEdits, rebaseWorkspaceParagraphEdits, workspaceParagraphBasis, workspaceSectionWithParagraphs, type WorkspaceParagraphSelection, type WorkspaceParagraphSplice, type WorkspacePatchPreview } from "../shared/workspace-patch.js";
import { workspaceHandoffSchema } from "../shared/task-handoff.js";
import { runWorkspaceAgent } from "./workspace-runtime.js";
import { createTaskHandoff,projectControl,projectPublicContext,projectRecords,readTaskOrigins } from "./project.js";
import { activeProjectRecords,evidenceCoverage } from "../shared/project.js";
import { compare,type Parameter } from "../shared/matching.js";
import { loadPcbaFollowup, pcbaValueComparison, pcbaVisibleRecords } from "./pcba-followup.js";
import { loadPcbaProposalBasis } from "./pcba-proposal.js";
import { pcbaReviewDocument } from "../shared/pcba-proposal.js";
import {
  assertAutomationActive, scheduleWorkspaceAutomation, spendAutomationRequest, workspaceAutomationRouter,
} from "./workspace-automation.js";

function assertOwner(req: any, p: any) {
  requireRole(req, "engineer");
  if (p.owner_id !== req.user.id) throw new ApiError(403, "仅方案负责人可运行或采用Agent结果");
  if (!editableStatus(p.status)) throw new ApiError(409, "当前方案只读，请撤回审核或开启新版本");
}
export async function workspaceProducts(p: any, sources: WorkspaceInput["sources"], db: any = pool) {
  const report = await matchingReport(p, db);
  const allowed = new Set(sources.filter(s => ["tds", "application"].includes(s.kind)).map(s => s.id));
  const selected = [];
  for (const p of report.products) {
      const [spec] = p.specId ? await rows("SELECT s.status,p.active FROM sp_product_specs s JOIN sp_products p ON p.id=s.product_id WHERE s.id=? AND p.id=?",[p.specId,p.productId],db) : [];
      const authorized = p.parameters.length > 0 && p.parameters.every(a => allowed.has(a.citation.versionId));
      const valid = authorized && spec?.status === "published" && !!spec.active && p.parameters.every(a => validQuote(sources.find(s=>s.id===a.citation.versionId)!.text,a.citation)) && !p.results.some(r => r.actual === "依据不可用");
      selected.push({ productId: p.productId, code: p.code, name: p.name, specId: p.specId,
        parameters: valid ? p.parameters : [], results: valid ? p.results : [],
        evidenceAvailable: valid, note: valid ? "数值比对仅针对已登记需求与工况，不代表专业批准" : "须选取已许可的有效产品技术资料并核对参数版本，不作符合性判定" });
  }
  const discovered=[];
  const specs=await rows("SELECT s.id,s.product_id,s.version,s.parameters,p.code,p.name FROM sp_product_specs s JOIN sp_products p ON p.id=s.product_id WHERE s.status='published' AND p.active=1 ORDER BY s.created_at DESC LIMIT 120",[],db);
  const seen=new Set<string>();
  for(const spec of specs){const parameters:Parameter[]=parse(spec.parameters);if(seen.has(spec.product_id)||!parameters.length||!parameters.every(a=>allowed.has(a.citation.versionId)&&validQuote(sources.find(s=>s.id===a.citation.versionId)!.text,a.citation)))continue;seen.add(spec.product_id);discovered.push({productId:spec.product_id,code:spec.code,name:spec.name,specId:spec.id,specVersion:spec.version,parameters,results:(p.body.matchingRequirements||[]).map((r:any)=>compare(r,parameters.find(a=>a.key===r.key))),note:"从本次获准技术资料发现的候选，不代表已关联或专业批准；须核对不可比项及工况后采用"});}
  return {
    selected,
    discovered,
    catalog: await rows("SELECT id,code,name FROM sp_products WHERE active=1 ORDER BY code LIMIT 60", [], db),
    note: "目录仅用于发现候选产品；没有参数依据的名称不构成产品推荐。新增候选须在方案编制中关联和核实版本。",
  };
}
export async function checkWorkspaceSources(input: WorkspaceInput, db: any = pool) {
  for (const s of input.sources) {
    const v = await loadAiSource(s.id, input.proposalId, db);
    if (v.sha256 !== s.sha256) throw new ApiError(409, "资料版本指纹已改变");
  }
}
async function authorizeRun(run: any, db: any = pool) {
  const input: WorkspaceInput = parse(run.input_snapshot);
  const [p] = await rows("SELECT * FROM sp_proposals WHERE id=?", [run.proposal_id], db);
  const [u] = await rows("SELECT active,roles FROM sp_users WHERE id=?", [run.requested_by], db);
  if (!p || !u?.active || !parse(u.roles).includes("engineer") || p.owner_id !== run.requested_by || !editableStatus(p.status)) throw new ApiError(409, "负责人权限或方案状态已改变");
  if (p.edition !== input.edition || p.revision !== input.revision) throw new ApiError(409, "方案已修订，请基于最新内容重新发起Agent任务");
  if((await projectControl(p,db)).revision!==(input.projectRevision||0))throw new ApiError(409,"专业对象已变化，请基于最新事实重新运行");
  await checkWorkspaceSources(input, db);
  return { ...p, body: parse(p.body) };
}
async function addEvent(id: string, type: string, payload: any, db: any = pool) {
  await db.execute("INSERT INTO sp_workspace_events(run_id,type,payload) VALUES (?,?,?)", [id,type,JSON.stringify(payload)]);
}
async function readVersions(id: string, db: any = pool) {
  return new Set<string>((await rows("SELECT payload FROM sp_workspace_events WHERE run_id=? AND type='evidence_read'", [id],db)).map(e => parse(e.payload).versionId));
}

export function workspaceRouter(access: any, audit: any, worker: WorkspaceWorker) {
  const r = Router();
  r.use(workspaceAutomationRouter(access, audit));
  r.post("/proposals/:id/workspace/runs/:run/handoff",async(req,res)=>{
    const input=workspaceHandoffSchema.parse(req.body);
    const result=await tx(async db=>{
      const p=await access(req,req.params.id,db);assertOwner(req,p);
      if(p.edition!==input.expectedEdition)throw new ApiError(409,"方案版次已变化");
      const [run]=await rows("SELECT * FROM sp_workspace_runs WHERE id=? AND proposal_id=?",[req.params.run,p.id],db);
      if(!run||run.status!=="completed"||!run.result_json||run.requested_by!==req.user.id)
        throw new ApiError(404,"未找到本方案可指派的已完成候选");
      const snapshot:WorkspaceInput=parse(run.input_snapshot);
      if(snapshot.edition!==p.edition||(snapshot.revision!==p.revision&&run.applied_revision!==p.revision))
        throw new ApiError(409,"候选属于较早的方案修订，请按当前方案重新核对");
      await checkWorkspaceSources(snapshot,db);
      const candidate:WorkspaceResult=parse(run.result_json);
      const items=input.kind==="workspace-question" ? candidate.questions : candidate.validationPlan;
      if(!items[input.index])throw new ApiError(404,"找不到所选候选事项");
      return createTaskHandoff(req,p,input,{kind:input.kind,id:run.id,index:input.index},access,audit,db);
    });
    res.json(result);
  });
  r.get("/workspace/config", (_req,res) => res.json({ configured: modelReady(), workerReady: worker.ready, model: modelConfig.model, runtime: "pi-durable", maxRequests: 10 }));
  r.get("/proposals/:id/workspace", async (req,res) => {
    const p = await access(req,req.params.id);
    const runs = await rows("SELECT * FROM sp_workspace_runs WHERE proposal_id=? ORDER BY created_at DESC LIMIT 20",[p.id]);
    const serialized = [];
    for (const run of runs) {
      const input: WorkspaceInput = parse(run.input_snapshot);
      let unavailable = false;
      try { await checkWorkspaceSources(input); } catch(e) { if (!(e instanceof ApiError)) throw e; unavailable = true; }
      const stale = p.edition !== input.edition || p.revision !== input.revision || (await projectControl(p)).revision!==(input.projectRevision||0);
      const events = await rows("SELECT id,type,payload,created_at FROM sp_workspace_events WHERE run_id=? ORDER BY id DESC LIMIT 80",[run.id]);
      const reads=await rows("SELECT payload FROM sp_workspace_events WHERE run_id=? AND type='evidence_read'",[run.id]);
      const result: WorkspaceResult | null = unavailable ? null : parse(run.result_json);
      const draftCurrent = !stale && result?.pcbaProposal && input.pcbaProposalBasis &&
        workspaceCanonical(await workspaceProducts(p,input.sources)) === workspaceCanonical(input.productContext);
      const approved = p.edition === input.edition ? p.status === "APPROVED" : undefined;
      serialized.push({ id:run.id, status:run.applied_at ? "applied" : run.status, instruction:input.instruction,
        edition:input.edition, revision:input.revision, createdAt:run.created_at, stale, unavailable,
        model: input.model, modelRequests:run.model_requests, usage:parse(run.usage_json),
        error:run.error_message, result,
        pcbaComparisons: result?.pcbaDiagnosis ? pcbaComparisons(input, result) : undefined,
        pcbaFollowup: unavailable ? undefined : input.pcbaFollowup,
        pcbaValue: result?.pcbaReview?.cost ? pcbaValueComparison(result.pcbaReview.cost) : undefined,
        pcbaDraft: draftCurrent && result?.pcbaProposal && input.pcbaProposalBasis
          ? { document: pcbaReviewDocument(input.pcbaProposalBasis, result.pcbaProposal),
              citations: input.pcbaProposalBasis.citations }
          : undefined,
        chapterHints: result?.chapters.flatMap(chapter => {
          const hints = reviewHints(chapter.content, approved);
          return hints.length ? [{ sectionIndex: chapter.sectionIndex, hints }] : [];
        }) || [],
        appliedRevision:run.applied_revision, sources:unavailable ? [] : input.sources.map(s=>({id:s.id,title:s.title,kind:s.kind})),
        coverage:unavailable?[]:input.sources.map(s=>({versionId:s.id,title:s.title,...evidenceCoverage(s.totalChars,reads.map(e=>parse(e.payload)).filter(e=>e.versionId===s.id))})),
        events:events.reverse().map(e=>({...e,payload:parse(e.payload)})),
        canApply:!stale && !unavailable && run.status === "completed" && !run.applied_at && p.owner_id === req.user.id && req.user.roles.includes("engineer") && editableStatus(p.status),
      });
    }
    res.json({ edition:p.edition, revision:p.revision, editable:p.owner_id===req.user.id && req.user.roles.includes("engineer") && editableStatus(p.status), runs:serialized, taskOrigins:await readTaskOrigins(p.id,p.edition) });
  });
  r.post("/proposals/:id/workspace/runs", async (req,res) => {
    const b = workspaceStartSchema.parse(req.body), requestHash = hash(JSON.stringify(b));
    const id = await tx(async db => {
      const p = await access(req,req.params.id,db); assertOwner(req,p);
      if(p.edition!==b.expectedEdition) throw new ApiError(409,"方案版次已变化，请刷新");
      const [old] = await rows("SELECT id,request_hash,requested_by FROM sp_workspace_runs WHERE proposal_id=? AND request_key=?",[p.id,b.requestKey],db);
      if(old) { if(old.request_hash!==requestHash || old.requested_by!==req.user.id) throw new ApiError(409,"幂等键已用于不同任务"); return old.id; }
      if(p.revision!==b.expectedRevision) throw new ApiError(409,"方案已修改，请刷新后发起任务");
      if(!modelReady() || !worker.ready) throw new ApiError(503,"模型或Agent任务服务尚未就绪");
      const [active] = await rows("SELECT COUNT(*) AS n FROM sp_workspace_runs WHERE proposal_id=? AND status IN ('queued','running')",[p.id],db);
      if(active.n) throw new ApiError(409,"本方案已有进行中的Agent任务，可先取消或等待完成");
      const [count] = await rows("SELECT COUNT(*) AS n FROM sp_workspace_runs WHERE requested_by=? AND status IN ('queued','running')",[req.user.id],db);
      if(count.n>=3) throw new ApiError(429,"最多同时运行3个Agent任务");
      const sources:WorkspaceInput["sources"] = [];
      for(const id of [...new Set(b.versionIds)].sort()) {
        const s = await loadAiSource(id,p.id,db);
        sources.push({id:s.id,title:s.title,kind:s.kind,sha256:s.sha256,text:s.text_content,totalChars:s.text_content.length});
      }
      if(sources.reduce((n,s)=>n+s.text.length,0)>600000) throw new ApiError(422,"资料总量超过60万字符，请减少选择");
      if (b.task) {
        if (!pcbaScene.test(p.scene)) throw new ApiError(422, "此任务适用于 PCBA 清洗方案");
        if (!sources.some(s => s.kind === "customer")) throw new ApiError(422, "请至少选择一份获准使用的客户资料");
      }
      const input:WorkspaceInput = {proposalId:p.id,edition:p.edition,revision:p.revision,title:p.title,scene:p.scene,
        requirements:p.body.requirements || "", sections:p.body.sections.map((s:any)=>({title:s.title,content:s.content,enabled:s.enabled})),
        instruction:b.instruction,sources,model:modelConfig.model,provider:providerFingerprint(),productContext:await workspaceProducts(p,sources,db),
        task:b.task};
      const context=await projectPublicContext(p,db);
      input.projectRevision=context.revision;
      const visible = pcbaVisibleRecords(context.records, sources);
      if (b.task === "pcba-proposal" && b.pcbaTarget) {
        input.pcbaProposalBasis = await loadPcbaProposalBasis(b.pcbaTarget, req.user.id, input, visible, db);
        input.requirements = "";
        input.sections = [];
        input.projectContext = { pcbaProposalBasis: input.pcbaProposalBasis };
      } else {
        if (b.pcbaTarget) {
          input.pcbaFollowup = await loadPcbaFollowup(b.task === "pcba-validation" ? "validation" : "review", b.pcbaTarget, p, req.user.id, visible, sources, db);
        }
        input.projectContext={...context,records:visible,pcbaFollowup:input.pcbaFollowup};
        const previous=await rows("SELECT input_snapshot,result_json FROM sp_workspace_runs WHERE proposal_id=? AND status='completed' ORDER BY created_at DESC LIMIT 3",[p.id],db);
        input.conversation=previous.reverse().flatMap(run=>{
          const old:WorkspaceInput=parse(run.input_snapshot), result=parse(run.result_json);
          if(old.edition!==p.edition || !result || !old.sources.every(s=>sources.some(n=>n.id===s.id && n.sha256===s.sha256)))return [];
          return [{instruction:old.instruction,summary:result.summary,questions:result.questions.map((q:any)=>q.question)}];
        });
      }
      if(JSON.stringify(input).length>900000) throw new ApiError(422,"方案及资料过长，请减少范围后再运行");
      const id=randomUUID();
      await db.execute("INSERT INTO sp_workspace_runs(id,proposal_id,requested_by,request_key,request_hash,input_snapshot) VALUES (?,?,?,?,?,?)",[id,p.id,req.user.id,b.requestKey,requestHash,JSON.stringify(input)]);
      await addEvent(id,"queued",{},db);
      await audit(db,req,"workspace.started",p.id,{runId:id,sourceCount:sources.length,edition:p.edition,revision:p.revision});
      return id;
    });
    res.json({id});
  });
  r.post("/proposals/:id/workspace/runs/:run/cancel", async (req,res) => {
    await tx(async db => {
      const p=await access(req,req.params.id,db);
      requireRole(req,"engineer"); if(p.owner_id!==req.user.id) throw new ApiError(403,"仅负责人可取消任务");
      const [run]=await rows("SELECT id,status FROM sp_workspace_runs WHERE id=? AND proposal_id=?",[req.params.run,p.id],db);
      if(!run)throw new ApiError(404,"任务不存在");
      await db.execute("UPDATE sp_workspace_runs SET cancel_requested=TRUE,status=CASE WHEN status='queued' THEN 'cancelled' ELSE status END WHERE id=? AND status IN ('queued','running')",[run.id]);
      await audit(db,req,"workspace.cancel_requested",p.id,{runId:run.id});
    }); res.json({ok:true});
  });
  async function readApplyCandidate(p: any, input: WorkspaceInput, run: any, db: any, paragraph = false) {
    if (workspaceCanonical(await workspaceProducts(p,input.sources,db))!==workspaceCanonical(input.productContext))
      throw new ApiError(409,"产品档案或参数依据已变化，请重新运行");
    const read=(await rows("SELECT payload FROM sp_workspace_events WHERE run_id=? AND type='evidence_read'",[run.id],db)).map(e=>parse(e.payload));
    try { return parseWorkspaceResult(JSON.stringify(parse(run.result_json)),input,new Set(read.map(e=>e.versionId)),read); }
    catch (error) {
      if (!paragraph) throw error;
      throw new ApiError(409, "候选或已读取的引用范围无法核验，请重新运行");
    }
  }

  async function paragraphPlan(p: any, run: any, db: any, selection?: WorkspaceParagraphSelection[]) {
    const input: WorkspaceInput = parse(run.input_snapshot);
    if (!input || input.proposalId !== p.id || input.edition !== p.edition || !Number.isInteger(input.revision)
        || input.revision < 1 || input.revision > p.revision || !Array.isArray(input.sections) || !Array.isArray(input.sources))
      throw new ApiError(409, "候选缺少本版方案的精确原稿，请重新运行");
    const [owner] = await rows("SELECT active,roles FROM sp_users WHERE id=?", [run.requested_by], db);
    if (!owner?.active || !parse(owner.roles).includes("engineer") || p.owner_id !== run.requested_by || !editableStatus(p.status))
      throw new ApiError(409, "负责人权限或方案状态已改变");
    for (const frozen of input.sources) {
      const source = await loadAiSource(frozen.id, p.id, db);
      if (source.sha256 !== frozen.sha256 || source.kind !== frozen.kind || source.text_content !== frozen.text)
        throw new ApiError(409, "资料版本或原文已变化，请重新运行");
    }
    const context = await projectPublicContext(p, db);
    if (context.revision !== input.projectRevision ||
        workspaceCanonical(pcbaVisibleRecords(context.records, input.sources)) !==
        workspaceCanonical((input.projectContext as { records?: unknown } | undefined)?.records))
      throw new ApiError(409, "专业对象或可用依据已变化，请重新运行");

    const [saved] = input.revision === p.revision ? [] : await rows(
      "SELECT snapshot FROM sp_proposal_versions WHERE proposal_id=? AND edition=? AND revision=?",
      [p.id, p.edition, input.revision], db);
    const basis = input.revision === p.revision ? p : parse(saved?.snapshot);
    const frozenSections = (sections: WorkspaceInput["sections"]) => sections.map(({ title, content, enabled }) => ({ title, content, enabled: enabled !== false }));
    if (basis?.id !== p.id || basis?.owner_id !== run.requested_by || basis.edition !== input.edition || basis.revision !== input.revision
        || basis.title !== input.title || basis.scene !== input.scene || p.title !== input.title || p.scene !== input.scene
        || basis.customer_id !== p.customer_id || (basis.body?.requirements ?? "") !== input.requirements
        || !Array.isArray(basis.body?.sections) || !Array.isArray(p.body?.sections)
        || input.sections.some(section => typeof section?.content !== "string" || typeof section.title !== "string")
        || workspaceCanonical(frozenSections(basis.body.sections)) !== workspaceCanonical(frozenSections(input.sections))
        || workspaceCanonical(workspaceParagraphBasis(basis.body)) !== workspaceCanonical(workspaceParagraphBasis(p.body)))
      throw new ApiError(409, "原稿无法精确核对，或正文以外的需求、引用或依据已变化，请重新运行");

    const result = await readApplyCandidate(p, input, run, db, true);
    const currentRecords = context.records.flatMap(record => "status" in record ? [record] : []);
    const basisConflicts = new Map(sectionChanges(p.body, currentRecords).map(change => [change.index, change.reason]));
    const preview: WorkspacePatchPreview = { edition: p.edition, revision: p.revision, chapters: [] };
    const nextSections = new Map<number, unknown>();
    const seen = new Set<number>();
    const sourceCache = new Map<string, any>();
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
    for (const chapter of result.chapters) {
      const { sectionIndex } = chapter;
      const selected = selection?.filter(edit => edit.sectionIndex === sectionIndex);
      if (selected && !selected.length) continue;
      seen.add(sectionIndex);
      const frozen = input.sections[sectionIndex], current = p.body.sections[sectionIndex];
      if (!frozen || !current || current.enabled === false || typeof current.content !== "string")
        throw new ApiError(409, "候选章节缺少原稿或已停用");
      const edits = rebaseWorkspaceParagraphEdits(frozen.content, chapter.content, current.content);
      if (!edits.length && !selected) continue;
      let blocked = basisConflicts.get(sectionIndex);
      for (const citation of (current.citations ?? []) as Citation[]) {
        if (blocked) break;
        if (!sourceCache.has(citation.versionId)) {
          const [source] = await rows(
            "SELECT d.proposal_id,v.status,v.expires_on,v.text_content FROM sp_document_versions v JOIN sp_documents d ON d.id=v.document_id WHERE v.id=?",
            [citation.versionId], db);
          sourceCache.set(citation.versionId, source);
        }
        const source = sourceCache.get(citation.versionId);
        if (!source || (source.proposal_id && source.proposal_id !== p.id) || source.status !== "published"
            || (source.expires_on && String(source.expires_on).slice(0, 10) < today)
            || !validQuote(source.text_content, citation)) blocked = "既有引用已失效，请先核对原文";
      }
      if (!workspaceSectionWithParagraphs(current, current.content)) blocked ??= "本章待补证说明已达长度上限";
      if (selected) {
        if (blocked) throw new ApiError(409, blocked);
        const splices: WorkspaceParagraphSplice[] = selected.map(({ editIndex }) => {
          if (!edits[editIndex]) throw new ApiError(422, "选择的段落修改不存在");
          const rebased = edits[editIndex].rebased;
          if (!rebased) throw new ApiError(409, "所选段落与现稿冲突或位置不唯一，请重新核对");
          return rebased;
        });
        const content = applyWorkspaceParagraphEdits(current.content, splices);
        if (content === null) throw new ApiError(422, "段落修改重叠或采用后正文超过长度上限");
        nextSections.set(sectionIndex, workspaceSectionWithParagraphs(current, content));
      } else {
        preview.chapters.push({
          sectionIndex, title: current.title,
          edits: edits.map(({ edit, rebased }, editIndex) => ({
            ...edit, editIndex,
            conflict: blocked ?? (!rebased ? "现稿已修改此处，或无法唯一定位" :
              current.content.length + rebased.after.length - rebased.before.length > 50000 ? "采用后正文超过长度上限" : undefined),
          })),
        });
      }
    }
    if (selection?.some(edit => !seen.has(edit.sectionIndex))) throw new ApiError(422, "选择的候选章节不存在");
    return { preview, nextSections };
  }

  r.get("/proposals/:id/workspace/runs/:run/apply", async (req,res) => {
    const preview = await tx(async db => {
      const p = await access(req, req.params.id, db); assertOwner(req,p);
      const [run] = await rows("SELECT * FROM sp_workspace_runs WHERE id=? AND proposal_id=?", [req.params.run,p.id], db);
      if (!run) throw new ApiError(404, "任务不存在");
      if (run.requested_by !== req.user.id) throw new ApiError(403, "只能采用本人发起的任务");
      if (run.status !== "completed" || run.applied_at) throw new ApiError(409, "任务尚无可采用结果或已经采用");
      return (await paragraphPlan(p, run, db)).preview;
    });
    res.set("Cache-Control", "no-store").json(preview);
  });

  r.post("/proposals/:id/workspace/runs/:run/apply", async (req,res) => {
    const b=workspaceApplySchema.parse(req.body);
    // Keep historical hashes byte-for-byte compatible. For paragraph apply,
    // the same selection in a different checkbox order is still the same write.
    const applyHash=hash(JSON.stringify(b.paragraphEdits ? { ...b, paragraphEdits: [...b.paragraphEdits].sort(
      (a, other) => a.sectionIndex - other.sectionIndex || a.editIndex - other.editIndex) } : b));
    const revision=await tx(async db => {
      const p=await access(req,req.params.id,db); assertOwner(req,p);
      if(p.edition!==b.expectedEdition)throw new ApiError(409,"方案版次已改变");
      const [run]=await rows("SELECT * FROM sp_workspace_runs WHERE id=? AND proposal_id=?",[req.params.run,p.id],db);
      if(!run)throw new ApiError(404,"任务不存在");
      if(run.requested_by!==req.user.id)throw new ApiError(403,"只能采用本人发起的任务");
      if(run.applied_at){if(run.apply_hash!==applyHash)throw new ApiError(409,"任务已按另一选择采用");return run.applied_revision;}
      if(run.status!=="completed")throw new ApiError(409,"任务尚无可采用结果");
      if(p.revision!==b.expectedRevision)throw new ApiError(409,"方案已更新，本地选择保留，请刷新并重新核对");
      const body=structuredClone(p.body);
      if (b.paragraphEdits) {
        const { nextSections } = await paragraphPlan(p, run, db, b.paragraphEdits);
        for (const [index, section] of nextSections) body.sections[index] = section;
      } else {
        const confirmed=body.confirmedRequirements || [];
        await authorizeRun(run,db);
        const input:WorkspaceInput=parse(run.input_snapshot);
        const result=await readApplyCandidate(p,input,run,db);
        if(b.sectionIndexes.length){
          const context=await projectPublicContext(p,db);
          const active=new Set(activeProjectRecords(await projectRecords(p.id,p.edition,db)).map(r=>r.id));
          const confirmed=context.records.filter((r:any)=>active.has(r.id)&&r.status==="confirmed");
          body.sectionBases??={};
          if(body.projectDependencies?.length){
            body.sections.forEach((s:any,i:number)=>{
              if(s.content)body.sectionBases[i]??=sectionBasis(body.projectDependencies,body.productSpecs??{},s.citations??[]);
            });
            delete body.projectDependencies;
          }
          for(const i of b.sectionIndexes){
            const chapter=result.chapters.find(c=>c.sectionIndex===i);
            if(!chapter)throw new ApiError(422,"选择的章节不存在");
            const records=chapter.recordIds ? context.records.filter((r:any)=>chapter.recordIds!.includes(r.id)) : confirmed;
            if(records.some((r:any)=>r.stale||r.blocked||r.unavailable||r.status!=="confirmed"))
              throw new ApiError(422,"本章专业依据失效，请先复核");
            const specs=Object.fromEntries(Object.entries(body.productSpecs??{}).filter(([id])=>!chapter.productIds||chapter.productIds.includes(id)));
            body.sectionBases[i]=sectionBasis(records,specs as Record<string,string>,chapter.citations);
            body.sections[i]={...body.sections[i],content:chapter.content,citations:chapter.citations,evidence:"工作空间候选经负责人采用，仍须专业审核"};
          }
        }
        for(const i of b.factIndexes){
          const f=result.facts[i]; if(!f)throw new ApiError(422,"选择的事实不存在");
          if(f.citations.some(c=>input.sources.find(s=>s.id===c.versionId)?.kind!=="customer" || c.quote.length>1200))throw new ApiError(422,"仅可将客户资料中的短引文事实确认为客户需求");
          for(const c of f.citations) if(!confirmed.some((v:any)=>v.versionId===c.versionId && v.start===c.start && v.text===f.text)) confirmed.push({id:randomUUID(),...c,text:f.text,sha256:input.sources.find(s=>s.id===c.versionId)!.sha256});
          if(!body.requirements.includes(f.text))body.requirements+=(body.requirements?"\n":"")+f.text;
        }
        if(body.requirements.length>20000 || confirmed.length>100)throw new ApiError(422,"采用后的需求超过长度或引用数量上限，请减少选择");
        body.confirmedRequirements=confirmed;
      }
      await db.execute("INSERT INTO sp_proposal_versions(proposal_id,edition,revision,snapshot,actor_id) VALUES (?,?,?,?,?)",[p.id,p.edition,p.revision,JSON.stringify(p),req.user.id]);
      await db.execute("UPDATE sp_proposals SET body=?,revision=revision+1,status='DRAFT',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",[JSON.stringify(body),p.id]);
      await db.execute("UPDATE sp_workspace_runs SET apply_hash=?,applied_revision=?,applied_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",[applyHash,p.revision+1,run.id]);
      await audit(db,req,"workspace.applied",p.id,{runId:run.id,factIndexes:b.factIndexes,sectionIndexes:b.sectionIndexes,
        ...(b.paragraphEdits ? {paragraphEdits:b.paragraphEdits} : {}),revision:p.revision+1});
      return p.revision+1;
    });res.json({ok:true,revision});
  });
  return r;
}

export class WorkspaceWorker {
  ready=false;
  private stopping=false;
  private loop?:Promise<void>;
  private active?:AbortController;
  private owner=randomUUID();
  async start(){
    try { await rows("SELECT id FROM sp_workspace_runs LIMIT 1");await rows("SELECT id FROM sp_workspace_auto_policies LIMIT 1");this.ready=true;this.loop=this.work(); }
    catch { console.error("Agent工作空间未就绪，请运行 npm run db:migrate"); }
  }
  async stop(){this.stopping=true;this.ready=false;this.active?.abort();await this.loop;}
  private async work(){
    while(!this.stopping){
      try {
        const run=await tx(async db=>{
          const [run]=await rows("SELECT * FROM sp_workspace_runs WHERE status='queued' OR (status='running' AND lease_until<strftime('%Y-%m-%dT%H:%M:%fZ','now')) ORDER BY created_at,id LIMIT 1",[],db);
          if(!run)return null;
          await db.execute("UPDATE sp_workspace_runs SET status='running',lease_owner=?,lease_until=strftime('%Y-%m-%dT%H:%M:%fZ','now','+90 seconds'),started_at=COALESCE(started_at,strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE id=?",[this.owner,run.id]);return run;
        });
        if(run)await this.execute(run);
        else if (!this.stopping && !await scheduleWorkspaceAutomation(workspaceProducts)) await new Promise(r=>setTimeout(r,700));
      }catch(e){console.error("Agent任务循环失败：",(e as any).code || (e as any).name);await new Promise(r=>setTimeout(r,1500));}
    }
  }
  private async execute(run:any){
    const controller=new AbortController();this.active=controller;
    const input:WorkspaceInput=parse(run.input_snapshot);
    const guard=async()=>{
      controller.signal.throwIfAborted();
      const [latest]=await rows("SELECT status,cancel_requested,lease_owner FROM sp_workspace_runs WHERE id=?",[run.id]);
      if(latest?.cancel_requested)throw new Error("任务已取消");
      if(latest?.lease_owner!==this.owner || latest.status!=="running")throw new Error("任务执行权已改变");
      if(input.provider!==providerFingerprint() || input.model!==modelConfig.model)throw new Error("模型配置已改变，请重新运行");
      await assertAutomationActive(run.id);
      const p=await authorizeRun(run);
      if(workspaceCanonical(await workspaceProducts(p,input.sources))!==workspaceCanonical(input.productContext))throw new Error("产品依据已变化，请重新运行");
    };
    let checking=false;
    const heartbeat=setInterval(()=>{if(checking)return;checking=true;void (async()=>{try{await guard();await pool.execute("UPDATE sp_workspace_runs SET lease_until=strftime('%Y-%m-%dT%H:%M:%fZ','now','+90 seconds') WHERE id=? AND lease_owner=? AND status='running'",[run.id,this.owner]);}catch{controller.abort();}finally{checking=false;}})();},2000);
    const timeout=setTimeout(()=>controller.abort(),Math.min(modelConfig.timeoutSeconds,600)*1000);
    try {
      await guard();
      const result=await runWorkspaceAgent(input,{
        path:resolve(dataDir,"workspace",run.id+".sqlite"),signal:controller.signal,assertCurrent:guard,
        shouldPause:()=>this.stopping,
        event:(type,payload)=>addEvent(run.id,type,payload),readVersions:()=>readVersions(run.id),
        inspectProducts:async()=>input.productContext,
        readRanges:async()=>(await rows("SELECT payload FROM sp_workspace_events WHERE run_id=? AND type='evidence_read'",[run.id])).map(e=>parse(e.payload)),
        hasCounterevidenceSearch: async () => (await rows(
          "SELECT id FROM sp_workspace_events WHERE run_id=? AND type='tool_completed' AND json_extract(payload,'$.name')='search_counterevidence' LIMIT 1",
          [run.id],
        )).length > 0,
        beforeRequest:()=>tx(async db=>{
          const policyId = await assertAutomationActive(run.id, db);
          if (policyId) {
            await authorizeRun(run, db);
            await spendAutomationRequest(policyId, db);
          }
          const updated=await db.execute("UPDATE sp_workspace_runs SET model_requests=model_requests+1 WHERE id=? AND lease_owner=? AND status='running' AND cancel_requested=0 AND model_requests<10",[run.id,this.owner]);
          if(!updated.changes)throw new Error("已达到10次模型请求上限");
          await addEvent(run.id,"model_request",{},db);
        }),
      });
      await guard();
      await tx(async db=>{
        await assertAutomationActive(run.id, db);
        await authorizeRun(run,db);
        const [current]=await rows("SELECT status,cancel_requested,lease_owner FROM sp_workspace_runs WHERE id=?",[run.id],db);
        if(current.cancel_requested || current.status!=="running" || current.lease_owner!==this.owner)throw new Error("任务已取消或失去执行权");
        await db.execute("UPDATE sp_workspace_runs SET status='completed',result_json=?,usage_json=?,finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),lease_until=NULL WHERE id=?",[JSON.stringify(result.result),JSON.stringify(result.usage),run.id]);
        await addEvent(run.id,"completed",{},db);
      });
    }catch(e){
      const [current]=await rows("SELECT cancel_requested FROM sp_workspace_runs WHERE id=?",[run.id]);
      if(this.stopping && !current?.cancel_requested){await pool.execute("UPDATE sp_workspace_runs SET lease_until=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND lease_owner=?",[run.id,this.owner]);}
      else {
        const cancelled=!!current?.cancel_requested;
        const message=cancelled?"任务已取消":controller.signal.aborted?"任务超时或权限/资料已变化，请核对后重试":e instanceof ApiError?e.message:"Agent执行未完成或结果未通过引用校验，请重试或缩小任务范围";
        await pool.execute("UPDATE sp_workspace_runs SET status=?,error_message=?,finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),lease_until=NULL WHERE id=? AND lease_owner=? AND status='running'",[cancelled?"cancelled":"failed",message,run.id,this.owner]);
        console.error("Agent任务结束：",run.id,(e as any).name);
      }
    }finally{clearInterval(heartbeat);clearTimeout(timeout);this.active=undefined;}
  }
}
