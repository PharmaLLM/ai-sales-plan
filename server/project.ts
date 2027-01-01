import {sectionChanges} from "../shared/section-basis.js";
import { Router } from "express";
import { handoffTaskSchema, type HandoffOrigin, type TaskHandoff } from "../shared/task-handoff.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { pool,rows,tx,parse } from "./db.js";
import { ApiError,requireRole,hash } from "./security.js";
import { validQuote, type Citation } from "../shared/evidence.js";
import { editableStatus } from "../shared/ai.js";
import { factOrigin,projectWriteSchema,projectProjection,projectDataSchema,commercialCalculation,analyzeTest,searchProjectEvidence,activeProjectRecords,projectConflicts,type Dependency,type ProjectRecord,type ProjectData } from "../shared/project.js";
import { parseWorkspaceResult, workspaceCanonical, workspaceCitation } from "../shared/workspace.js";

export async function projectRecords(id:string,edition:number,db:any=pool):Promise<ProjectRecord[]> {return (await rows("SELECT * FROM sp_project_records WHERE proposal_id=? AND edition=? ORDER BY created_at,id",[id,edition],db)).map(r=>({...r,data:parse(r.data),dependencies:parse(r.dependencies)}));}
export async function projectControl(p:any,db:any=pool){const [c]=await rows("SELECT * FROM sp_project_controls WHERE proposal_id=? AND edition=?",[p.id,p.edition],db);return c||{proposal_id:p.id,edition:p.edition,revision:0,finance_id:null,quality_id:null,legal_id:null};}
export async function projectSourceChanged(versionId:string,db:any){
  const impacted=await rows("SELECT id,proposal_id,edition FROM sp_project_records WHERE EXISTS (SELECT 1 FROM json_each(sp_project_records.data,'$.citations') AS citation WHERE json_extract(citation.value,'$.versionId')=?)",[versionId],db);
  const sections=await rows(`
    SELECT p.id AS proposal_id,p.edition,s.key AS section_index
    FROM sp_proposals p,json_each(p.body,'$.sections') s
    WHERE EXISTS (SELECT 1 FROM json_each(s.value,'$.citations') c WHERE json_extract(c.value,'$.versionId')=?)
    UNION
    SELECT p.id,p.edition,b.key
    FROM sp_proposals p,json_each(p.body,'$.sectionBases') b
    WHERE EXISTS (SELECT 1 FROM json_each(b.value,'$.documents') d WHERE d.value=?)
      OR EXISTS (
        SELECT 1 FROM json_each(b.value,'$.specs') s JOIN sp_product_specs ps ON ps.id=s.value
        JOIN json_each(ps.parameters) param WHERE json_extract(param.value,'$.citation.versionId')=?
      )`,[versionId,versionId,versionId],db);
  const groups=new Map<string,{proposalId:string;edition:number;ids:string[];chapters:Set<number>}>();
  const groupFor=(r:{proposal_id:string;edition:number})=>{
    const key=r.proposal_id+":"+r.edition;
    const group=groups.get(key)??{proposalId:r.proposal_id,edition:r.edition,ids:[],chapters:new Set<number>()};
    groups.set(key,group);
    return group;
  };
  for(const r of impacted)groupFor(r).ids.push(r.id);
  for(const r of sections)groupFor(r).chapters.add(Number(r.section_index));
  for(const g of groups.values()){
    await db.execute(`INSERT INTO sp_project_controls(proposal_id,edition,revision) VALUES (?,?,1)
      ON CONFLICT(proposal_id,edition) DO UPDATE SET revision=revision+1`,[g.proposalId,g.edition]);
    await db.execute("INSERT INTO sp_project_events(proposal_id,edition,type,payload) VALUES (?,?,'source_changed',?)",
      [g.proposalId,g.edition,JSON.stringify({versionId,affected:g.ids,chapters:[...g.chapters].sort((a,b)=>a-b),reason:"资料状态变化，请复核关联专业对象及方案"})]);
  }
}
export async function projectReviewer(req:any,p:any,db:any=pool){const c=await projectControl(p,db);return (req.user.roles.includes("finance")&&c.finance_id===req.user.id)||(req.user.roles.includes("quality")&&c.quality_id===req.user.id)||(req.user.roles.includes("legal")&&c.legal_id===req.user.id);}
function owner(req:any,p:any){requireRole(req,"engineer");if(req.user.id!==p.owner_id)throw new ApiError(403,"仅项目负责人可维护");if(!editableStatus(p.status))throw new ApiError(409,"当前版本只读，请撤回或开启新版");}
function privateFinance(req:any,p:any,c:any){return req.user.id===p.owner_id&&req.user.roles.includes("engineer") || req.user.id===c.finance_id&&req.user.roles.includes("finance");}
export async function projectCitations(data:ProjectData | {kind:"test_plan";citations:Citation[]},p:any,db:any=pool) {
  if(data.kind==="recommendation")for(const item of data.caseComparisons||[]){if(!data.citations.some(c=>c.versionId===item.sourceVersionId))throw new ApiError(422,"案例比较必须绑定相应原文引用");const [source]=await rows("SELECT kind FROM sp_documents d JOIN sp_document_versions v ON v.document_id=d.id WHERE v.id=?",[item.sourceVersionId],db);if(source?.kind!=="case")throw new ApiError(422,"案例比较必须使用案例类资料");}
  const sources:{id:string;kind:string}[]=[];
  for(const c of data.citations){
    const [s]=await rows("SELECT d.kind,v.status,v.expires_on,v.text_content,d.proposal_id FROM sp_document_versions v JOIN sp_documents d ON d.id=v.document_id WHERE v.id=?",[c.versionId],db);
    const date=s?.expires_on instanceof Date?s.expires_on.toISOString().slice(0,10):String(s?.expires_on||"").slice(0,10);
    if(!s||(s.proposal_id&&s.proposal_id!==p.id))throw new ApiError(422,"专业对象的引用资料不可访问");
    if(s.status==="withdrawn")throw new ApiError(422,"专业对象的引用资料已撤回，请复核并补充有效依据");
    if(s.status!=="published")throw new ApiError(422,"专业对象引用的资料尚未发布");
    if(date&&date<new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai"}).format(new Date()))throw new ApiError(422,"专业对象的引用资料已过期");
    if(!validQuote(s.text_content,c))throw new ApiError(422,"专业对象引用与当前资料版本原文不一致");
    sources.push({id:c.versionId,kind:s.kind});
  }
  return sources;
}

async function checkRecordSource(data:ProjectData,p:any,db:any) {
  const sources=await projectCitations(data,p,db);
  if(data.kind!=="fact" || !sources.length || data.origin==="observation" || data.origin==="expert")return;
  if(data.origin!==factOrigin(data.citations,sources))
    throw new ApiError(422,"事实来源与引用类别不符，请核对资料性质或拆分不同来源");
}
function refsFor(data:ProjectData){return data.kind==="test_plan"?[data.recommendationId]:data.kind==="test_run"?[data.planId]:data.kind==="conclusion"?[data.runId,data.recommendationId]:[];}
function verifyGraph(record:ProjectRecord,all:ProjectRecord[]){
  const byId=new Map([...all.filter(r=>r.id!==record.id),record].map(r=>[r.id,r]));
  const walk=(r:ProjectRecord,path:Set<string>)=>{if(path.has(r.id))throw new ApiError(422,"专业对象不能形成循环依赖");const next=new Set(path).add(r.id);for(const dep of r.dependencies){const found=byId.get(dep.id);if(!found||found.revision!==dep.revision||found.kind==="commercial"&&record.kind!=="commercial")throw new ApiError(409,"依赖不存在、已变更或属于内部底稿");walk(found,next);}};walk(record,new Set());
}
async function ensureControl(p:any,db:any){await db.execute("INSERT INTO sp_project_controls(proposal_id,edition) VALUES (?,?) ON CONFLICT(proposal_id,edition) DO NOTHING",[p.id,p.edition]);return projectControl(p,db);}

async function requireTaskAssignee(req:any,p:any,assigneeId:string,access:any,db:any){
  const [assignee]=await rows("SELECT id,active,roles FROM sp_users WHERE id=?",[assigneeId],db);
  if(!assignee?.active)throw new ApiError(422,"责任人未启用");
  try {
    await access({...req,user:{...assignee,roles:parse(assignee.roles)}},p.id,db);
  } catch(error) {
    if(!(error instanceof ApiError))throw error;
    throw new ApiError(422,"责任人须已有项目读取权限，请先配置项目分工");
  }
}

export async function createTaskHandoff(req:any,p:any,input:TaskHandoff,origin:HandoffOrigin,access:any,audit:any,db:any){
  const [old]=await rows(
    `SELECT json_extract(payload,'$.recordId') AS id FROM sp_project_events
     WHERE proposal_id=? AND edition=? AND type='task_handoff'
       AND json_extract(payload,'$.origin.kind')=? AND json_extract(payload,'$.origin.id')=?
       AND json_extract(payload,'$.origin.index') IS ?`,
    [p.id,p.edition,origin.kind,origin.id,"index" in origin ? origin.index : null],db,
  );
  if(old)return {id:old.id,created:false};
  await requireTaskAssignee(req,p,input.assigneeId,access,db);
  const data:ProjectData={kind:"task",label:input.label,description:input.description,assigneeId:input.assigneeId,dueOn:input.dueOn,done:false,completionNote:"",citations:[]};
  const record:ProjectRecord={id:randomUUID(),kind:"task",revision:1,status:"candidate",data,dependencies:[],created_by:req.user.id};
  await ensureControl(p,db);
  await db.execute("INSERT INTO sp_project_records(id,proposal_id,edition,kind,revision,data,dependencies,created_by) VALUES (?,?,?,?,?,?,?,?)",[record.id,p.id,p.edition,record.kind,record.revision,JSON.stringify(data),"[]",req.user.id]);
  await db.execute("INSERT INTO sp_project_versions(record_id,revision,snapshot,actor_id) VALUES (?,?,?,?)",[record.id,record.revision,JSON.stringify(record),req.user.id]);
  await db.execute("UPDATE sp_project_controls SET revision=revision+1 WHERE proposal_id=? AND edition=?",[p.id,p.edition]);
  await db.execute("INSERT INTO sp_project_events(proposal_id,edition,type,payload) VALUES (?,?,'task_handoff',?)",[p.id,p.edition,JSON.stringify({recordId:record.id,origin})]);
  await audit(db,req,"project.task_handoff",p.id,{id:record.id,origin,assigneeId:input.assigneeId});
  return {id:record.id,created:true};
}

export async function readTaskOrigins(proposalId:string,edition:number):Promise<Record<string,HandoffOrigin>>{
  const events=await rows("SELECT payload FROM sp_project_events WHERE proposal_id=? AND edition=? AND type='task_handoff'",[proposalId,edition]);
  return Object.fromEntries(events.map(event=>{const {recordId,origin}=parse(event.payload);return [recordId,origin];}));
}

async function readTaskReceipts(p:any,records:ProjectRecord[]){
  const events=await rows("SELECT payload FROM sp_project_events WHERE proposal_id=? AND edition=? AND type='task_receipt'",[p.id,p.edition]);
  const byId=new Map(records.map(record=>[record.id,record.data]));
  const receipts:Record<string,{citations:Citation[];unavailableReason?:string}>={};
  for(const event of events){
    const {recordId,citations}=parse(event.payload);
    const task=byId.get(recordId);
    if(task?.kind!=="task")continue;
    try{
      await projectCitations({...task,citations},p);
      receipts[recordId]={citations};
    }catch(error){
      if(!(error instanceof ApiError))throw error;
      receipts[recordId]={citations:[],unavailableReason:error.message};
    }
  }
  return receipts;
}
async function receipt(req:any,p:any,key:string,body:any,db:any){const requestHash=hash(JSON.stringify(body));const [r]=await rows("SELECT * FROM sp_project_receipts WHERE proposal_id=? AND request_id=?",[p.id,key],db);if(r){if(r.actor_id!==req.user.id||r.request_hash!==requestHash)throw new ApiError(409,"请求ID已用于不同内容");return {old:parse(r.result),requestHash};}return {old:null,requestHash};}
async function remember(req:any,p:any,key:string,requestHash:string,result:any,db:any){await db.execute("INSERT INTO sp_project_receipts(proposal_id,request_id,request_hash,actor_id,result) VALUES (?,?,?,?,?)",[p.id,key,requestHash,req.user.id,JSON.stringify(result)]);}
async function change(req:any,p:any,record:ProjectRecord,before:ProjectRecord[],type:string,db:any){
  const after=[...before.filter(r=>r.id!==record.id),record];const projection=projectProjection(after);
  const affected=projection.filter(r=>r.stale||r.blocked).map(r=>r.id);
  await db.execute("UPDATE sp_project_controls SET revision=revision+1 WHERE proposal_id=? AND edition=?",[p.id,p.edition]);
  await db.execute("INSERT INTO sp_project_events(proposal_id,edition,type,payload) VALUES (?,?,?,?)",[p.id,p.edition,type,JSON.stringify({recordId:record.id,kind:record.kind,affected,actorId:req.user.id,visibility:record.kind==="commercial"?"internal":"project"})]);
  // Public proposal content becomes a stale dependent as soon as a referenced business object changes.
  if(p.body?.projectDependencies?.some((d:any)=>d.id===record.id&&d.revision!==record.revision) || affected.some(id=>p.body?.projectDependencies?.some((d:any)=>d.id===id)))
    await db.execute("INSERT INTO sp_project_events(proposal_id,edition,type,payload) VALUES (?,?,'solution_review',?)",[p.id,p.edition,JSON.stringify({recordId:record.id,affected,reason:"已采用正文的专业依据发生变化，须准备新版或复核"})]);
}
export async function projectPublicContext(p:any,db:any=pool){const c=await projectControl(p,db),records=projectProjection(await projectRecords(p.id,p.edition,db));const visible=[];for(const r of records.filter(r=>r.kind!=="commercial")){try{await projectCitations(r.data,p,db);visible.push(r);}catch(e){if(!(e instanceof ApiError))throw e;visible.push({id:r.id,kind:r.kind,revision:r.revision,unavailable:true});}}return {revision:c.revision,records:visible};}

type Projection = ReturnType<typeof projectProjection>;

export async function checkSectionRecords(p:any,records:Projection,db:any=pool){
  const body=p.body;
  const referenced=new Set(Object.values(body.sectionBases??{}).flatMap((basis:any)=>basis.records.map((r:Dependency)=>r.id)));
  const unavailable=new Set<string>();
  for(const record of records){
    if(!referenced.has(record.id))continue;
    try{await projectCitations(record.data,p,db);}
    catch(error){
      if(!(error instanceof ApiError))throw error;
      unavailable.add(record.id);
    }
  }
  return sectionChanges(body,records.map(r=>({...r,unavailable:unavailable.has(r.id)})));
}

export function projectBlockers(records:Projection) {
  const issues:{code:string; message:string; view:"application"|"experiments"; recordId:string}[]=[];
  for (const {id,data,status} of records) {
    if (status==="rejected") continue;
    if (data.kind==="question" && data.blocking && !data.resolved)
      issues.push({code:"question",message:data.citations.length?"存在未解决的阻断问题，请填写答复及来源":data.question+" · 请填写答复及来源",view:"application",recordId:id});
    if (data.kind==="fact" && status==="confirmed" && data.origin==="mixed")
      issues.push({code:"origin",message:"请拆分混合来源事实或否决候选",view:"application",recordId:id});
  }
  for (const route of records) {
    if (route.data.kind!=="recommendation" || route.status==="rejected" || route.data.decision!=="selected" || !route.data.validationRequired) continue;
    const plans=records.filter(p=>p.data.kind==="test_plan" && p.data.recommendationId===route.id && p.status!=="rejected");
    const confirmed=records.filter(c=>c.data.kind==="conclusion" && c.data.recommendationId===route.id && c.status==="confirmed" && !c.stale);
    if (plans.some(p=>p.progress?.passed && confirmed.some(c=>c.data.kind==="conclusion" && p.progress!.runIds.includes(c.data.runId)))) continue;
    const plan=plans.find(p=>p.progress?.passed) ?? plans.find(p=>!p.stale) ?? plans[0];
    const progress=plan?.progress;
    const message=!progress ? "选定路线缺少验证计划" : progress.passed ? "验证达标，待独立技术确认结论"
      : "验证未通过，可比较 "+progress.comparable+"/"+progress.required+" 次，失败 "+progress.failed+" 次，请核对计划与记录";
    issues.push({code:"trial",message,view:plan?"experiments":"application",recordId:plan?.id??route.id});
  }
  return issues;
}

/** Checks the exact project content which is frozen into a new formal approval round. */
export async function projectApproval(p:any,db:any=pool,projected?:Projection){
  const c=await projectControl(p,db),records=projected ?? projectProjection(await projectRecords(p.id,p.edition,db));
  const changed=await checkSectionRecords(p,records,db);
  if(changed.length)throw new ApiError(422,changed.map(c=>c.reason).join("；"));
  const blocker=projectBlockers(records)[0];
  if(blocker)throw new ApiError(422,blocker.message);
  const commercial=records.filter(r=>r.kind==="commercial").at(-1);
  if(!commercial||commercial.data.kind!=="commercial")throw new ApiError(422,"请先保存内部商务底稿；纯技术成果也需声明费用及对外承诺范围");
  const d=commercial.data;
  if(commercial.stale||commercial.status==="rejected"||d.supplyCommitment===null||d.legalException===null)throw new ApiError(422,"商务依赖或供应/法务触发条件尚未核对");
  if(d.validUntil<new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai"}).format(new Date()))throw new ApiError(422,"商务条件已过期");
  const calc=commercialCalculation(d);
  if(d.specialExpense===null||(d.mode==="quote"&&(calc.netRevenue===null||Number(calc.netRevenue)<=0)))throw new ApiError(422,"报价或专项费用数据不完整，未知不能按0处理");
  const assignments:Record<string,string>={finance:c.finance_id};
  if(d.supplyCommitment)assignments.quality=c.quality_id;
  if(d.legalException)assignments.legal=c.legal_id;
  for(const [role,id]of Object.entries(assignments)){const [u]=id?await rows("SELECT active,roles FROM sp_users WHERE id=?",[id],db):[];if(!u?.active||!parse(u.roles).includes(role)||[p.owner_id,p.created_by,commercial.created_by].includes(id))throw new ApiError(422,`请分配独立且启用的${role}审核人，编制人不能自审`);}
  if(projectConflicts(records).length)throw new ApiError(422,"存在已确认应用事实的数值冲突，请先核对并修订或否决冲突事实");
  const activeIds=new Set(activeProjectRecords(records).map(r=>r.id));
  const relevant=records.filter(r=>activeIds.has(r.id));
  if(relevant.some(r=>r.data.kind==="value"&&r.data.equivalence==="confirmed"&&r.status!=="confirmed"))throw new ApiError(422,"效果等效的价值口径须先由独立技术人员确认");
  if(p.body.projectDependencies?.some((dep:any)=>!records.some(r=>r.id===dep.id&&r.revision===dep.revision&&!r.stale)))throw new ApiError(422,"正文引用的专业对象版本已变化，请准备并采用修订");
  for(const r of relevant){await checkRecordSource(r.data,p,db);if(r.stale)throw new ApiError(422,"存在依赖已变化的专业对象，请先复核");}
  for(const r of relevant.filter(r=>r.data.kind==="recommendation"&&r.data.decision==="selected")){
    if(r.blocked||r.status!=="confirmed")throw new ApiError(422,"选定路线尚未专业确认，或已被试验结论阻断");
    if(r.data.kind==="recommendation" && r.data.productId && r.data.specId && p.body.productSpecs?.[r.data.productId]!==r.data.specId)
      throw new ApiError(422,"选定路线参数版本不一致，请核对产品档案");
    if(r.data.kind==="recommendation"&&r.data.productId&&!p.body.productIds?.includes(r.data.productId))throw new ApiError(422,"选定产品须在方案编制中关联有效参数版本并完成确定性匹配");
    if(r.data.kind==="recommendation"&&!r.data.validationRequired){let technical=false;for(const c of r.data.citations){const [s]=await rows("SELECT d.kind FROM sp_document_versions v JOIN sp_documents d ON d.id=v.document_id WHERE v.id=?",[c.versionId],db);if(["tds","application"].includes(s?.kind))technical=true;}if(!technical)throw new ApiError(422,"免试验路线须有有效技术或应用依据，客户资料不能证明性能");}
  }
  const conclusions=[];
  for(const record of relevant) {
    const data=record.data;
    if(data.kind!=="conclusion" || record.status!=="confirmed") continue;
    const run=records.find(r=>r.id===data.runId)!.data as Extract<ProjectData,{kind:"test_run"}>;
    const plan=records.find(p=>p.id===run.planId)!;
    const progress=plan.progress!;
    if(!progress.passed || !progress.runIds.includes(data.runId))
      throw new ApiError(422,"已确认结论的验证计划未通过，请复核试验记录");
    const executions=[];
    for(const id of progress.runIds) {
      const result=records.find(r=>r.id===id)!;
      await projectCitations(result.data,p,db);
      executions.push({id,revision:result.revision,analysis:result.calculation});
    }
    conclusions.push({id:record.id,revision:record.revision,label:data.label,scope:data.scope,interpretation:data.interpretation,
      sampleBatch:run.sampleBatch,method:run.method,conditions:run.conditions,analysis:records.find(r=>r.id===data.runId)!.calculation,
      progress,executions});
  }
  return {assignments,snapshot:{revision:c.revision,commercialId:commercial.id,commercialRevision:commercial.revision,commercialHash:hash(JSON.stringify(commercial.data)),validUntil:d.validUntil,publicTerms:d.publicTerms,currency:d.currency,quote:d.mode==="quote"?{quantity:d.quantity,netUnitPrice:d.netUnitPrice,discount:d.discount,netRevenue:calc.netRevenue}:null,records:relevant.map(r=>({id:r.id,kind:r.kind,revision:r.revision,label:r.data.label,status:r.status})),conclusions,values:relevant.filter(r=>r.data.kind==="value").map(r=>({label:r.data.label,basis:(r.data as any).basis,period:(r.data as any).period,assumptions:(r.data as any).assumptions,calculation:r.calculation}))}};
}
export async function checkApprovedProject(snapshot:any,db:any=pool){
  if(!snapshot.projectSnapshot)return; // Historical approval rounds retain their original three-role contract.
  const c=await projectControl(snapshot,db);
  if(c.revision!==snapshot.projectSnapshot.revision)throw new ApiError(409,"批准依据的专业对象或商务条件已变化，暂停新的正式交付");
  if(snapshot.projectSnapshot.validUntil<new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai"}).format(new Date()))throw new ApiError(409,"批准商务条件已过期");
  for(const r of await projectRecords(snapshot.id,snapshot.edition,db))await projectCitations(r.data,snapshot,db);
}

export function projectRouter(access:any,audit:any,workspace:Pick<typeof import("./workspace.js"),"checkWorkspaceSources"|"workspaceProducts">){
  const router=Router();
  router.post("/proposals/:id/project/questions/:question/handoff",async(req,res)=>{
    const input=handoffTaskSchema.strict().parse(req.body);
    const result=await tx(async db=>{
      const p=await access(req,req.params.id,db);owner(req,p);
      if(p.edition!==input.expectedEdition)throw new ApiError(409,"方案版次已变化");
      const [question]=await rows("SELECT id,data,status FROM sp_project_records WHERE id=? AND proposal_id=? AND edition=? AND kind='question'",[req.params.question,p.id,p.edition],db);
      if(!question)throw new ApiError(404,"待确认问题不存在");
      const data=parse(question.data);
      if(data.resolved||question.status==="rejected")throw new ApiError(409,"该问题已办理");
      await projectCitations(data,p,db);
      return createTaskHandoff(req,p,input,{kind:"project-question",id:question.id},access,audit,db);
    });
    res.json(result);
  });
  router.post("/proposals/:id/project/import-workspace",async(req,res)=>{
    const b=z.object({requestId:z.string().uuid(),runId:z.string().uuid(),selection:z.array(z.string().regex(/^(fact|question|route):[0-9]+$/)).min(1).max(60).optional(),expectedEdition:z.number().int(),expectedProjectRevision:z.number().int()}).strict().parse(req.body);
    const result=await tx(async db=>{
      const p=await access(req,req.params.id,db);owner(req,p);if(p.edition!==b.expectedEdition)throw new ApiError(409,"方案版次变化");const replay=await receipt(req,p,b.requestId,b,db);if(replay.old)return replay.old;
      const c=await ensureControl(p,db);if(c.revision!==b.expectedProjectRevision)throw new ApiError(409,"专业对象已变化，请刷新");
      const [run]=await rows("SELECT * FROM sp_workspace_runs WHERE id=? AND proposal_id=?",[b.runId,p.id],db);if(!run||run.status!=="completed"||run.requested_by!==req.user.id)throw new ApiError(422,"没有可整理的本人已完成任务");
      const input=parse(run.input_snapshot);if(input.edition!==p.edition||input.revision!==p.revision||(input.projectRevision||0)!==c.revision)throw new ApiError(409,"任务基于旧修订，请重新生成");
      await workspace.checkWorkspaceSources(input,db);
      if(input.productContext && workspaceCanonical(await workspace.workspaceProducts(p,input.sources,db))!==workspaceCanonical(input.productContext))
        throw new ApiError(409,"产品档案或参数依据已变化，请重新运行");
      const read=(await rows("SELECT payload FROM sp_workspace_events WHERE run_id=? AND type='evidence_read'",[run.id],db)).map(e=>parse(e.payload));
      const candidate=parseWorkspaceResult(JSON.stringify(parse(run.result_json)),input,new Set(read.map(e=>e.versionId)),read);
      const old=await rows("SELECT id FROM sp_project_events WHERE proposal_id=? AND edition=? AND type='workspace_import' AND JSON_EXTRACT(payload,'$.runId')=?",[p.id,p.edition,run.id],db);if(old.length)throw new ApiError(409,"本轮任务已整理为专业对象，请维护已保存的候选");
      const values=new Map<string,{data:ProjectData;dependencies:Dependency[]}>();
      candidate.facts.forEach((f,i)=>values.set("fact:"+i,{dependencies:[],data:{
        kind:"fact",label:f.label,attributeKey:"",statement:f.text,value:null,unit:"",conditions:"",
        origin:factOrigin(f.citations,input.sources),sourceNote:"AI整理候选，须核对原文和资料性质",citations:f.citations,
      }}));
      candidate.questions.forEach((q,i)=>values.set("question:"+i,{dependencies:[],data:{
        kind:"question",label:q.question.slice(0,120),question:q.question,reason:q.reason||"待核实影响",
        blocking:q.priority==="blocking",answer:"",resolved:false,sourceNote:"",citations:[],
      }}));
      for(const [i,route] of (candidate.routes??[]).entries()){
        const {recordIds,...data}=route;
        const product=route.productId && [...input.productContext.selected,...input.productContext.discovered]
          .find(v=>v.productId===route.productId && v.evidenceAvailable!==false);
        const dependencies=recordIds.map(id=>({id,revision:input.projectContext.records.find((r:any)=>r.id===id).revision}));
        values.set("route:"+i,{dependencies,data:{...data,kind:"recommendation",specId:product?.specId,
          decision:"candidate",validationRequired:true,caseComparisons:[]}});
      }
      const selection=b.selection??[...values.keys()];
      if(!selection.length || new Set(selection).size!==selection.length || selection.some(key=>!values.has(key)))
        throw new ApiError(422,"请选择有效且不重复的候选");
      const ids=[];
      for(const key of selection){
        const {data,dependencies}=values.get(key)!;
        await projectCitations(data,p,db);
        const record:ProjectRecord={id:randomUUID(),kind:data.kind,revision:1,data:projectDataSchema.parse(data),dependencies,status:"candidate",created_by:req.user.id};
        ids.push(record.id);
        await db.execute("INSERT INTO sp_project_records(id,proposal_id,edition,kind,revision,data,dependencies,created_by) VALUES (?,?,?,?,1,?,?,?)",[record.id,p.id,p.edition,record.kind,JSON.stringify(record.data),JSON.stringify(record.dependencies),req.user.id]);await db.execute("INSERT INTO sp_project_versions(record_id,revision,snapshot,actor_id) VALUES (?,1,?,?)",[record.id,JSON.stringify(record),req.user.id]);}
      await db.execute("UPDATE sp_project_controls SET revision=revision+1 WHERE proposal_id=? AND edition=?",[p.id,p.edition]);await db.execute("INSERT INTO sp_project_events(proposal_id,edition,type,payload) VALUES (?,?,'workspace_import',?)",[p.id,p.edition,JSON.stringify({runId:run.id,ids,selection})]);const result={ids,revision:c.revision+1};await remember(req,p,b.requestId,replay.requestHash,result,db);await audit(db,req,"project.ai_candidates",p.id,{runId:run.id,count:ids.length});return result;
    });res.json(result);
  });
  router.post("/proposals/:id/project/plan-drafts",async(req,res)=>{
    const field=z.string().max(4000);
    const b=z.object({
      expectedEdition:z.number().int(),draftId:z.number().int().optional(),dependencies:z.array(z.uuid()).max(30),
      data:z.object({
        kind:z.literal("test_plan"),label:field,objective:field,recommendationId:z.union([z.uuid(),z.literal(""),z.null()]),
        sampleBatch:field,method:field,conditions:field,control:field,repeats:z.union([z.number().int(),z.literal("")]),
        criteria:z.array(z.object({key:field,label:field,unit:field,operator:z.enum(["gte","lte","eq"]),target:field.nullable()})).max(20),
        citations:z.array(workspaceCitation).max(12),
      }).strict()
    }).strict().parse(req.body);
    await tx(async db=>{
      const p=await access(req,req.params.id,db);
      owner(req,p);
      if(p.edition!==b.expectedEdition)throw new ApiError(409,"版次已变化");
      await projectCitations(b.data,p,db);
      if(b.draftId)await db.execute("UPDATE sp_project_events SET resolved=1 WHERE id=? AND proposal_id=? AND edition=? AND type='plan_draft'",[b.draftId,p.id,p.edition]);
      await db.execute("INSERT INTO sp_project_events(proposal_id,edition,type,payload) VALUES (?,?,'plan_draft',?)",
        [p.id,p.edition,JSON.stringify({data:b.data,dependencies:b.dependencies})]);
    });
    res.json({ok:true});
  });
  router.post("/proposals/:id/project/carry/:task",async(req,res)=>{
    const input=handoffTaskSchema.strict().parse(req.body);
    const result=await tx(async db=>{
      const p=await access(req,req.params.id,db);
      owner(req,p);
      if(input.expectedEdition!==p.edition)throw new ApiError(409,"方案版次已变化");
      const [old]=await rows("SELECT data FROM sp_project_records WHERE id=? AND proposal_id=? AND edition<? AND kind='task' AND status!='rejected'",
        [req.params.task,p.id,p.edition],db);
      if(!old || parse(old.data).done)throw new ApiError(422,"请从历史未完成事项中选择");
      await projectCitations(parse(old.data),p,db);
      return createTaskHandoff(req,p,input,{kind:"previous-task",id:req.params.task},access,audit,db);
    });
    res.json(result);
  });
  router.post("/proposals/:id/project/feedback",async(req,res)=>{
    const b=z.object({deliveryId:z.uuid(),recordId:z.uuid(),note:z.string().trim().min(1).max(2000)}).strict().parse(req.body);
    await tx(async db=>{
      const p=await access(req,req.params.id,db);
      if(req.user.id!==p.owner_id)throw new ApiError(403,"仅负责人可登记交付反馈");
      requireRole(req,"engineer");
      const [item]=await rows("SELECT a.edition,a.snapshot FROM sp_deliveries d JOIN sp_approval_requests a ON a.id=d.approval_id WHERE d.id=? AND d.proposal_id=?",[b.deliveryId,p.id],db);
      if(!item || !parse(item.snapshot).projectSnapshot?.records.some((r:any)=>r.id===b.recordId && ["recommendation","test_plan","test_run","conclusion"].includes(r.kind)))
        throw new ApiError(422,"反馈须关联该次交付的路线或试验");
      await db.execute("INSERT INTO sp_project_events(proposal_id,edition,type,payload) VALUES (?,?,'customer_feedback',?)",
        [p.id,item.edition,JSON.stringify({...b,actorId:req.user.id})]);
      await audit(db,req,"delivery.feedback",p.id,{recordId:b.recordId,deliveryId:b.deliveryId});
    });
    res.json({ok:true});
  });
  router.get("/proposals/:id/project",async(req,res)=>{
    const p=await access(req,req.params.id),c=await projectControl(p),all=projectProjection(await projectRecords(p.id,p.edition));
    const canFinance=privateFinance(req,p,c),records=[];
    for(const r of all.filter(r=>r.kind!=="commercial"||canFinance)){try{await projectCitations(r.data,p);records.push(r);}catch(e){if(!(e instanceof ApiError))throw e;records.push({...r,data:{kind:r.kind,label:"来源失效，内容已隐藏"},unavailable:true,unavailableReason:e.message,stale:true});}}
    const events=(await rows("SELECT * FROM sp_project_events WHERE proposal_id=? AND edition=? AND type NOT IN ('task_receipt','plan_draft') ORDER BY id DESC LIMIT 80",[p.id,p.edition])).map(e=>({...e,payload:parse(e.payload)})).filter(e=>canFinance||e.payload.visibility!=="internal");
    const taskOrigins=await readTaskOrigins(p.id,p.edition);
    const planDrafts=[];
    if(p.owner_id===req.user.id && editableStatus(p.status)){
      const drafts=await rows("SELECT id,payload FROM sp_project_events WHERE proposal_id=? AND edition=? AND type='plan_draft' AND resolved=0 ORDER BY id DESC",[p.id,p.edition]);
      for(const draft of drafts){
        const payload=parse(draft.payload);
        try{await projectCitations(payload.data,p);planDrafts.push({id:draft.id,...payload});}
        catch(error){if(!(error instanceof ApiError))throw error;}
      }
    }
    const downloads=await rows("SELECT DISTINCT request_id FROM sp_exports WHERE proposal_id=? AND format='docx'",[p.id]);
    const deliveries=await rows("SELECT d.*,a.edition,a.revision,a.snapshot FROM sp_deliveries d JOIN sp_approval_requests a ON a.id=d.approval_id WHERE d.proposal_id=? ORDER BY d.created_at DESC",[p.id]);
    const feedback=(await rows("SELECT payload FROM sp_project_events WHERE proposal_id=? AND type='customer_feedback' ORDER BY id",[p.id])).map(row=>parse(row.payload));
    for(const d of deliveries){
      const snapshot=parse(d.snapshot);
      delete d.snapshot;
      d.targets=(snapshot.projectSnapshot?.records??[]).filter((r:any)=>["recommendation","test_plan","test_run","conclusion"].includes(r.kind));
      d.feedback=feedback.filter(f=>f.deliveryId===d.id);
      const [invalid]=await rows("SELECT id FROM sp_document_versions WHERE id IN (SELECT json_extract(value,'$.id') FROM json_each(?)) AND (status!='published' OR expires_on<?) LIMIT 1",
        [JSON.stringify(snapshot.evidenceVersions??[]),new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai"}).format(new Date())]);
      const [changed]=await rows(`SELECT e.id FROM sp_project_events e
        JOIN json_each(e.payload,'$.affected') affected
        JOIN json_each(?) record ON record.value=affected.value
        WHERE e.proposal_id=? AND e.edition=? AND e.type='source_changed' AND e.created_at>=? LIMIT 1`,
        [JSON.stringify((snapshot.projectSnapshot?.records??[]).map((r:Dependency)=>r.id)),p.id,d.edition,d.created_at]);
      d.followUp=!!invalid||!!changed;
    }
    const outstanding=[];
    if(p.edition>1 && p.owner_id===req.user.id){
      const old=await rows(`SELECT id,edition,data FROM sp_project_records t WHERE proposal_id=? AND edition<? AND kind='task' AND status!='rejected'
        AND json_extract(data,'$.done')=0 AND NOT EXISTS (SELECT 1 FROM sp_project_events e WHERE e.proposal_id=t.proposal_id AND e.type='task_handoff'
        AND json_extract(payload,'$.origin.kind')='previous-task' AND json_extract(payload,'$.origin.id')=t.id)`,[p.id,p.edition]);
      for(const task of old){
        const data=parse(task.data);
        try{await projectCitations(data,p);outstanding.push({id:task.id,edition:task.edition,label:data.label,description:data.description});}
        catch(error){if(!(error instanceof ApiError))throw error;}
      }
    }
    res.json({edition:p.edition,revision:c.revision,control:c,records,conflicts:projectConflicts(records.filter((r:any)=>!r.unavailable) as ProjectRecord[]),events,taskOrigins,taskReceipts:await readTaskReceipts(p,all),editable:p.owner_id===req.user.id&&req.user.roles.includes("engineer")&&editableStatus(p.status),canFinance,planDrafts,deliveries,downloads:downloads.map(x=>x.request_id),outstanding});
  });
  router.put("/proposals/:id/project/reviewers",async(req,res)=>{
    const b=z.object({requestId:z.string().uuid(),expectedEdition:z.number().int(),expectedProjectRevision:z.number().int(),financeId:z.string().uuid(),qualityId:z.string().uuid().nullable(),legalId:z.string().uuid().nullable()}).strict().parse(req.body);
    const result=await tx(async db=>{const p=await access(req,req.params.id,db);owner(req,p);const r=await receipt(req,p,b.requestId,b,db);if(r.old)return r.old;const c=await ensureControl(p,db);if(c.revision!==b.expectedProjectRevision||p.edition!==b.expectedEdition)throw new ApiError(409,"项目已变化，请刷新");const selected=Object.entries({finance:b.financeId,quality:b.qualityId,legal:b.legalId}).filter(([,id])=>id);if(new Set(selected.map(([,id])=>id)).size!==selected.length)throw new ApiError(422,"各审核人须相互独立");for(const [role,id] of selected){const [u]=await rows("SELECT active,roles FROM sp_users WHERE id=?",[id],db);if(!u?.active||!parse(u.roles).includes(role)||[p.owner_id,p.created_by].includes(id!))throw new ApiError(422,"审核人资格或独立性不满足要求");}await db.execute("UPDATE sp_project_controls SET finance_id=?,quality_id=?,legal_id=?,revision=revision+1 WHERE proposal_id=? AND edition=?",[b.financeId,b.qualityId,b.legalId,p.id,p.edition]);const result={revision:c.revision+1};await remember(req,p,b.requestId,r.requestHash,result,db);await audit(db,req,"project.reviewers",p.id,{financeId:b.financeId,qualityId:b.qualityId,legalId:b.legalId});return result;});res.json(result);
  });
  router.post("/proposals/:id/project/records",async(req,res)=>{
    const b=projectWriteSchema.parse(req.body);
    const result=await tx(async db=>{
      const p=await access(req,req.params.id,db);owner(req,p);
      if(p.edition!==b.expectedEdition)throw new ApiError(409,"方案版次已变化");
      const replay=await receipt(req,p,b.requestId,b,db);if(replay.old)return replay.old;
      const c=await ensureControl(p,db);if(c.revision!==b.expectedProjectRevision)throw new ApiError(409,"项目对象已更新，本地输入保留，请重新核对");
      const all=await projectRecords(p.id,p.edition,db),old=all.find(r=>r.id===b.id);
      if(old?.kind==="conclusion"&&old.status==="confirmed")throw new ApiError(422,"已确认结论不可覆盖；请由技术人员明确否决后另建结论");
      if(b.data.kind==="commercial"&&!old&&all.some(r=>r.kind==="commercial"))throw new ApiError(422,"本版次已有商务底稿，请维护其修订，避免多个生效口径");
      if(old?.kind==="test_run"||old?.kind==="test_plan"&&all.some(r=>r.data.kind==="conclusion"&&r.status==="confirmed"&&(()=>{const run=all.find(x=>x.id===(r.data as any).runId);return run?.data.kind==="test_run"&&run.data.planId===old.id;})()))throw new ApiError(422,"原始结果或已用于确认结论的计划不可覆盖，请另建记录保留原始依据");
      const [collision]=old?[]:await rows("SELECT id FROM sp_project_records WHERE id=?",[b.id],db);
      if(collision||(!old&&b.expectedRevision!==0)||(old&&old.revision!==b.expectedRevision)||old&&old.kind!==b.data.kind)throw new ApiError(409,"对象范围、类型或修订不一致");
      await checkRecordSource(b.data,p,db);
      if(b.data.kind==="question"&&b.data.resolved&&(!b.data.answer.trim()||(!b.data.sourceNote.trim()&&!b.data.citations.length)))throw new ApiError(422,"解决问题须保留答复及来源");
      if(b.data.kind==="task"&&b.data.done&&!b.data.completionNote.trim())throw new ApiError(422,"完成待办须填写完成依据");
      if(b.data.kind==="task"&&b.data.assigneeId)await requireTaskAssignee(req,p,b.data.assigneeId,access,db);
      const dependencies=[...b.dependencies];for(const id of refsFor(b.data)){const r=all.find(r=>r.id===id);if(!r)throw new ApiError(422,"关联对象不存在或不属于当前版次");if(!dependencies.some(d=>d.id===id))dependencies.push({id,revision:r.revision});}
      if(new Set(dependencies.map(d=>d.id)).size!==dependencies.length)throw new ApiError(422,"依赖不能重复");
      if(b.data.kind==="test_plan"){const id=b.data.recommendationId;if(all.find(r=>r.id===id)?.kind!=="recommendation")throw new ApiError(422,"验证计划必须关联本项目推荐路线");}
      if(b.data.kind==="test_run"){const planId=b.data.planId;const plan=all.find(r=>r.id===planId);if(plan?.kind!=="test_plan"||plan.status!=="confirmed"||projectProjection(all).find(r=>r.id===plan.id)?.stale)throw new ApiError(422,"须先由技术人员确认有效验证计划，再登记结果");}
      if(b.data.kind==="conclusion"){const {runId,recommendationId}=b.data;const run=all.find(r=>r.id===runId),planId=run?.data.kind==="test_run"?run.data.planId:null,plan=all.find(r=>r.id===planId);if(plan?.data.kind!=="test_plan"||plan.data.recommendationId!==recommendationId)throw new ApiError(422,"结果与推荐路线不对应");}
      if(b.draftId && b.data.kind==="test_plan")
        await db.execute("UPDATE sp_project_events SET resolved=1 WHERE id=? AND proposal_id=? AND edition=? AND type='plan_draft'",[b.draftId,p.id,p.edition]);
      const record:ProjectRecord={id:b.id,revision:(old?.revision||0)+1,kind:b.data.kind,data:b.data,dependencies,status:"candidate",created_by:req.user.id,confirmed_by:null};verifyGraph(record,all);
      if(old)await db.execute("UPDATE sp_project_records SET revision=?,data=?,dependencies=?,status='candidate',confirmed_by=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",[record.revision,JSON.stringify(record.data),JSON.stringify(dependencies),record.id]);
      else await db.execute("INSERT INTO sp_project_records(id,proposal_id,edition,kind,revision,data,dependencies,created_by) VALUES (?,?,?,?,?,?,?,?)",[record.id,p.id,p.edition,record.kind,record.revision,JSON.stringify(record.data),JSON.stringify(dependencies),req.user.id]);
      await db.execute("INSERT INTO sp_project_versions(record_id,revision,snapshot,actor_id) VALUES (?,?,?,?)",[record.id,record.revision,JSON.stringify(record),req.user.id]);
      await change(req,p,record,all,"object_changed",db);const result={id:record.id,revision:record.revision,projectRevision:c.revision+1};await remember(req,p,b.requestId,replay.requestHash,result,db);await audit(db,req,"project.saved",p.id,{id:record.id,kind:record.kind,revision:record.revision});return result;
    });res.json(result);
  });
  router.post("/proposals/:id/project/records/:record/confirm",async(req,res)=>{
    const b=z.object({requestId:z.string().uuid(),expectedEdition:z.number().int(),expectedProjectRevision:z.number().int(),expectedRevision:z.number().int(),decision:z.enum(["confirmed","rejected"]),note:z.string().trim().min(4).max(2000)}).strict().parse(req.body);
    const result=await tx(async db=>{
      const p=await access(req,req.params.id,db);if(!editableStatus(p.status))throw new ApiError(409,"当前版本只读");if(p.edition!==b.expectedEdition)throw new ApiError(409,"方案版次变化");
      const replay=await receipt(req,p,b.requestId,b,db);if(replay.old)return replay.old;
      const c=await ensureControl(p,db),all=await projectRecords(p.id,p.edition,db),record=all.find(r=>r.id===req.params.record);
      if(!record)throw new ApiError(404,"对象不存在");if(c.revision!==b.expectedProjectRevision||record.revision!==b.expectedRevision)throw new ApiError(409,"对象已更新，请重新核对");
      if(["recommendation","test_plan","conclusion","value"].includes(record.kind)){requireRole(req,"chemist");if([p.owner_id,p.created_by,record.created_by].includes(req.user.id))throw new ApiError(403,"专业对象须独立技术确认");}else owner(req,p);
      if(b.decision==="confirmed")await checkRecordSource(record.data,p,db);
      else await projectCitations(record.data,p,db);
      const projection=projectProjection(all),projected=projection.find(r=>r.id===record.id)!;
      if(b.decision==="confirmed" && record.data.kind==="fact" && record.data.origin==="mixed")
        throw new ApiError(422,"请先拆分混合来源事实");
      if(b.decision==="confirmed" && record.data.kind==="conclusion"){
        const {runId}=record.data;
        const run=projection.find(r=>r.id===runId)!;
        if(run.data.kind==="test_run" && run.calculation && "outcome" in run.calculation && run.calculation.outcome==="pass"){
          const {planId}=run.data;
          const progress=projection.find(p=>p.id===planId)!.progress!;
          if(!progress.passed)throw new ApiError(422,"单次达标不能代替计划通过，可比较 "+progress.comparable+"/"+progress.required+" 次，失败 "+progress.failed+" 次");
        }
      }
      if(b.decision==="confirmed"&&(projected.stale||projected.blocked))throw new ApiError(422,"依赖失效或试验反证阻断，不能确认");
      if(record.kind==="commercial")throw new ApiError(422,"商务底稿通过正式财务节点复核");
      const next={...record,revision:record.revision+1,status:b.decision,confirmed_by:req.user.id};
      await db.execute("UPDATE sp_project_records SET status=?,revision=revision+1,confirmed_by=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",[b.decision,req.user.id,record.id]);await db.execute("INSERT INTO sp_project_versions(record_id,revision,snapshot,actor_id) VALUES (?,?,?,?)",[record.id,next.revision,JSON.stringify({...next,confirmationNote:b.note}),req.user.id]);
      await change(req,p,next,all,"object_confirmed",db);const result={revision:next.revision,projectRevision:c.revision+1};await remember(req,p,b.requestId,replay.requestHash,result,db);await audit(db,req,"project.confirmed",p.id,{id:record.id,decision:b.decision});return result;
    });res.json(result);
  });
  router.get("/proposals/:id/project/records/:record/history",async(req,res)=>{const p=await access(req,req.params.id),c=await projectControl(p);const all=await projectRecords(p.id,p.edition),r=all.find(r=>r.id===req.params.record);if(!r||r.kind==="commercial"&&!privateFinance(req,p,c))throw new ApiError(404,"对象不存在");const history=await rows("SELECT revision,snapshot,actor_id,created_at FROM sp_project_versions WHERE record_id=? ORDER BY revision DESC",[r.id]);const visible=[];for(const h of history){const snapshot=parse(h.snapshot);try{await projectCitations(snapshot.data,p);visible.push({...h,snapshot});}catch(e){if(!(e instanceof ApiError))throw e;visible.push({...h,snapshot:null,unavailable:true});}}res.json(visible);});
  router.post("/proposals/:id/project/records/:record/complete",async(req,res)=>{
    const b=z.object({requestId:z.string().uuid(),expectedEdition:z.number().int(),expectedRevision:z.number().int(),note:z.string().trim().min(4).max(2000),citations:z.array(workspaceCitation).max(12).optional()}).strict().parse(req.body);
    const result=await tx(async db=>{const p=await access(req,req.params.id,db);if(p.edition!==b.expectedEdition)throw new ApiError(409,"版次已改变");const replay=await receipt(req,p,b.requestId,b,db);if(replay.old)return replay.old;
      const all=await projectRecords(p.id,p.edition,db),r=all.find(r=>r.id===req.params.record);if(r?.data.kind!=="task")throw new ApiError(404,"待办不存在");if(r.data.assigneeId!==req.user.id&&p.owner_id!==req.user.id)throw new ApiError(403,"仅责任人或项目负责人可完成待办");if(r.revision!==b.expectedRevision)throw new ApiError(409,"待办已变化");
      if(r.data.done)throw new ApiError(409,"待办已完成");
      const frozen=!editableStatus(p.status);if(frozen){const approvals=await rows("SELECT snapshot FROM sp_approval_requests WHERE proposal_id=? AND edition=? AND status IN ('pending','approved')",[p.id,p.edition],db);if(approvals.some(a=>parse(a.snapshot).projectSnapshot?.records.some((x:any)=>x.id===r.id)))throw new ApiError(409,"此待办属于固定专业依据，须撤回或开启新版后处理");}
      const data={...r.data,done:true,completionNote:b.note};
      if(b.citations?.length){
        await projectCitations({...data,citations:b.citations},p,db);
        // A completion receipt can be filed after approval, independently of the approved evidence set.
        await db.execute("INSERT INTO sp_project_events(proposal_id,edition,type,payload) VALUES (?,?,'task_receipt',?)",[p.id,p.edition,JSON.stringify({recordId:r.id,citations:b.citations})]);
      }
      const next={...r,revision:r.revision+1,data,status:"confirmed",confirmed_by:req.user.id};await db.execute("UPDATE sp_project_records SET revision=?,data=?,status='confirmed',confirmed_by=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",[next.revision,JSON.stringify(next.data),req.user.id,r.id]);await db.execute("INSERT INTO sp_project_versions(record_id,revision,snapshot,actor_id) VALUES (?,?,?,?)",[r.id,next.revision,JSON.stringify(next),req.user.id]);if(!frozen)await change(req,p,next as ProjectRecord,all,"task_completed",db);else await db.execute("INSERT INTO sp_project_events(proposal_id,edition,type,payload) VALUES (?,?,'task_completed',?)",[p.id,p.edition,JSON.stringify({recordId:r.id})]);const result={revision:next.revision};await remember(req,p,b.requestId,replay.requestHash,result,db);await audit(db,req,"project.task_completed",p.id,{id:r.id});return result;
    });res.json(result);
  });
  router.post("/proposals/:id/project/events/:event/resolve",async(req,res)=>{const b=z.object({note:z.string().min(4).max(2000)}).parse(req.body);await tx(async db=>{const p=await access(req,req.params.id,db);owner(req,p);await db.execute("UPDATE sp_project_events SET resolved=TRUE WHERE id=? AND proposal_id=? AND edition=?",[req.params.event,p.id,p.edition]);await audit(db,req,"project.impact_acknowledged",p.id,{eventId:req.params.event,note:b.note});});res.json({ok:true});});
  router.post("/proposals/:id/project/evidence-search",async(req,res)=>{const p=await access(req,req.params.id);const b=z.object({query:z.string().max(200),versionIds:z.array(z.string().uuid()).max(30)}).parse(req.body);const sources=[];for(const id of new Set(b.versionIds)){const [s]=await rows("SELECT v.id,v.text_content AS text,v.status,v.expires_on,d.title,d.kind,d.proposal_id FROM sp_document_versions v JOIN sp_documents d ON d.id=v.document_id WHERE v.id=?",[id]);if(!s||s.status!=="published"||s.proposal_id&&s.proposal_id!==p.id)throw new ApiError(422,"来源不可用或超出项目范围");await projectCitations({kind:"fact",label:"检索",statement:"检索",value:null,unit:"",conditions:"",origin:"customer",sourceNote:"检索",citations:[{versionId:id,start:0,quote:s.text.slice(0,Math.min(4,s.text.length))}]} as ProjectData,p);sources.push(s);}res.json({matches:searchProjectEvidence(sources,b.query),coverage:sources.map(s=>({versionId:s.id,totalChars:s.text.length,searchedChars:s.text.length}))});});
  router.post("/proposals/:id/project/deliveries",async(req,res)=>{
    const b=z.object({requestId:z.string().uuid(),approvalId:z.string().uuid(),recipient:z.string().trim().min(1).max(240),channel:z.string().trim().min(1).max(100),deliveredAt:z.iso.datetime(),note:z.string().max(2000)}).strict().parse(req.body);
    const result=await tx(async db=>{const p=await access(req,req.params.id,db);requireRole(req,"engineer");if(p.owner_id!==req.user.id)throw new ApiError(403,"仅负责人可登记交付");const replay=await receipt(req,p,b.requestId,b,db);if(replay.old)return replay.old;const [a]=await rows("SELECT * FROM sp_approval_requests WHERE id=? AND proposal_id=? AND status='approved'",[b.approvalId,p.id],db);if(!a)throw new ApiError(422,"只能登记已批准成果");const snapshot=parse(a.snapshot);await checkApprovedProject(snapshot,db);const [artifact]=await rows("SELECT sha256 FROM sp_artifacts WHERE request_id=? AND format='docx'",[a.id],db);if(!artifact)throw new ApiError(422,"请先生成并下载批准版文件，再登记实际交付");const id=randomUUID();await db.execute("INSERT INTO sp_deliveries(id,proposal_id,approval_id,request_id,recipient,channel,delivered_at,artifact_hash,note,actor_id) VALUES (?,?,?,?,?,?,?,?,?,?)",[id,p.id,a.id,b.requestId,b.recipient,b.channel,new Date(b.deliveredAt).toISOString(),artifact.sha256,b.note,req.user.id]);await remember(req,p,b.requestId,replay.requestHash,{id},db);await audit(db,req,"delivery.recorded",p.id,{id,approvalId:a.id,hash:artifact.sha256});return {id};});res.json(result);
  });
  return router;
}
