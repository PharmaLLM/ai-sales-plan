import React, { useState } from "react";
import { Link, useLocation } from "react-router";
import { roleLabels, statusLabels, type Role } from "../../shared/workflow";
import { AiPanel } from "../AiPanel";
import { CitationPicker, Knowledge, type Api } from "../Knowledge";
import { Artifacts, MatchingEditor } from "../Matching";
import { RequirementIntake, Risks, TemplateApply } from "../Operations";
import { ApprovalProgress, PrecheckSummary, ProposalReader, ProposalVersionDialog } from "../Presentation";
import { EditorAnchor } from "../app/EditorAnchor";
import { approvalPath, editorPath, workspacePath } from "../app/routes";

type Reader = Pick<React.ComponentProps<typeof ProposalReader>, "snapshot" | "historical" | "frozen" | "dirty" | "review">;
type Precheck = {
  issues: string[];
  reviewNodes?: {role:Role;reason:string;assignee?:string}[];
  targets?:Record<string,{code:string;anchor:string}>;
  assignment?: { revision: number } & Partial<Record<`${Role}_id`, string | null>>;
};

type Props = {
  api: Api;
  current: any;
  precheck: Precheck | null;
  user: { id: string; roles: Role[] };
  users: any[];
  products: any[];
  busy: boolean;
  dirty: boolean;
  anchor?: string;
  jobId?: string;
  approvalReader?: Reader;
  approvalOpen: boolean;
  onApprovalClose: () => void;
  onNavigate: (path: string) => Promise<void>;
  onDirty: (dirty: boolean) => void;
  onSaved: () => Promise<void>;
  setPrecheck: (precheck: any) => void;
  setNotice: (notice: string) => void;
  run: (action: () => Promise<void>) => Promise<void>;
  submitForm: (event: React.FormEvent<HTMLFormElement>, action: (values: any) => Promise<void>) => void;
};

export function ProposalEditor({
  api, current, precheck, user, users, products, busy, dirty, anchor, jobId, approvalReader, approvalOpen,
  onApprovalClose, onNavigate, onDirty: setDirty, onSaved, setPrecheck, setNotice, run, submitForm,
}: Props) {
  const { key: locationKey } = useLocation();
  const [reviewed,setReviewed]=useState<number[]>([]);
  const [assignees,setAssignees]=useState<Record<string,string>>({});
  const [editedBody, setDraft] = useState<any>();
  const [preview, setReader] = useState<Reader>();
  const [showSources, setShowSources] = useState(false);
  const [showVersions, setShowVersions] = useState(false);
  const draft = editedBody ?? current.body;
  const reader = approvalOpen ? approvalReader : preview;
  const closeReader = () => approvalOpen ? onApprovalClose() : setReader(undefined);
  const has = (role: Role) => user.roles.includes(role);
  const productNames = Object.fromEntries(products.map(product => [product.id, product.name]));
  const canEdit = has("engineer") && current.owner_id === user.id &&
    ["DRAFT", "CHANGES_REQUESTED", "REJECTED"].includes(current.status);
  const blockedChapters = new Set(precheck?.issues.flatMap(issue => {
    const chapter = issue.match(/第(\d+)章/);
    return chapter ? [Number(chapter[1]) - 1] : [];
  }));

  const saveAndReturn = async () => {
    await onSaved();
    await onNavigate(workspacePath(current.id));
  };
  const mutate = async (action: string, body?: unknown) => {
    await api(`/proposals/${current.id}/${action}`, "POST", body);
    setDirty(false);
    await saveAndReturn();
    setNotice("操作已完成");
  };

  return (
    <>
      <EditorAnchor key={locationKey} anchor={reader ? undefined : anchor} />
      <div className="heading">
        <div>
          <small>
            {current.code} · V{current.edition}.{current.revision}
          </small>
          <h1>{current.title}</h1>
          <p>
            {current.scene}{" "}
            <span className={"badge " + current.status}>
              {statusLabels[current.status]}
            </span>
          </p>
        </div>
        <div className="actions">
          <button disabled={busy || dirty} onClick={() => void onNavigate(workspacePath(current.id))}>AI工作空间 →</button>
          {current.versions.length > 0 && <button disabled={busy} onClick={() => setShowVersions(true)}>版本对照</button>}
          <button className="primary" disabled={busy} onClick={() => void run(async () => {
            const matchingSnapshot = dirty ? undefined : await api(`/proposals/${current.id}/matching`);
            setReader({ snapshot: { ...current, body: structuredClone(draft), matchingSnapshot }, dirty });
          })}>阅读预览 ↗</button>
          {canEdit && (
            <button
              className="primary"
              disabled={busy || !dirty}
              onClick={() =>
                void run(async () => {
                  await api("/proposals/" + current.id, "PUT", {
                    expectedRevision: current.revision,
                    body: draft, reviewed,
                  });
                  setReviewed([]);
                  setDraft(undefined);
                  setDirty(false);
                  await onSaved();
                  setNotice("正文已保存");
                })
              }
            >
              保存修改
            </button>
          )}
          {current.status === "IN_REVIEW" &&
            current.owner_id === user.id &&
            has("engineer") && (
              <button
                disabled={busy}
                onClick={() => void run(() => mutate("withdraw"))}
              >
                撤回修改
              </button>
            )}
          {current.status === "APPROVED" &&
            current.owner_id === user.id &&
            has("engineer") && (
              <button
                disabled={busy}
                onClick={() => void run(() => mutate("new-version"))}
              >
                开启新版本
              </button>
            )}
          {current.requests.some((r: any) => r.status === "approved") &&
            ((current.owner_id === user.id && has("engineer")) ||
              has("leader")) && (
              <Link className="button" to={editorPath(current.id, { anchor: "artifacts", jobId: jobId })}>
                查看批准成果
              </Link>
            )}
        </div>
      </div>
      <ApprovalProgress proposal={current} />
      <PrecheckSummary precheck={precheck} dirty={dirty} onRecord={target=>void onNavigate(workspacePath(current.id,target))} onNavigate={anchor =>
        void onNavigate(editorPath(current.id, { anchor, jobId }))} />
      {reader && <ProposalReader api={api} snapshot={reader.snapshot} historical={reader.historical} frozen={reader.frozen} dirty={reader.dirty} review={reader.review} productNames={productNames} onClose={closeReader} />}
      <ProposalVersionDialog open={showVersions} onClose={() => setShowVersions(false)}
        api={api} proposal={current} productNames={productNames} />
      <button onClick={() => setShowSources(!showSources)}>
        {showSources ? "收起方案资料" : "管理方案资料"}
      </button>
      {showSources && (
        <Knowledge api={api} user={user} proposalId={current.id} />
      )}
      <div className="workspace">
        <nav className="outline">
          <h3>方案大纲</h3>
          <Link to={editorPath(current.id, { anchor: "requirements", jobId: jobId })}>需求与产品</Link>

          {draft.sections.map((s: any, i: number) => (
            <Link key={i} to={editorPath(current.id, { anchor: "section-" + i, jobId })}>
              {String(i + 1).padStart(2, "0")} {s.title}
              <small className="outline-meta">
                {s.enabled === false ? "已停用" : s.required === false ? "可选" : "必填"} · {s.citations?.length ?? 0} 条引用
                {blockedChapters.has(i) && <span className="status-danger">{dirty ? "已保存版有阻断" : "预检阻断"}</span>}
              </small>
            </Link>
          ))}
          <p className="hint">
            每章保留引用依据。专业审核通过后，仍需领导终审。
          </p>
        </nav>
        <div className="document">
          <TemplateApply
            api={api}
            proposal={current}
            disabled={!canEdit || dirty}
            onChanged={async () => {
              await saveAndReturn();
            }}
          />
          <section id="requirements" tabIndex={-1}>
            <h2>需求与产品</h2>
            <label>
              已确认的客户需求
              <textarea
                disabled={!canEdit}
                value={draft.requirements}
                rows={5}
                placeholder="记录目标、约束、单位、基材及工况，并注明来源。"
                onChange={(e) => {
                  setDraft({ ...draft, requirements: e.target.value });
                  setDirty(true);
                }}
              />
            </label>
            <label>
              关联产品
              <select
                multiple
                disabled={!canEdit}
                value={draft.productIds}
                onChange={(e) => {
                  setDraft({
                    ...draft,
                    productIds: Array.from(
                      e.target.selectedOptions,
                    ).map((o) => o.value),
                  });
                  setDirty(true);
                }}
              >
                {products
                  .filter((p) => p.active)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} · {p.name}
                    </option>
                  ))}
              </select>
            </label>
          </section>
          <RequirementIntake
            api={api}
            proposal={current}
            disabled={!canEdit || dirty}
            onChanged={async () => {
              await saveAndReturn();
            }}
          />
          <Risks
            api={api}
            proposal={current}
            user={user}
            users={users}
            disabled={dirty}
            onChanged={async () => {
              await saveAndReturn();
            }}
          />
          <MatchingEditor
            api={api}
            proposal={current}
            body={draft}
            products={products}
            disabled={!canEdit}
            dirty={dirty}
            onChange={(body) => {
              setDraft(body);
              setDirty(true);
            }}
          />
          {draft.sections.map((s: any, i: number) => (
            <section key={i} id={"section-" + i} tabIndex={-1}>
              <h2>
                <span className="number">{i + 1}</span>
                {s.title}{" "}
                {s.enabled === false
                  ? "（停用）"
                  : s.required === false
                    ? "（可选）"
                    : ""}
              </h2>
              {current.body.sectionBases?.[i]&&<details>
                <summary>本章依据 · {current.body.sectionBases[i].records.length} 个专业对象 · {Object.keys(current.body.sectionBases[i].specs).length} 个参数版本</summary>
                {current.body.sectionBases[i].records.map((r:any)=><p key={r.id}>{r.id} · r{r.revision}</p>)}
                {Object.entries(current.body.sectionBases[i].specs).map(([id,spec])=><p key={id}>{productNames[id]||id} · {String(spec)}</p>)}
              </details>}
              {canEdit&&precheck?.issues.some(issue=>precheck.targets?.[issue]?.code==="basis"&&precheck.targets[issue].anchor==="section-"+i)&&
                <label className="workspace-check"><input type="checkbox" checked={reviewed.includes(i)}
                  onChange={e=>{setReviewed(e.target.checked?[...reviewed,i]:reviewed.filter(v=>v!==i));setDirty(true);}}/>
                  已核对依据变更，保存时以当前正文和最新依据为准</label>}
              <label>
                章节正文
                <textarea
                  rows={8}
                  disabled={!canEdit || s.enabled === false}
                  value={s.content}
                  onChange={(e) => {
                    const next = structuredClone(draft);
                    next.sections[i].content = e.target.value;
                    setDraft(next);
                    setDirty(true);
                  }}
                />
              </label>
              <label>
                引用依据与适用条件
                <textarea
                  rows={3}
                  disabled={!canEdit || s.enabled === false}
                  placeholder="补充工况、测试条件及适用限制；下方绑定真实文档原文。"
                  value={s.evidence}
                  onChange={(e) => {
                    const next = structuredClone(draft);
                    next.sections[i].evidence = e.target.value;
                    setDraft(next);
                    setDirty(true);
                  }}
                />
              </label>
              <CitationPicker
                api={api}
                proposalId={current.id}
                disabled={!canEdit || s.enabled === false}
                value={s.citations || []}
                onChange={(value) => {
                  const next = structuredClone(draft);
                  next.sections[i].citations = value;
                  setDraft(next);
                  setDirty(true);
                }}
              />
            </section>
          ))}
        </div>
        <div className="review-panel">
          <Artifacts
            api={api}
            proposal={current}
            allowed={
              (current.owner_id === user.id && has("engineer")) ||
              has("leader")
            }
          />
          <div id="legacy-jobs" tabIndex={-1}><AiPanel
            api={api}
            proposal={current}
            canEdit={canEdit}
            dirty={dirty}
            focusJobId={jobId}
            onHandoffSaved={id => void onNavigate(workspacePath(current.id, { view: "delivery", recordId: id }))}
            onApplied={async () => {
              await saveAndReturn();
              setNotice("候选已采用为新修订，请核对后送审");
            }}
          /></div>
          <section>
            <h3 id="review-controls" tabIndex={-1}>送审与版本</h3>
            <button
              disabled={busy || dirty}
              onClick={() =>
                void run(async () =>
                  setPrecheck(
                    await api(`/proposals/${current.id}/precheck`),
                  ),
                )
              }
            >
              检查已保存版本
            </button>
            {dirty && (
              <p className="hint">请先保存，再检查引用及送审。</p>
            )}
            {precheck && (
              <div
                className={precheck.issues.length ? "error" : "notice"}
              >
                {precheck.issues.length ? (
                  <details>
                    <summary>
                      预检待处理 {precheck.issues.length} 项
                    </summary>
                    <ul>
                      {precheck.issues.map((issue: string) => (
                        <li key={issue}>{issue}</li>
                      ))}
                    </ul>
                  </details>
                ) : (
                  "结构及原文引用检查通过，仍需专业审核。"
                )}
              </div>
            )}
            <p className="hint">
              技术、合规及适用专业节点通过后，由财务复核，再进入领导终审。请先在工作空间维护商务底稿和财务分工。正文修改需重新送审。
            </p>
            {canEdit && (
              <form
                onSubmit={(e) =>
                  submitForm(e, async (b) => {
                    if (dirty) throw new Error("请先保存正文再送审");
                    await mutate("submit", {
                      expectedRevision: current.revision,
                      note: b.note,
                      assignments: {
                        chemist: b.chemist,
                        compliance: b.compliance,
                        leader: b.leader,
                      },
                    });
                  })
                }
              >
                <h3>本轮审核路径</h3>
                <ol>{[
                  {role:"chemist",reason:"适用范围与试验",assignee:assignees.chemist??precheck?.assignment?.chemist_id},
                  {role:"compliance",reason:"合规与披露",assignee:assignees.compliance??precheck?.assignment?.compliance_id},
                  ...precheck?.reviewNodes??[],
                  {role:"leader",reason:"最终对客承诺",assignee:assignees.leader??precheck?.assignment?.leader_id},
                ].map(node=><li key={node.role}>{roleLabels[node.role as Role]} · {node.reason} · {users.find(u=>u.active&&u.id===node.assignee)?.name||"待分派"}</li>)}</ol>
                {(["chemist", "compliance", "leader"] as Role[]).map(
                  (role) => (
                    <label key={role}>
                      {roleLabels[role]}
                      <select
                        key={
                          role +
                          String(precheck?.assignment?.revision || 0)
                        }
                        name={role} onChange={e=>setAssignees({...assignees,[role]:e.target.value})}
                        required
                        defaultValue={
                          precheck?.assignment?.[`${role}_id`] || ""
                        }
                      >
                        <option value="">请选择</option>
                        {users
                          .filter(
                            (u) =>
                              u.active &&
                              u.roles.includes(role) &&
                              u.id !== current.owner_id &&
                              u.id !== current.created_by,
                          )
                          .map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name}
                            </option>
                          ))}
                      </select>
                    </label>
                  ),
                )}
                <label>
                  提交说明
                  <textarea
                    name="note"
                    required
                    minLength={10}
                    maxLength={2000}
                  />
                </label>
                <button className="primary" disabled={busy || dirty}>
                  提交审核
                </button>
              </form>
            )}
            {current.requests.map((r: any) => (
              <div className="request" key={r.id}>
                <strong>
                  V{r.edition}.{r.revision} ·{" "}
                  {
                    (
                      {
                        pending: "审核中",
                        approved: "已批准",
                        withdrawn: "已撤回",
                        changes_requested: "退回修改",
                        rejected: "已驳回",
                      } as any
                    )[r.status]
                  }
                </strong>
                <p>{r.note}</p>
                {(current.owner_id === user.id || has("admin") || r.steps.some((s: any) => s.assignee_id === user.id && has(s.role))) &&
                  <button disabled={busy} onClick={() => void onNavigate(approvalPath(current.id, r.id))}>查看送审快照 ↗</button>}
                {r.steps.map((s: any) => (
                  <div key={s.id} className="step" id={`review-step-${s.id}`} tabIndex={-1}>
                    <b>{roleLabels[s.role as Role]}</b>
                    <span>
                      {s.assignee_name} ·{" "}
                      {
                        (
                          {
                            waiting: "等待前序",
                            pending: "待审核",
                            approved: "通过",
                            changes_requested: "退回修改",
                            rejected: "驳回",
                            closed: "已关闭",
                          } as any
                        )[s.status]
                      }
                    </span>
                    {s.comment && <p>{s.comment}</p>}
                    {s.sectionIndex!=null&&<button onClick={()=>void onNavigate(editorPath(current.id,{anchor:"section-"+s.sectionIndex}))}>定位第{s.sectionIndex+1}章 →</button>}
                    {s.status === "pending" &&
                      s.assignee_id === user.id && (
                        <form
                          onSubmit={(e) =>
                            submitForm(e, async (b) => {
                              await mutate("decide", {
                                stepId: s.id,
                                ...b,
                              });
                            })
                          }
                        >
                          <label>退回定位<select name="sectionIndex" defaultValue="">
                            <option value="">整份方案</option>
                            {draft.sections.map((section:any,i:number)=>section.enabled!==false&&<option value={i} key={i}>第{i+1}章 · {section.title}</option>)}
                          </select></label>
                          <textarea
                            name="comment"
                            placeholder="审核意见；退回、驳回必填"
                            maxLength={4000}
                          />
                          <select name="decision">
                            <option value="approved">通过</option>
                            <option value="changes_requested">
                              退回修改
                            </option>
                            <option value="rejected">驳回</option>
                          </select>
                          <button disabled={busy}>确认审核</button>
                        </form>
                      )}
                  </div>
                ))}
              </div>
            ))}
            <details>
              <summary>修订历史（{current.versions.length}）</summary>
              {current.versions.map((v: any) => (
                <button
                  key={v.id}
                  onClick={() =>
                    void run(async () => {
                      const h = await api(
                        `/proposals/${current.id}/history/${v.id}`,
                      );
                      setReader({ snapshot: h.snapshot, historical: true });
                    })
                  }
                >
                  查看 V{v.edition}.{v.revision}
                </button>
              ))}
            </details>
          </section>
        </div>
      </div>
    </>
  );
}
