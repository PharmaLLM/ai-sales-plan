import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Api } from "../Knowledge";
import {
  automationInstructions, automationKinds, automationLabels,
  type AutomationAction, type AutomationKind, type AutomationState,
} from "../../shared/workspace-automation";
import { jobLabels } from "../../shared/workflow";

type EligibleDocument = { version_id: string; title: string; version: number };
type Props = {
  api: Api;
  proposalId: string;
  edition: number;
  changeToken?: number;
  documents: EligibleDocument[];
  onPrepare: (instruction: string) => void;
  onOpenRun: (id: string) => void;
  onOpenAction: (action: AutomationAction) => void;
};

const policyLabels: Record<NonNullable<AutomationState["policy"]>["state"], string> = {
  active: "已启用", paused: "已暂停", expired: "已到期", budget: "请求额度已用完", "model-changed": "模型配置已变化",
};

export function WorkspaceAutomation({ api, proposalId, edition, changeToken, documents, onPrepare, onOpenRun, onOpenAction }: Props) {
  const endpoint = `/proposals/${proposalId}/workspace/automation`;
  const state = useQuery<AutomationState>({
    queryKey: ["workspace-automation", proposalId, edition, changeToken],
    queryFn: ({ signal }) => api(endpoint, "GET", undefined, signal),
    refetchInterval: query => query.state.data?.policy?.state === "active" ||
      query.state.data?.actions.some(a => a.runStatus === "queued" || a.runStatus === "running") ? 5000 : false,
  });
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const data = state.data;
  const save = async (value: object, message: string, method = "PUT", path = endpoint) => {
    setBusy(true); setNotice(""); setError("");
    try {
      await api(path, method, value);
      setNotice(message);
      await state.refetch();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败，请重试。");
    } finally { setBusy(false); }
  };
  if (!data && !state.error) return null;
  if (!data) return <p className="hint">变化待办暂不可用。<button type="button" onClick={() => void state.refetch()}>重试</button></p>;
  if (!data.actions.length && !data.canConfigure && !data.policy) return null;
  const policy = data.policy;
  const base = { expectedEdition: data.edition, expectedPolicyId: policy?.id ?? null };
  return <section aria-label="变化待办和自动推进">
    <div className="section-heading">
      <h2>变化待办</h2>
      {policy && <span className="badge">{policyLabels[policy.state]} · {policy.requests}/{policy.requestLimit} 次模型请求</span>}
    </div>
    {data.actions.length > 0 && <ul className="workspace-auto-actions">
      {data.actions.map(action => <li key={action.id}>
        <strong>{automationLabels[action.kind]}</strong>
        <p>{action.chapters.length > 0 ? `需核对：${action.chapters.map(c => c.title).join("、")}` :
          action.affected.length > 0 ? `涉及 ${action.affected.length} 项关联记录` : "查看新增信息及影响范围。"}</p>
        {action.skippedReason && <p className="hint">{action.skippedReason}</p>}
        <div className="actions">
          <button type="button" onClick={() => onOpenAction(action)}>查看变化 →</button>
          {action.runId && <button type="button" onClick={() => onOpenRun(action.runId!)}>查看 AI 候选 · {jobLabels[action.runStatus || ""] ?? "待核对"}</button>}
          {data.canConfigure && data.modelReady && <button type="button" onClick={() => onPrepare(automationInstructions[action.kind])}>准备人工发起 →</button>}
          {data.canConfigure && <button type="button" disabled={busy} onClick={() => void save(
            { note: "已核对项目变化待办" }, "已标为处理。", "POST", `/proposals/${proposalId}/project/events/${action.id}/resolve`,
          )}>标为已处理</button>}
        </div>
      </li>)}
    </ul>}
    {error && <p role="alert" className="error">{error}</p>}
    {notice && <p role="status" className="notice">{notice}</p>}
    {policy?.enabled && <button type="button" disabled={busy} onClick={() => void save({ ...base, enabled: false }, "已暂停自动推进。")}>暂停自动推进</button>}
    {data.canConfigure && <details>
      <summary>自动准备候选 · {policy ? policyLabels[policy.state] : "未授权"}</summary>
      {data.modelReady
        ? <AutomationPolicyForm key={policy?.id ?? edition} policy={policy} model={data.model} documents={documents} busy={busy}
          onSave={input => void save({ ...base, ...input, enabled: true, consent: true }, "已保存策略；仅对之后发生的选定变化生效。")} />
        : <p className="hint">模型未配置，变化待办仍可人工办理。</p>}
    </details>}
  </section>;
}

function localDateTime(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function AutomationPolicyForm({ policy, model, documents, busy, onSave }: {
  policy: AutomationState["policy"]; model: string; documents: EligibleDocument[]; busy: boolean;
  onSave: (input: { kinds: AutomationKind[]; sourceIds: string[]; expiresAt: string; requestLimit: number }) => void;
}) {
  const [kinds, setKinds] = useState<AutomationKind[]>(policy?.kinds ?? []);
  const [sources, setSources] = useState(policy?.sourceIds ?? []);
  const [requestLimit, setLimit] = useState(policy?.requestLimit || 10);
  const [expires, setExpires] = useState(localDateTime(new Date(Date.now() + 7 * 86400000)));
  const [consent, setConsent] = useState(false);
  const sourceIds = sources.filter(id => documents.some(doc => doc.version_id === id));
  return <form className="workspace-auto-policy" onSubmit={event => {
    event.preventDefault();
    const time = new Date(expires);
    if (!consent || !sourceIds.length || !kinds.length || !Number.isFinite(time.getTime())) return;
    onSave({ kinds, sourceIds, expiresAt: time.toISOString(), requestLimit });
  }}>
    <p className="hint">仅作用于本版次和之后发生的选定变化。发送至 {model} 的内容包括项目名称与场景、所选资料和有对应引用的专业记录；不发送正文或内部财务底稿。不会自动确认或送审。</p>
    <fieldset><legend>事件范围</legend>
      {automationKinds.map(kind => <label className="workspace-check" key={kind}>
        <input type="checkbox" checked={kinds.includes(kind)} onChange={event => setKinds(event.target.checked ? [...kinds, kind] : kinds.filter(k => k !== kind))} />
        {automationLabels[kind]}
      </label>)}
      <p className="hint">交付后登记的客户反馈仍由人工处理。</p>
    </fieldset>
    <fieldset><legend>允许模型使用的资料版本（最多 8 份）</legend>
      {documents.map(doc => <label className="workspace-check" key={doc.version_id}>
        <input type="checkbox" disabled={!sourceIds.includes(doc.version_id) && sourceIds.length >= 8}
          checked={sourceIds.includes(doc.version_id)}
          onChange={event => setSources(event.target.checked ? [...sourceIds, doc.version_id] : sourceIds.filter(id => id !== doc.version_id))} />
        {doc.title} · V{doc.version}
      </label>)}
      {!documents.length && <p className="hint">没有可用于模型的有效资料。</p>}
      {sourceIds.length !== sources.length && <p className="hint">先前授权的部分版本已不可用，保存时不会纳入。</p>}
    </fieldset>
    <div className="actions">
      <label>授权到期（本地时间）<input type="datetime-local" value={expires} required onChange={event => setExpires(event.target.value)} /></label>
      <label>总请求上限<input type="number" min="1" max="100" step="1" value={requestLimit || ""} required onChange={event => setLimit(event.target.valueAsNumber)} /></label>
    </div>
    <label className="workspace-check"><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />允许按上述范围自动请求模型</label>
    <button className="primary" type="submit" disabled={busy || !consent || !kinds.length || !sourceIds.length}>{policy?.enabled ? "保存新授权" : "启用自动推进"}</button>
  </form>;
}
