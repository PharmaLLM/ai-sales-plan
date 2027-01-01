import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Api } from "./Knowledge";
import { roleLabels, statusLabels, type Role } from "../shared/workflow";
import { pdfPageRange, type Citation, type PdfPages } from "../shared/evidence";
import { tableCitationAddress } from "../shared/table-citation";
import type { ReviewHint } from "../shared/review-hints";
import type { ReviewSnapshot } from "../shared/proposal-review";
import { ProposalVersions, VersionChanges } from "./ProposalVersions";

export type ReviewRound = {
  id: string;
  edition: number;
  revision: number;
  note: string;
  steps: { id: string; role: Role; status: string; assignee_id: string; assignee_name: string;comment?:string;sectionIndex?:number }[];
};

export type ReviewFocus = {
  round: ReviewRound;
  mine?: string;
  previous?: ReviewRound;
  readPrevious: (id: string) => Promise<ReviewSnapshot>;
};

const evidenceStatus: Record<string, string> = { published: "已发布", draft: "草稿", withdrawn: "已撤回", expired: "已过期" };

export function EvidenceLinks({ citations, documents, onOpen }: {
  citations: Citation[];
  documents: { version_id: string; title: string; version: number; status: string; expires_on?: string | null }[];
  onOpen: (citation: Citation) => void;
}) {
  if (!citations.length) return null;
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
  return <div className="workspace-refs" aria-label="引用原文">
    {citations.map((citation, i) => {
      const doc = documents.find(d => d.version_id === citation.versionId);
      const status = doc?.status === "published" && doc.expires_on && doc.expires_on.slice(0, 10) < today ? "expired" : doc?.status;
      return <button key={i} onClick={() => onOpen(citation)}>
        {doc ? `${doc.title} · V${doc.version}` : "关联资料"} <span>查看原文 ↗</span>
        <small>{status ? evidenceStatus[status] : "当前目录不可见"}</small>
      </button>;
    })}
  </div>;
}

export function Modal({ title, onClose, children, wide = false, drawer = false }: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  wide?: boolean;
  drawer?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(<dialog ref={ref} className={`presentation-modal${drawer ? " source-drawer" : wide ? " wide" : ""}`} onCancel={onClose} aria-label={title}>
    <div className="modal-heading"><h2>{title}</h2><button autoFocus onClick={onClose} aria-label="关闭窗口">关闭 ×</button></div>
    <div className="modal-body">{children}</div>
  </dialog>, document.body);
}

export function ProposalVersionDialog({ open, onClose, ...props }: React.ComponentProps<typeof ProposalVersions> & {
  open: boolean;
  onClose: () => void;
}) {
  if (!open) return null;
  const { id, edition, revision } = props.proposal;
  return <Modal title="方案版本对照" onClose={onClose} wide>
    <ProposalVersions key={`${id}:${edition}:${revision}`} {...props} />
  </Modal>;
}

export function SourceDialog({ api, citation, onClose }: { api: Api; citation: any; onClose: () => void }) {
  const [doc, setDoc] = useState<any>(null), [error, setError] = useState("");
  const mark = useRef<HTMLElement>(null);
  useEffect(() => {
    let active = true;
    api(`/documents/${citation.versionId}`).then(d => { if (active) setDoc(d); }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [api, citation.versionId]);
  useEffect(() => { if (doc) mark.current?.scrollIntoView({ block: "center" }); }, [doc]);
  const valid = doc && doc.text_content.slice(citation.start, citation.start + citation.quote.length) === citation.quote;
  const pdf: PdfPages | null = doc?.pdf_pages ?? null;
  const pageRange = valid && pdf ? pdfPageRange(pdf, citation.start, citation.start + citation.quote.length) : null;
  const cells = valid && typeof doc.filename === "string"
    ? tableCitationAddress(doc.filename, doc.text_content, citation.start, citation.start + citation.quote.length)
    : [];
  const lastParsedPage = pdf?.ranges.at(-1)?.page;
  const labels: Record<string, string> = { published: "已发布", draft: "草稿", withdrawn: "已撤回" };
  return <Modal title="原文定位" onClose={onClose} drawer>
    {error && <p role="alert" className="error">{error}</p>}
    {!doc && !error && <p role="status">正在读取授权原文…</p>}
    {doc && <>
      <h2>{doc.title} · V{doc.version}</h2>
      <p><span className={`evidence-status ${doc.status}`}>{labels[doc.status] || doc.status}</span> · 字符位置 {citation.start}—{citation.start + citation.quote.length}</p>
      {pageRange && <p><strong>PDF 第{pageRange.first}{pageRange.first !== pageRange.last && `–${pageRange.last}`}页</strong></p>}
      {cells.length > 0 && <p><strong>表格位置：</strong>{cells.map(({ sheet, first, last }) =>
        `${sheet} · ${first}${first === last ? "" : `–${last}`}`).join("；")}</p>}
      {pdf && lastParsedPage && lastParsedPage < pdf.total && <p className="hint">PDF 共 {pdf.total} 页，第 {lastParsedPage + 1}{lastParsedPage + 1 !== pdf.total && `–${pdf.total}`} 页未解析。</p>}
      {doc.expires_on && <p>有效期至 {String(doc.expires_on).slice(0, 10)}</p>}
      {!valid && <p className="error">引用与此版本原文不一致，请重新核对。下方展示完整原文。</p>}
      <pre className="located-source">{valid ? <>{doc.text_content.slice(0, citation.start)}<mark ref={mark}>{citation.quote}</mark>{doc.text_content.slice(citation.start + citation.quote.length)}</> : doc.text_content}</pre>
      <small>版本指纹 {doc.sha256}</small>
    </>}
  </Modal>;
}

export function ReadText({ text }: { text: string }) {
  return <div className="read-text">{(text || "").split(/\r?\n/).filter(Boolean).map((line, i) => /^#{1,3} /.test(line)
    ? <h3 key={i}>{line.replace(/^#{1,3} /, "")}</h3> : <p key={i}>{line}</p>)}</div>;
}

const reviewHintMessages: Record<ReviewHint["kind"], string> = {
  commitment: "核对承诺依据及适用条件。检查牌号、工况、试验或测算口径。",
  conditional: "这句带有假设或待验证条件。核对限制是否足以约束承诺。",
  approval: "当前版次尚未批准。请核对正文是否误写了办理状态。",
};

export function ReviewHints({ hints, chapter, onNavigate }: {
  hints?: ReviewHint[];
  chapter?: string;
  onNavigate?: () => void;
}) {
  if (!hints?.length) return null;
  return <details className="review-hints" open>
    <summary>{chapter && `${chapter} · `}正文审阅提示（{hints.length}）</summary>
    {hints.map(hint => <div key={`${hint.kind}:${hint.text}`}>
      <blockquote>{hint.text}</blockquote>
      <p>{reviewHintMessages[hint.kind]}</p>
    </div>)}
    {onNavigate && <button type="button" onClick={onNavigate}>前往核对章节 →</button>}
  </details>;
}

export function ApprovalProgress({ proposal }: { proposal: any }) {
  const request = proposal.requests?.[0];
  const approved = request?.status === "approved";
  const active = request?.status === "pending";
  const labels: Record<string, string> = { waiting: "等待前序", pending: "待审核", approved: "已通过", changes_requested: "退回修改", rejected: "已驳回", closed: "已关闭" };
  return <section className="approval-progress" aria-label="审批流程">
    <div className="section-heading"><h2>审批进度</h2><span>{request ? `最近送审 V${request.edition}.${request.revision}` : "尚未送审"}</span></div>
    <div className="approval-track">
      <div className="approval-parallel"><small>专业审核 · 并行办理</small><div className="parallel-cards">{(["chemist", "compliance",...(["quality","legal"] as Role[]).filter(role=>request?.steps.some((s:any)=>s.role===role))] as Role[]).map(role => {
        const step = request?.steps.find((s: any) => s.role === role);
        return <div key={role} className={`approval-card ${step?.status || "waiting"}`}><strong>{roleLabels[role]}</strong><span>{step?.assignee_name || "送审时分配"}</span><b>{step ? labels[step.status] : "未开始"}</b>{step?.decided_at && <small>{new Date(step.decided_at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}</small>}{step?.comment && <p>{step.comment}</p>}</div>;
      })}</div></div>
      <span className="flow-arrow" aria-hidden="true">→</span>
      {request?.steps.some((s:any)=>s.role==="finance")&&<><div className={`approval-card ${request.steps.find((s:any)=>s.role==="finance").status}`}><strong>独立财务复核</strong><span>{request.steps.find((s:any)=>s.role==="finance").assignee_name}</span><b>{labels[request.steps.find((s:any)=>s.role==="finance").status]}</b></div><span className="flow-arrow" aria-hidden="true">→</span></>}
      {(() => { const step = request?.steps.find((s: any) => s.role === "leader"); return <div className={`approval-card ${step?.status || "waiting"}`}><strong>领导终审</strong><span>{step?.assignee_name || "送审时分配"}</span><b>{step ? labels[step.status] : "等待专业审核"}</b>{step?.decided_at && <small>{new Date(step.decided_at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}</small>}{step?.comment && <p>{step.comment}</p>}</div>; })()}
      <span className="flow-arrow" aria-hidden="true">→</span><div className={`approval-card ${approved ? "approved" : "waiting"}`}><strong>批准交付</strong><b>{approved ? "已批准，可核对成果" : active ? "审核办理中" : statusLabels[proposal.status] || "待批准"}</b><small>固定快照 · 留存原文件</small></div>
    </div>
  </section>;
}

export function PrecheckSummary({ precheck, dirty, onNavigate, onRecord }: { onRecord:(target:{view:"application"|"experiments";recordId:string})=>void; precheck: any; dirty: boolean; onNavigate: (target: string) => void }) {
  const issues: string[] = precheck?.issues || [];
  const chapters: { sectionIndex: number; title: string; hints: ReviewHint[] }[] = precheck?.chapterHints || [];
  return <section className="precheck-summary" aria-label="送审预检摘要"><div className="section-heading"><h2>送审准备</h2><span className={dirty || issues.length ? "status-warning" : "status-success"}>{dirty ? "修改尚未核对" : !precheck ? "正在核对" : issues.length ? `${issues.length} 项待处理` : "预检通过"}</span></div>
    {dirty ? <p>请先保存修改，再检查当前版本。下方结果属于此前保存的版本。</p> : <p>{issues.length ? "先处理阻断项，再提交专业审核。" : "结构与引用检查通过，技术结论仍需专业审核。"}</p>}
    {!!issues.length && <ul>{issues.map((issue, i) => {
      const blocker=precheck.blockers?.[i];
      if(blocker)return <li key={i}><span>{issue}</span><button onClick={()=>onRecord(blocker)}>前往处理 →</button></li>;
      const chapter = issue.match(/第(\d+)章/);
      const target = precheck.targets?.[issue]?.anchor || (chapter ? `section-${Number(chapter[1]) - 1}` : /风险|补证/.test(issue) ? "risk-editor" : /需求来源/.test(issue) ? "requirement-intake" : /产品|参数|阈值|匹配|关键需求|典型|保证|工况|单位/.test(issue) ? "matching-editor" : /客户需求/.test(issue) ? "requirements" : "review-controls");
      return <li key={i}><span>{issue}</span><button onClick={() => onNavigate(target)}>前往处理 →</button></li>;
    })}</ul>}
    {chapters.map(chapter => <ReviewHints key={chapter.sectionIndex} hints={chapter.hints}
      chapter={`第${chapter.sectionIndex + 1}章 ${chapter.title}`} onNavigate={() => onNavigate(`section-${chapter.sectionIndex}`)} />)}
  </section>;
}

export function ProposalReader({ snapshot, api, onClose, historical = false, frozen = false, dirty = false, review, productNames = {} }: {
  snapshot: any; api: Api; onClose: () => void; historical?: boolean; frozen?: boolean; dirty?: boolean;
  review?: ReviewFocus; productNames?: Readonly<Record<string, string>>;
}) {
  const [citation, setCitation] = useState<any>(null);
  const body = snapshot.body || snapshot;
  const sections = (body.sections || []).map((s: any, i: number) => ({ ...s, index: i })).filter((s: any) => s.enabled !== false && (s.required !== false || s.content?.trim()));
  const products = snapshot.matchingSnapshot?.products || [];
  return <Modal title={frozen ? "固定送审快照" : historical ? "历史版本阅读" : "方案阅读预览"} onClose={onClose} wide>
    <article className="proposal-reader">
      <div className={review ? "reader-cover review-cover" : "reader-cover"}><small>{frozen ? "送审时固定的内容" : historical ? "历史留存快照" : dirty ? "当前未保存草稿预览" : "当前已保存方案"}</small><h1>{snapshot.title || "应用方案"}</h1><p>{snapshot.code} · V{snapshot.edition}.{snapshot.revision}{!frozen && ` · ${statusLabels[snapshot.status] || "历史修订"}`}</p><p>{snapshot.scene}</p></div>
      {review && <ApprovalBrief review={review} snapshot={snapshot} productNames={productNames} onCitation={setCitation}/>}
      {frozen && <section><h2>对客金额与条件核对</h2>
        {snapshot.publicQuote&&<p>{snapshot.publicCurrency} · 数量 {snapshot.publicQuote.quantity} · 净单价 {snapshot.publicQuote.netUnitPrice} · 折让 {snapshot.publicQuote.discount} · 净收入 {snapshot.publicQuote.netRevenue}</p>}
        {snapshot.validUntil&&<p>有效期至 {snapshot.validUntil}</p>}
        {snapshot.publicValues?.map((v:any,i:number)=><p key={i}>{v.label} · {v.basis} · {v.period} · {v.assumptions} · 基线 {v.calculation.baseline??"未知"} · 候选 {v.calculation.candidate??"未知"} · 条件差额 {v.calculation.difference??"未知"} {v.calculation.currency} · {v.calculation.claim}</p>)}
      </section>}
      <nav className="reader-nav" aria-label="阅读目录" onClick={event => {
        const link = (event.target as HTMLElement).closest("a");
        if (!link) return;
        event.preventDefault();
        document.getElementById(link.hash.slice(1))?.scrollIntoView({ block: "start" });
      }}><a href="#read-requirements">客户需求</a>{sections.map((s: any) => <a key={s.index} href={`#read-section-${s.index}`}>{s.index + 1}. {s.title}</a>)}</nav>
      <section id="read-requirements"><h2>客户需求与产品匹配</h2><ReadText text={body.requirements}/>{products.map((p: any) => <div key={p.code}><h3>{p.code} · {p.name}</h3><div className="table-wrap"><table><thead><tr><th>需求</th><th>客户阈值</th><th>产品范围</th><th>判断及原因</th></tr></thead><tbody>{p.results.map((r: any, i: number) => <tr key={i}><td>{r.label}</td><td>{r.requirement}</td><td>{r.actual}</td><td>{({ match: "满足", mismatch: "不满足", validation: "待验证", unknown: "无法判定" } as any)[r.status]}<small>{r.reason}</small></td></tr>)}</tbody></table></div></div>)}</section>
      {sections.map((s: any) => <section key={s.index} id={`read-section-${s.index}`}><h2><span className="number">{s.index + 1}</span>{s.title}</h2>{s.content ? <ReadText text={s.content}/> : <p className="hint">本章尚待编制。</p>}{s.evidence && <div className="reader-evidence"><strong>适用条件与待补证说明</strong><ReadText text={s.evidence}/></div>}{s.citations?.map((c: any, i: number) => <div key={i} className="reader-citation"><blockquote>{c.quote}</blockquote><button onClick={() => setCitation(c)}>定位原文 ↗</button></div>)}</section>)}
      {!review && frozen && !!snapshot.confirmedConclusions?.length && <section><h2>确认的试验结论</h2>{snapshot.confirmedConclusions.map((item: any) => <div key={item.id}><h3>{item.label}</h3><p>{item.interpretation} · {item.scope}</p>{item.verification && <ReadText text={item.verification}/>}</div>)}</section>}
      {!review && frozen && snapshot.publicTerms && <section><h2>对客商务条件</h2><ReadText text={snapshot.publicTerms}/></section>}
      {!!snapshot.requests?.length && <ApprovalProgress proposal={snapshot}/>}
      {historical && <p className="hint">历史正文来自固定快照；打开原文时仍按当前权限及资料状态核对。</p>}
    </article>
    {citation && <SourceDialog api={api} citation={citation} onClose={() => setCitation(null)}/>}
  </Modal>;
}

function ApprovalBrief({ review, snapshot, productNames, onCitation }: {
  review: ReviewFocus;
  snapshot: ReviewSnapshot;
  productNames: Readonly<Record<string, string>>;
  onCitation: (citation: Citation) => void;
}) {
  const [prior, setPrior] = useState<ReviewSnapshot>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const myStep = review.round.steps.find(step => step.id === review.mine);
  const previous = review.previous;
  const order: Role[] = ["chemist", "compliance", "quality", "legal", "finance", "leader"];
  const steps = [...review.round.steps].sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role));
  const labels: Record<string, string> = { waiting: "等待前序", pending: "待审核", approved: "已通过", changes_requested: "退回修改", rejected: "已驳回", closed: "已关闭" };

  async function compare(id: string) {
    setError("");
    setBusy(true);
    try {
      setPrior(await review.readPrevious(id));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <section className="approval-brief" aria-label="本轮审核重点">
    <h2>本轮审核重点</h2>
    {myStep && <p><strong>{roleLabels[myStep.role]} · {labels[myStep.status]}</strong></p>}
    {myStep&&<p>{({chemist:"核对试验判据、反证和适用范围",compliance:"核对原文有效性、安全说明和披露范围",quality:"核对供应承诺和质量条件",legal:"核对例外条款和承诺边界",finance:"复算金额、费用和有效期",leader:"核对最终对客承诺与未覆盖事项"} as Partial<Record<Role,string>>)[myStep.role]}</p>}
    <ReadText text={review.round.note}/>
    {previous?.steps.filter(s=>["changes_requested","rejected"].includes(s.status)).map(step=>
      <p key={step.id} className="notice">上轮待复核 · {step.sectionIndex!=null?"第"+(step.sectionIndex+1)+"章":"整份方案"} · {step.comment}</p>)}
    <h3>本轮变更</h3>
    {previous ? <>
      {!prior && <button type="button" disabled={busy} onClick={() => void compare(previous.id)}>
        {busy ? "读取上轮快照中…" : `对照上轮送审 V${previous.edition}.${previous.revision}`}
      </button>}
      {error && <p role="alert" className="error">{error}</p>}
      {prior && <VersionChanges before={prior} after={snapshot} productNames={productNames} onOpenCitation={onCitation}/>}
    </> : <p>暂无本人可对照的上一轮送审快照。</p>}
    <ul className="approval-brief-steps" aria-label="审核节点">{steps.map(step => <li key={step.id}>
      <strong>{roleLabels[step.role]}</strong><span>{step.assignee_name} · {labels[step.status]}</span>
    </li>)}</ul>
    {snapshot.confirmedConclusions?.length ? <div>
      <h3>已确认试验结论及适用范围</h3>
      <ul>{snapshot.confirmedConclusions.map(item => <li key={item.id}><strong>{item.label}</strong><p>{item.interpretation} · {item.scope}</p>{item.verification && <ReadText text={item.verification}/>}</li>)}</ul>
    </div> : null}
    {snapshot.publicTerms && <div><h3>对客商务条件</h3><ReadText text={snapshot.publicTerms}/></div>}
  </section>;
}
