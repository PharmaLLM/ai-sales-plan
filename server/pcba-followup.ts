import { rows, parse } from "./db.js";
import { ApiError } from "./security.js";
import { fixed, valueCalculation, type projectProjection } from "../shared/project.js";
import type { PcbaFollowup, PcbaTarget, WorkspaceInput, WorkspaceResult } from "../shared/workspace.js";

type RecordProjection = ReturnType<typeof projectProjection>[number];
type ContextRecord = RecordProjection | { id: string; unavailable: boolean };

export async function loadPcbaFollowup(
  stage: "validation" | "review", target: PcbaTarget, proposal: { id: string; edition: number },
  actorId: string, visible: RecordProjection[], sources: WorkspaceInput["sources"], db: Parameters<typeof rows>[2],
): Promise<PcbaFollowup> {
  const record = visible.find(r => r.id === target.routeId && !r.stale && r.status !== "rejected");
  if (!record || record.data.kind !== "recommendation")
    throw new ApiError(422, "请选取当前版次中资料可用的路线");
  const route = { id: record.id, revision: record.revision, label: record.data.label };
  if (stage === "validation") {
    if (record.blocked || record.data.decision === "excluded")
      throw new ApiError(422, "这条路线已排除或被试验阻断");
    const [origin] = await rows(
      `SELECT e.payload,w.result_json,w.input_snapshot FROM sp_project_events e
       JOIN sp_workspace_runs w ON w.id=json_extract(e.payload,'$.runId') AND w.proposal_id=e.proposal_id
       WHERE e.proposal_id=? AND e.edition=? AND e.type='workspace_import' AND w.id=? AND w.requested_by=? AND w.status='completed'`,
      [proposal.id, proposal.edition, target.basisId, actorId], db,
    );
    if (!origin) throw new ApiError(422, "请先从本项目的 PCBA 诊断保存路线候选");
    const selection: { ids: string[]; selection?: string[] } = parse(origin.payload);
    const key = selection.selection?.[selection.ids.indexOf(route.id)];
    const position = key?.startsWith("route:") ? Number(key.slice(6)) : -1;
    const result: WorkspaceResult = parse(origin.result_json);
    const diagnosticInput: WorkspaceInput = parse(origin.input_snapshot);
    const original = result.routes?.[position];
    const decision = result.pcbaDiagnosis?.decisions.find(d => d.routeIndex === position);
    if (!original || diagnosticInput.task !== "pcba-diagnosis" || !result.pcbaDiagnosis ||
        !decision || decision.disposition === "exclude" || original.productId !== record.data.productId)
      throw new ApiError(422, "当前路线与原诊断的可验证候选不一致");
    if (!diagnosticInput.sources.every(s => sources.some(current => current.id === s.id && current.sha256 === s.sha256)))
      throw new ApiError(422, "请在本轮选齐该诊断使用的资料版本");
    return {
      stage, route, diagnosisId: target.basisId, decision: decision.decidingFactor,
      counterEvidence: original.counterEvidence, questions: result.questions, criteria: result.pcbaDiagnosis.criteria,
    };
  }
  const plan = visible.find(r => r.id === target.basisId && r.data.kind === "test_plan" &&
    r.data.recommendationId === route.id && r.status === "confirmed" && !r.stale);
  if (!plan?.progress) throw new ApiError(422, "请选择该路线下已确认且资料可用的验证计划");
  const runs = visible.filter(r => r.kind === "test_run" && r.data.kind === "test_run" && r.data.planId === plan.id && r.status !== "rejected");
  if (!runs.length || runs.length !== plan.progress.recorded)
    throw new ApiError(422, "请登记试验结果，并在本轮资料中选齐该计划的原始记录依据");
  const conclusions = visible.filter(r => r.data.kind === "conclusion" && r.data.recommendationId === route.id &&
    plan.progress!.runIds.includes(r.data.runId) && r.status === "confirmed" && !r.stale);
  const { required, recorded, comparable, failed, passed } = plan.progress;
  const blocked = record.blocked || record.data.decision === "excluded" || failed > 0;
  const advance = passed && conclusions.length > 0;
  return {
    stage, route, planId: plan.id, planRevision: plan.revision,
    disposition: blocked ? "exclude" : advance ? "advance" : "hold",
    reason: blocked ? "当前路线被排除或至少一项约定判据未通过"
      : advance ? "约定试验完成且结论已独立确认，仅在试验范围内可推进"
        : "可比较次数不足、存在缺测或尚缺独立技术确认，暂缓推进",
    progress: { required, recorded, comparable, failed },
    runIds: runs.map(r => r.id), conclusionIds: conclusions.map(r => r.id),
  };
}

export function pcbaVisibleRecords(records: ContextRecord[], sources: WorkspaceInput["sources"]): RecordProjection[] {
  const allowed = new Set(sources.map(s => s.id));
  return records.filter((r): r is RecordProjection => "data" in r && r.data.citations.every(c => allowed.has(c.versionId)));
}

export function pcbaValueComparison(cost: NonNullable<NonNullable<WorkspaceResult["pcbaReview"]>["cost"]>) {
  const { baseline, candidate } = cost;
  if (baseline.period !== candidate.period || baseline.qualityBasis !== candidate.qualityBasis ||
      baseline.unit !== candidate.unit || baseline.currency !== candidate.currency)
    return { reason: "比较期间、合格口径、单位或币种不同", calculation: null };
  if (baseline.qualifiedOutput === null || candidate.qualifiedOutput === null ||
      fixed(baseline.qualifiedOutput) <= 0n || fixed(baseline.qualifiedOutput) !== fixed(candidate.qualifiedOutput))
    return { reason: "须有同等且大于零的合格产出，当前不计算差额", calculation: null };
  const costKeys = (items: typeof baseline.items) => items.map(i => i.label).sort().join("\n");
  if (costKeys(baseline.items) !== costKeys(candidate.items) ||
      new Set(baseline.items.map(i => i.label)).size !== baseline.items.length)
    return { reason: "两侧须使用同一组费用项目，且各项目只计一次", calculation: null };
  if ([...baseline.items, ...candidate.items].some(i => i.amount === null))
    return { reason: "存在缺失费用，补齐后计算差额", calculation: null };
  const items = (entries: typeof baseline.items) => entries.map(i => ({ label: i.label, amount: i.amount, source: i.citation.quote }));
  return {
    reason: null,
    calculation: valueCalculation({
      kind: "value", label: "PCBA 同等合格产出成本", basis: baseline.qualityBasis, period: baseline.period,
      currency: baseline.currency, outputQuantity: baseline.qualifiedOutput, equivalence: "assumed",
      assumptions: "限定于给定期间、合格产出和费用范围", baseline: items(baseline.items), candidate: items(candidate.items),
      citations: [],
    }),
  };
}
