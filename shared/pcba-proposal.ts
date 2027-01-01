import type { Citation } from "./evidence.js";

export type PcbaProposalBasis = {
  route: string;
  disposition: "advance" | "hold" | "exclude";
  problem: string;
  criteria: { label: string; threshold: string; method: string; conditions: string }[];
  alternatives: { label: string; decision: string; reason: string }[];
  trial: {
    method: string; batch: string; conditions: string; required: number; comparable: number; failed: number;
    findings: { scope: string; interpretation: string }[];
    runs: { name: string; readings: { label: string; actual: string | null; status: string }[] }[];
  };
  cost: {
    period: string; basis: string; quantity: string; unit: string; currency: string;
    includedItems: string[];
    baseline: string; candidate: string; baselineUnit: string; candidateUnit: string; difference: string;
  } | null;
  costGap: string;
  citations: Citation[];
};

export type PcbaProposalNarrative = {
  disposition: PcbaProposalBasis["disposition"];
  summary: string;
  rationale: string;
  boundaries: string[];
  jointValidation: { owner: "customer" | "supplier" | "joint"; action: string; evidence: string; decision: string }[];
  citations: Citation[];
};

type Table = { headers: string[]; rows: string[][] };
export type PcbaReviewDocument = {
  title: string;
  label: string;
  recommendation: string;
  sections: { heading: string; paragraphs: string[]; table?: Table }[];
};

export function pcbaReviewDocument(basis: PcbaProposalBasis, draft: PcbaProposalNarrative): PcbaReviewDocument {
  const { trial, cost } = basis;
  const decisions = {
    advance: `建议在已确认的试验范围内，将 ${basis.route} 纳入下一阶段联合验证。`,
    hold: `${basis.route}暂缓推荐。完成补证后由双方复核是否进入联合验证。`,
    exclude: `目前不推荐${basis.route}。请双方复核失败条件及替代方案。`,
  };
  const owners = { customer: "客户", supplier: "应用工程方", joint: "双方" };
  const status = { pass: "符合判据", fail: "不符合判据", unknown: "无法判断" };
  return {
    title: "PCBA 清洗应用方案",
    label: "对客审阅稿 · 供双方技术讨论",
    recommendation: decisions[basis.disposition],
    sections: [
      {
        heading: "一、客户问题与目标",
        paragraphs: ["初诊记录显示，"+basis.problem, draft.summary, ...basis.criteria.map(c =>
          `${c.label}须满足 ${c.threshold}。检测方法为 ${c.method || "待确认"}，适用工况为${c.conditions || "待确认"}。`,
        )],
      },
      {
        heading: "二、路线取舍与推荐理由",
        paragraphs: [draft.rationale],
        table: { headers: ["路线", "本轮取舍", "依据"], rows: basis.alternatives.map(a => [a.label, a.decision, a.reason]) },
      },
      {
        heading: "三、试验结果与结论",
        paragraphs: [
          `方法 ${trial.method}，样品批次 ${trial.batch}，工况为${trial.conditions}。可比较 ${trial.comparable}/${trial.required} 次，失败 ${trial.failed} 次。`,
          ...(trial.findings.length ? trial.findings.flatMap(c => [c.interpretation, c.scope]) : ["技术结论待双方复核。"]),
        ],
        table: { headers: ["试验", "观察项", "读数", "判定"], rows: trial.runs.flatMap(run =>
          run.readings.map(r => [run.name, r.label, r.actual ?? "缺测", status[r.status as keyof typeof status]]),
        ) },
      },
      {
        heading: "四、同等合格产出成本",
        paragraphs: cost ? [
          `比较期间为${cost.period}。两侧均按 ${cost.quantity} ${cost.unit}合格产出计算，合格口径为 ${cost.basis}。费用范围包括${cost.includedItems.join("、")}。`,
          `条件差额为 ${cost.difference} ${cost.currency}。该金额用于情景评估，实际节省待联合验证。`,
        ] : [basis.costGap],
        ...(cost ? { table: {
          headers: ["方案", `应用总成本（${cost.currency}）`, `每单位合格产出成本（${cost.currency}）`],
          rows: [["客户现用方案", cost.baseline, cost.baselineUnit], [basis.route, cost.candidate, cost.candidateUnit]],
        } } : {}),
      },
      {
        heading: "五、适用边界",
        paragraphs: [`试验范围限于批次 ${trial.batch}、方法 ${trial.method} 及上述对照工况。`,
          "现场放大、量产稳定性及不同材料批次的适用性待联合验证。", ...draft.boundaries],
      },
      {
        heading: "六、下一步联合验证",
        paragraphs: ["建议双方先核对试样和判定口径，再依据原始记录共同决定后续安排。"],
        table: { headers: ["责任方", "下一步工作", "核对材料", "如何作决定"], rows: draft.jointValidation.map(s =>
          [owners[s.owner], s.action, s.evidence, s.decision],
        ) },
      },
    ],
  };
}

export function pcbaReviewMarkdown(document: PcbaReviewDocument) {
  const plain = (v: string) => v.replace(/[&<>]/g, s => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[s]!)
    .replace(/[\\`*_\[\]#|]/g, "\\$&").replace(/\s+/g, " ").trim();
  const row = (values: string[]) => "| " + values.map(plain).join(" | ") + " |";
  return [
    "# " + plain(document.title), "", "> " + plain(document.label), "", plain(document.recommendation), "",
    ...document.sections.flatMap(s => [
      "## " + plain(s.heading), "", ...s.paragraphs.flatMap(p => [plain(p), ""]),
      ...(s.table ? [row(s.table.headers), row(s.table.headers.map(() => "---")), ...s.table.rows.map(row), ""] : []),
    ]),
  ].join("\n");
}
