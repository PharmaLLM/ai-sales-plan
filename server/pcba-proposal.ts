import { rows, parse } from "./db.js";
import { ApiError } from "./security.js";
import { pcbaComparisons, workspaceCanonical, type PcbaTarget, type WorkspaceInput, type WorkspaceResult } from "../shared/workspace.js";
import type { PcbaProposalBasis } from "../shared/pcba-proposal.js";
import { pcbaValueComparison, type pcbaVisibleRecords } from "./pcba-followup.js";

export async function loadPcbaProposalBasis(
  target: PcbaTarget, actorId: string, input: WorkspaceInput,
  records: ReturnType<typeof pcbaVisibleRecords>, db: Parameters<typeof rows>[2],
): Promise<PcbaProposalBasis> {
  const [reviewRow] = await rows(
    "SELECT input_snapshot,result_json FROM sp_workspace_runs WHERE id=? AND proposal_id=? AND requested_by=? AND status='completed'",
    [target.basisId, input.proposalId, actorId], db,
  );
  if (!reviewRow) throw new ApiError(422, "请从本项目已完成的路线重评发起成稿");
  const reviewInput: WorkspaceInput = parse(reviewRow.input_snapshot);
  const reviewResult: WorkspaceResult = parse(reviewRow.result_json);
  const followup = reviewInput.pcbaFollowup;
  const review = reviewResult.pcbaReview;
  if (reviewInput.task !== "pcba-review" || followup?.stage !== "review" ||
      followup.route.id !== target.routeId || !review || review.disposition !== followup.disposition)
    throw new ApiError(422, "请选择当前路线的已完成 PCBA 重评");
  if (reviewInput.edition !== input.edition || reviewInput.revision !== input.revision ||
      reviewInput.projectRevision !== input.projectRevision)
    throw new ApiError(409, "方案或专业记录已修订，请先重评路线");
  if (!reviewInput.sources.every(s => input.sources.some(v => v.id === s.id && v.sha256 === s.sha256)))
    throw new ApiError(422, "请在本轮保留重评使用的资料版本");
  if (workspaceCanonical(reviewInput.productContext) !== workspaceCanonical(input.productContext))
    throw new ApiError(409, "产品依据已变化，请先重评路线");

  const [diagnosisRow] = await rows(
    `SELECT w.input_snapshot,w.result_json FROM sp_project_events e
     JOIN json_each(e.payload,'$.ids') imported ON imported.value=?
     JOIN sp_workspace_runs w ON w.id=json_extract(e.payload,'$.runId') AND w.proposal_id=e.proposal_id
     WHERE e.proposal_id=? AND e.edition=? AND e.type='workspace_import' AND w.requested_by=? AND w.status='completed'`,
    [target.routeId, input.proposalId, input.edition, actorId], db,
  );
  if (!diagnosisRow) throw new ApiError(422, "请先从 PCBA 诊断保存本轮路线");
  const diagnosisInput: WorkspaceInput = parse(diagnosisRow.input_snapshot);
  const diagnosisResult: WorkspaceResult = parse(diagnosisRow.result_json);
  const diagnosis = diagnosisResult.pcbaDiagnosis;
  if (!diagnosis || diagnosisInput.task !== "pcba-diagnosis" ||
      !diagnosisInput.sources.every(s => input.sources.some(v => v.id === s.id && v.sha256 === s.sha256)))
    throw new ApiError(422, "请选齐 PCBA 诊断的原始资料版本");

  const plan = records.find(r => r.id === followup.planId);
  const route = records.find(r => r.id === target.routeId);
  if (plan?.data.kind !== "test_plan" || plan.revision !== followup.planRevision ||
      route?.data.kind !== "recommendation" || route.revision !== followup.route.revision)
    throw new ApiError(409, "路线或试验计划已改变，请先重评");
  const runs = records.filter(r => followup.runIds.includes(r.id));
  const conclusions = records.filter(r => followup.conclusionIds.includes(r.id));
  if (runs.length !== followup.runIds.length || conclusions.length !== followup.conclusionIds.length)
    throw new ApiError(422, "请选择试验记录和独立结论所用的依据");

  const comparisons = pcbaComparisons(diagnosisInput, diagnosisResult);
  const alternatives = diagnosis.decisions.flatMap(d => {
    const candidate = diagnosisResult.routes?.[d.routeIndex];
    if (!candidate || (route.data.kind === "recommendation" && route.data.productId && candidate.productId === route.data.productId)) return [];
    const mismatch = comparisons[d.routeIndex].fromCustomer.filter(c => c.status === "mismatch");
    return [{
      label: candidate.label, decision: d.disposition === "exclude" ? "排除" : "备选待评估",
      reason: [d.decidingFactor, ...mismatch.map(m => `${m.label}，客户要求 ${m.requirement}，产品范围 ${m.actual}`)].join("。"),
    }];
  });
  alternatives.push({ label: followup.route.label,
    decision: ({ advance: "进入联合验证", hold: "暂缓推荐", exclude: "排除" })[followup.disposition], reason: followup.reason });

  const computed = review.cost ? pcbaValueComparison(review.cost) : null;
  const calc = computed?.calculation;
  const base = review.cost?.baseline;
  const cost = base?.qualifiedOutput && calc?.baseline && calc.candidate && calc.baselineUnit && calc.candidateUnit && calc.difference
    ? { period: base.period, basis: base.qualityBasis, quantity: base.qualifiedOutput, unit: base.unit, currency: base.currency,
        includedItems: base.items.map(i => i.label),
        baseline: calc.baseline, candidate: calc.candidate, baselineUnit: calc.baselineUnit, candidateUnit: calc.candidateUnit,
        difference: calc.difference } : null;
  const citations = [...diagnosis.baseline.citations, ...diagnosis.criteria.map(c => c.citation),
    ...plan.data.citations, ...runs.flatMap(r => r.data.citations), ...conclusions.flatMap(r => r.data.citations),
    ...review.citations, ...(review.cost ? [review.cost.baseline.outputCitation, review.cost.candidate.outputCitation] : [])];
  return {
    route: followup.route.label, disposition: followup.disposition,
    problem: diagnosis.baseline.observation,
    criteria: diagnosis.criteria.map(c => ({ label: c.label, method: c.method, conditions: c.conditions,
      threshold: (c.operator === "lte" ? "≤ " : "≥ ") + c.target + " " + c.unit })),
    alternatives,
    trial: {
      method: plan.data.method, batch: plan.data.sampleBatch, conditions: plan.data.conditions, ...followup.progress,
      findings: conclusions.flatMap(r => r.data.kind === "conclusion" ? [{ scope: r.data.scope, interpretation: r.data.interpretation }] : []),
      runs: runs.map((r, index) => ({ name: "执行 " + (index + 1),
        readings: r.calculation && "outcome" in r.calculation ? r.calculation.results.map(m => ({
          label: m.label, actual: m.actual === null ? null : m.actual + (m.status === "unknown" ? "（不可直接比较）" : " " + m.unit),
          status: r.stale ? "unknown" : m.status,
        })) : [] })),
    },
    cost,
    costGap: cost ? "" : (computed?.reason ?? "客户成本资料待补齐，当前无法给出同等合格产出成本差额。"),
    citations: [...new Map(citations.map(c => [JSON.stringify(c), c])).values()],
  };
}
