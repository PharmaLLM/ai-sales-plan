import { jobLabels } from "../../shared/workflow";

type RunEvent = {
  id: number;
  type: string;
  created_at: string;
  payload: { name?: string; httpStatus?: number };
};

type Coverage = {
  versionId: string;
  title: string;
  readChars: number;
  totalChars: number;
  unreadRanges: { start: number; end: number }[];
};

const toolLabels: Record<string, string> = {
  read_proposal: "理解当前方案",
  search_evidence: "检索授权资料",
  search_counterevidence: "查找失败案例和适用限制",
  read_evidence: "读取证据原文",
  inspect_products: "核对产品与匹配依据",
  read_project: "核对专业对象、试验与价值",
};

const eventLabels: Record<string, string> = {
  queued: "任务已入队",
  model_request: "模型正在分析下一步",
  evidence_read: "已读取授权原文片段",
  validation_rejected: "候选未通过校验，正在修正",
  completed: "结果已通过结构及引用校验",
};

function eventLabel({ type, payload }: RunEvent) {
  if (type === "tool_completed") return toolLabels[payload.name ?? ""] ?? payload.name ?? "工具执行完成";
  if (type === "model_response") return `模型服务响应 ${payload.httpStatus ?? ""}`.trim();
  return eventLabels[type] ?? type;
}

export function WorkspaceRunTrace({ run }: {
  run: { status: string; modelRequests: number; events: RunEvent[]; coverage?: Coverage[] };
}) {
  const active = ["queued", "running"].includes(run.status);
  const latest = run.events.at(-1);
  return <div className="workspace-trace" aria-label="AI 执行轨迹">
    <div className="section-heading">
      <h3>执行轨迹</h3>
      <span>{run.modelRequests} 次模型请求</span>
    </div>
    <p role="status">
      {jobLabels[run.status] ?? run.status}
      {active && latest && ` · ${eventLabel(latest)}`}
    </p>
    {latest
      ? <ol aria-label="执行事件">{run.events.map(event =>
        <li key={event.id} aria-current={active && event.id === latest.id ? "step" : undefined}>
          <span>{eventLabel(event)}</span>
          <time dateTime={event.created_at}>{new Date(event.created_at).toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai" })}</time>
        </li>
      )}</ol>
      : <p className="hint">暂无执行事件</p>}
    {!!run.coverage?.length && <div className="workspace-coverage">
      <h4>原文读取覆盖范围</h4>
      {run.coverage.map(source => <div key={source.versionId}>
        <strong>{source.title}</strong>
        <p>已读 {source.readChars} / 已解析 {source.totalChars} 字符</p>
        <p>{source.unreadRanges.length
          ? `未读范围：${source.unreadRanges.map(range => `${range.start}—${range.end}`).join("、")}`
          : "全部已读"}</p>
      </div>)}
    </div>}
  </div>;
}
