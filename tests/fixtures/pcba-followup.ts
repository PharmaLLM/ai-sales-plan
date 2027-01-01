import { randomUUID, createHash } from "node:crypto";
import type { WorkspaceInput, WorkspaceResult } from "../../shared/workspace.js";

export function pcbaTrial(customer: WorkspaceInput["sources"][number], routeId: string) {
  const asSource = (title: string, text: string) => ({
    id: randomUUID(), kind: "customer", title, text, totalChars: text.length,
    sha256: createHash("sha256").update(text).digest("hex"),
  });
  const quotation = (versionId: string, text: string, quote = text) => ({ versionId, quote, start: text.indexOf(quote) });
  const customerCitation = quotation(customer.id, customer.text);
  const protocol = asSource("PCBA 客户联合验证约定（合成）", [
    "合成板件X / 对照工况，连接器材料版本M，配对样品批次X-M。",
    "客户和实验室约定按 R-01 分别记录遮蔽区、开放区，必做3次，每个部位各自不高于10点。",
    "现用路线保留作配对对照，开放区与遮蔽区使用相同的样件分组和判定方法。",
  ].join("\n"));
  const trial = asSource("PCBA 客户联合验证记录（合成）",
    "候选B三次遮蔽区为8、9、9点，开放区为6、7、6点。本试验未核对量产波动。");
  const report = asSource("客户应用成本底表（合成）", [
    "现用方案，合成第1期，R-01合格板件1000块，药剂费用2000元，其他约定费用500元。",
    "候选B情景，合成第1期，R-01合格板件1000块，药剂费用1920元，其他约定费用500元。",
  ].join("\n"));
  const [baselineLine, candidateLine] = report.text.split("\n");
  const trialCitation = quotation(trial.id, trial.text);
  const empty = { facts: [], questions: [], comparison: "", routes: [], chapters: [], nextActions: [] };
  const plan: WorkspaceResult = {
    ...empty, summary: "用同板配对试验区分局部遮蔽问题和整体清洁不足。",
    validationPlan: [{
      task: "B 路线两部位配对验证", acceptance: "同一批次每次都对照 R-01，两个部位分别不高于10点。",
      owner: "实验室", recommendationId: routeId, method: "R-01", conditions: "合成板件X / 对照工况",
      control: "以现用路线为对照，同批分组记录遮蔽区和开放区。",
      sampleBatch: "X-M", repeats: 3, citations: [customerCitation, quotation(protocol.id, protocol.text)],
      criteria: [
        { key: "shielded", label: "遮蔽区残留指数", operator: "lte", target: "10", unit: "点" },
        { key: "open", label: "开放区残留指数", operator: "lte", target: "10", unit: "点" },
      ],
    }],
    pcbaValidation: {
      observations: [
        { key: "shielded", criterionIndex: 0, questionIndex: 0, contrast: "遮蔽区单列，与现用路线同部位对照。" },
        { key: "open", criterionIndex: 0, questionIndex: 0, contrast: "开放区同板作区域对照，用于识别普遍偏高。" },
      ],
      prerequisites: "核实连接器材料版本 M 和配对批次 X-M。", ifPass: "完成三次且独立确认后，在该试验范围内推进。",
      ifFail: "任一区域失败则排除当前条件。", ifInconclusive: "缺测或方法不同则暂缓。",
    },
  };
  const costSide = (line: string, amount: string) => ({
    period: "合成第1期", qualityBasis: "R-01合格板件", unit: "块", currency: "CNY" as const,
    qualifiedOutput: "1000", outputCitation: quotation(report.id, report.text, line),
    items: [
      { label: "药剂费用", amount, citation: quotation(report.id, report.text, line) },
      { label: "其他约定费用", amount: "500", citation: quotation(report.id, report.text, line) },
    ],
  });
  const review: WorkspaceResult = {
    ...empty, summary: "B 的样件验证结果已核对，保留试验适用范围。", validationPlan: [],
    pcbaReview: {
      disposition: "advance", interpretation: "约定三次中，遮蔽区和开放区分别满足客户判据，先前的遮蔽区疑点在该批样品上得到验证。",
      scope: "仅限材料版本 M、批次 X-M 与 R-01 对照工况，量产波动仍待核对。",
      citations: [trialCitation],
      cost: { baseline: costSide(baselineLine, "2000"), candidate: costSide(candidateLine, "1920") },
      costNote: "同一期间及合格板件口径，计入药剂和其他约定应用费用。",
    },
  };
  return { plan, review, protocol, trial, trialCitation, report, readings: [["8","6"],["9","7"],["9","6"]] };
}
