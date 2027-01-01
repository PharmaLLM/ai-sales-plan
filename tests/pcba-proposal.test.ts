import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { pcbaReviewDocument, pcbaReviewMarkdown, type PcbaProposalBasis, type PcbaProposalNarrative } from "../shared/pcba-proposal.js";
import { parseWorkspaceResult, type WorkspaceInput, type WorkspaceResult } from "../shared/workspace.js";

const versionId = randomUUID();
const quote = "合成板件X连接器下方偶见残留，R-01 方法的残留指数不高于10点。";
const citation = { versionId, quote, start: 0 };
const basis: PcbaProposalBasis = {
  route: "路线 B", disposition: "advance", problem: "现行清洗后连接器下方偶见残留。",
  criteria: [{ label: "残留指数", threshold: "≤ 10 点", method: "R-01", conditions: "合成板件X / 对照工况" }],
  alternatives: [
    { label: "路线 A", decision: "排除", reason: "同条件的保证范围 14–16 点超出客户阈值" },
    { label: "路线 B", decision: "进入联合验证", reason: "约定次数完成且结论已独立确认" },
  ],
  trial: {
    method: "R-01", batch: "X-M", conditions: "合成板件X / 对照工况", required: 3, comparable: 3, failed: 0,
    findings: [{ scope: "仅限材料 M 及当前样件", interpretation: "本次试验两类区域均满足约定判据。" }],
    runs: [8, 9, 9].map((value, i) => ({ name: "执行 " + (i + 1),
      readings: [{ label: "遮蔽区", actual: value + " 点", status: "pass" }] })),
  },
  cost: { period: "合成第1期", basis: "R-01合格板件", quantity: "1000", unit: "块", currency: "CNY",
    includedItems: ["药剂费用","其他约定费用"],
    baseline: "2500.00", candidate: "2420.00", baselineUnit: "2.500000", candidateUnit: "2.420000", difference: "80.00" },
  costGap: "客户成本缺失。", citations: [citation],
};
const narrative: PcbaProposalNarrative = {
  disposition: "advance",
  summary: "优先解决连接器遮蔽区残留，并核对开放区作为同板对照。",
  rationale: "A 的保证范围超出验收要求。B 在本次客户口径下通过配对试验，可以纳入现场联合验证。",
  boundaries: ["连接器材料或工况变更时，需要重新核对遮蔽区结果。"],
  jointValidation: [
    { owner: "customer", action: "确认现场板件和材料版本", evidence: "板件与批次清单", decision: "有变更时先核对可比性" },
    { owner: "joint", action: "按 R-01 复核遮蔽区和开放区", evidence: "双方签认的原始读数", decision: "任一区域超限则暂停并复查" },
  ],
  citations: [citation],
};
const result: WorkspaceResult = {
  summary: "已准备审阅稿。", facts: [], questions: [], comparison: "", validationPlan: [], chapters: [], nextActions: [],
  pcbaProposal: narrative,
};
const input: WorkspaceInput = {
  proposalId: randomUUID(), edition: 1, revision: 1, title: "内部项目代号", scene: "PCBA 清洗",
  sections: [], requirements: "", task: "pcba-proposal", instruction: "写成审阅稿", model: "offline", provider: "offline",
  sources: [{ id: versionId, title: "内部文件名", kind: "customer", sha256: "a".repeat(64), text: quote, totalChars: quote.length }],
  pcbaProposalBasis: basis,
};

test("PCBA 成稿沿用核定的路线处置，保留联合验证步骤和实际原文引用", () => {
  const read = new Set([versionId]);
  const parse = (r: WorkspaceResult) => parseWorkspaceResult(JSON.stringify(r), input, read);
  assert.deepEqual(parse(result).pcbaProposal, narrative);
  assert.throws(() => parse({ ...result, pcbaProposal: { ...narrative, disposition: "exclude" } }), /核定的路线取舍/);
  assert.throws(() => parse({ ...result, pcbaProposal: { ...narrative, rationale: "已经节省80元，保证量产。" } }), /删除现场承诺/);
  assert.throws(() => parse({ ...result, pcbaProposal: { ...narrative, citations: [{ ...citation, start: 2 }] } }), /原文不一致/);
});

test("PCBA 审阅稿以固定依据组装试验、可比成本、边界及责任安排，导出排除内部引用信息", () => {
  const doc = pcbaReviewDocument(basis, narrative);
  const markdown = pcbaReviewMarkdown(doc);
  assert.equal(doc.sections.length, 6);
  assert.match(markdown, /路线 A.*排除.*14–16/);
  assert.match(markdown, /3\/3 次/);
  assert.match(markdown, /2500\.00/);
  assert.match(markdown, /2420\.00/);
  assert.match(markdown, /费用范围包括药剂费用、其他约定费用/);
  assert.match(markdown, /80\.00 CNY。该金额用于情景评估/);
  assert.match(markdown, /双方 \| 按 R-01 复核遮蔽区和开放区/);
  assert.doesNotMatch(markdown, /内部项目代号|内部文件名|已批准|审批记录/);
  assert.ok(!markdown.includes(versionId));
  assert.ok(!markdown.includes(quote));
  const hold = pcbaReviewDocument({ ...basis, disposition: "hold", cost: null, costGap: "两侧费用范围不同。" }, { ...narrative, disposition: "hold" });
  assert.match(hold.recommendation, /暂缓推荐/);
  assert.match(pcbaReviewMarkdown(hold), /两侧费用范围不同/);
  assert.doesNotMatch(pcbaReviewMarkdown(hold), /80\.00 CNY/);
});
