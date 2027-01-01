import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream, createModels, createProvider, type Model, type AssistantMessage } from "@earendil-works/pi-ai";
import { runWorkspaceAgent } from "../server/workspace-runtime.js";
import { parseWorkspaceResult, pcbaComparisons, type WorkspaceInput, type WorkspaceResult } from "../shared/workspace.js";

import { loadPcbaFollowup, pcbaValueComparison } from "../server/pcba-followup.js";
import { projectProjection, type ProjectData, type ProjectRecord } from "../shared/project.js";
import { pcbaTrial } from "./fixtures/pcba-followup.js";

function cleaningCase() {
  const scene = "PCBA清洗";
  const source = (kind: string, title: string, text: string) => ({
    id: randomUUID(), kind, title, text, totalChars: text.length, sha256: createHash("sha256").update(text).digest("hex"),
  });
  const customer = source("customer", "客户现场访谈及验收规格（合成）",
    "现行清洗后，合成板件X的连接器下方仍偶见白色残留。已确认合成验收方法 R-01，合成板件X / 对照工况，残留指数不高于10点。连接器材料版本与复测记录待提供。");
  const tdsA = source("tds", "A 技术资料（合成）", "合成板件X / 对照工况，方法 R-01，A残留指数保证范围14至16点。");
  const tdsB = source("tds", "B 技术资料（合成）", "合成板件Y / 实验工况，方法 R-02，B残留指数典型范围4至6点。");
  const success = source("case", "B 清洗成功案例（合成）", "成功案例：路线B在合成板件Y的开放样板上通过R-02；没有连接器遮蔽区域数据。");
  const failure = source("case", "B 清洗失败案例（合成）", "失败案例：路线B曾在通孔连接器的遮蔽区域出现残留，复核显示清洁度不满足该案例要求。连接器材料批次为U。");
  const quote = (s: typeof customer) => ({ versionId: s.id, quote: s.text, start: 0 });
  const product = (name: string, s: typeof customer, method: string, conditions: string, min: number, max: number, valueKind: "typical" | "guaranteed") => ({
    productId: randomUUID(), specId: randomUUID(), name, results: [],
    parameters: [{ key: "residue", label: "残留指数", unit: "点", min, max, method, conditions, valueKind, citation: quote(s) }],
  });
  const A = product("合成A", tdsA, "R-01", "合成板件X / 对照工况", 14, 16, "guaranteed");
  const B = product("合成B", tdsB, "R-02", "合成板件Y / 实验工况", 4, 6, "typical");
  const input: WorkspaceInput = {
    proposalId: randomUUID(), edition: 1, revision: 1, scene, title: "连接器下方残留诊断（合成）",
    requirements: "", sections: [], instruction: "诊断残留，核对路线和关键追问。",
    task: "pcba-diagnosis", sources: [customer, tdsA, tdsB, success, failure], model: "offline", provider: "offline",
    productContext: { selected: [], discovered: [A, B] },
  };
  const proposed: WorkspaceResult = {
    summary: "A 明确排除，B 暂缓，暂没有可推荐路线。",
    facts: [{ label: "客户现象", text: "现行清洗后连接器下方偶见残留", citations: [quote(customer)] }],
    questions: [
      { question: "请提供实际连接器材料版本与同板遮蔽区和开放区的 R-01 复测记录。",
        reason: "若差异集中在遮蔽区，优先验证局部覆盖；若两区域普遍偏高，转查基线表现和样件差异。材料或方法仍不明确时，B 继续暂缓。", priority: "blocking" },
    ],
    comparison: "客户规定 R-01 上限 10 点。A 同口径保证值超限，B 的典型值来自不同方法与板件。",
    routes: [
      { label: "路线 A", productId: A.productId, rationale: "技术资料和客户要求使用相同工况和方法，可直接比较。",
        exclusions: "保证范围 14–16 点与 ≤10 点不相交。", counterEvidence: "A 的同条件保证下限已超过验收上限。",
        reconsiderWhen: "仅在有不同规格的有效同条件依据时重新比较。", citations: [quote(customer), quote(tdsA)], recordIds: [] },
      { label: "路线 B", productId: B.productId, rationale: "开放样板成功提供了线索，当前板件和验收方法不同。",
        exclusions: "遮蔽区适用性未确认，不能承诺效果。", counterEvidence: "已有连接器遮蔽区失败记录，成功案例无此区域资料。",
        reconsiderWhen: "核对客户连接器材料，并取得客户 R-01 的同条件结果。", citations: [quote(tdsB), quote(success), quote(failure)], recordIds: [] },
    ],
    validationPlan: [], chapters: [], nextActions: ["向客户补齐连接器资料和原始复测记录"],
    pcbaDiagnosis: {
      baseline: { observation: "现行清洗在连接器下方偶见残留，验收上限已知，材料版本和复测记录缺失。", citations: [quote(customer)] },
      hypotheses: [
        { explanation: "遮蔽区域现象可能与局部清洗覆盖有关", support: "客户描述集中于连接器下方，另有同类区域失败。",
          limitation: "失败例材料批次与本项目未核实，缺同板开放区对照。", discriminator: "用客户方法比较同板不同区域的原始记录。", citations: [quote(customer), quote(failure)] },
        { explanation: "样件差异或验收口径也可能造成观察差异", support: "客户尚未给出连接器版本或复测记录。",
          limitation: "现场描述指向局部，当前没有批次相关性数据。", discriminator: "按连接器版本核对复测方法与结果。", citations: [quote(customer)] },
      ],
      criteria: [{ key: "residue", label: "残留指数", operator: "lte", target: 10, unit: "点", conditions: "合成板件X / 对照工况", method: "R-01", citation: quote(customer) }],
      cases: [
        { outcome: "success", sourceConditions: "Y 开放样板，R-02", differences: "板件、方法均不同且无连接器遮蔽区", implication: "不能用来推出当前产品适用", citation: quote(success) },
        { outcome: "failure", sourceConditions: "带连接器的遮蔽区，材料批次 U", differences: "客户材料版本待查，无法认定是同种材料", implication: "优先要求遮蔽区同条件复测", citation: quote(failure) },
      ],
      decisions: [
        { routeIndex: 0, disposition: "exclude", decidingFactor: "同口径保证范围超出上限" },
        { routeIndex: 1, disposition: "hold", decidingFactor: "典型值不可比，遮蔽区另有失败证据" },
      ],
    },
  };
  return { input, proposed, customer, tdsA, tdsB, failure, success };
}

test("完整合成 PCBA 案例经 Pi 查证、检索反证和校验后输出取舍与关键追问", { timeout: 20000 }, async () => {
  const { input, proposed, customer, tdsA, tdsB, failure, success } = cleaningCase();
  const dir = await mkdtemp(join(tmpdir(), "pcba-diagnosis-"));
  const model: Model<"pcba-test"> = {
    id: "offline", name: "PCBA 离线协议", api: "pcba-test", provider: "offline", baseUrl: "",
    reasoning: false, input: ["text"], contextWindow: 32000, maxTokens: 8000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const calls: [string, Record<string, string>][] = [
    ["read_proposal", {}], ["read_project", {}], ["read_evidence", { versionId: customer.id }],
    ["inspect_products", {}], ["search_evidence", { query: "保证范围 典型范围" }],
    ["search_counterevidence", { query: "失败案例 成功案例 遮蔽区域" }],
  ];
  const events: { type: string; payload: any }[] = [];
  let skippedSearch = false;
  let proposedWrongRoute = false;
  let requests = 0;
  const stream = (_model: unknown, context: { messages: {role: string}[] }) => {
    requests++;
    let call: (typeof calls)[number] | undefined = calls.at(context.messages.filter(m => m.role === "toolResult").length);
    const candidate = structuredClone(proposed);
    if (call?.[0] === "search_counterevidence" && !skippedSearch) {
      call = undefined;
      skippedSearch = true;
    } else if (!call && !proposedWrongRoute) {
      candidate.pcbaDiagnosis!.decisions[0].disposition = "advance";
      proposedWrongRoute = true;
    }
    const message: AssistantMessage = {
      role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
      stopReason: call ? "toolUse" : "stop",
      content: call
        ? [{ type: "toolCall", id: "pcba-" + requests, name: call[0], arguments: call[1] }]
        : [{ type: "text", text: JSON.stringify(candidate) }],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };
    const events = createAssistantMessageEventStream();
    events.push({ type: "start", partial: message });
    events.push({ type: "done", reason: call ? "toolUse" : "stop", message });
    return events;
  };
  const models = createModels();
  models.setProvider(createProvider({ id: model.provider, models: [model],
    auth: { apiKey: { name: "offline", resolve: async () => ({ auth: {} }) } }, api: { stream, streamSimple: stream },
  }));
  const ranges = () => events.filter(e => e.type === "evidence_read").map(e => e.payload);
  try {
    const { result } = await runWorkspaceAgent(input, {
      path: join(dir, "session.sqlite"), signal: new AbortController().signal,
      assertCurrent: async () => {}, beforeRequest: async () => { assert.ok(requests < 10); },
      event: async (type, payload) => { events.push({ type, payload }); },
      inspectProducts: async () => input.productContext,
      readVersions: async () => new Set(ranges().map(r => r.versionId)), readRanges: async () => ranges(),
      hasCounterevidenceSearch: async () => events.some(e => e.type === "tool_completed" && e.payload.name === "search_counterevidence"),
      provider: { models, modelId: model.id, provider: model.provider },
    });
    assert.deepEqual(events.filter(e => e.type === "tool_completed").map(e => e.payload.name), calls.map(c => c[0]));
    const rejections = events.filter(e => e.type === "validation_rejected");
    assert.equal(rejections.length, 2);
    assert.match(rejections[0].payload.issues[0], /须调用 search_counterevidence/);
    assert.match(rejections[1].payload.issues[0], /关键条件明确不符/);
    assert.deepEqual(new Set(ranges().map(r => r.versionId)), new Set([customer, tdsA, tdsB, failure, success].map(s => s.id)));
    assert.deepEqual(result.pcbaDiagnosis!.decisions.map(d => d.disposition), ["exclude", "hold"]);
    assert.deepEqual(pcbaComparisons(input, result).map(p => p.fromCustomer[0].status), ["mismatch", "unknown"]);
    assert.equal(result.pcbaDiagnosis!.hypotheses.length, 2);
    assert.match(result.questions[0].reason, /B 继续暂缓/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("PCBA 候选拒绝漏查案例、未读反证、非客户判据和不具可比依据的推进决定", () => {
  const { input, proposed, tdsA, failure } = cleaningCase();
  const read = new Set(input.sources.map(s => s.id));
  const spans = input.sources.map(s => ({ versionId: s.id, start: 0, length: s.text.length }));
  const parse = (data: WorkspaceResult, ranges = spans) => parseWorkspaceResult(JSON.stringify(data), input, read, ranges);
  assert.deepEqual(parse(proposed), proposed);
  const missing = structuredClone(proposed);
  missing.pcbaDiagnosis!.cases.pop();
  assert.throws(() => parse(missing), /逐份核对已选案例/);
  assert.throws(() => parse(proposed, spans.filter(s => s.versionId !== failure.id)), /实际已读取片段/);
  const wrongSource = structuredClone(proposed);
  wrongSource.pcbaDiagnosis!.criteria[0].citation = { versionId: tdsA.id, quote: tdsA.text, start: 0 };
  assert.throws(() => parse(wrongSource), /须引用客户原文/);
  const unverified = structuredClone(proposed);
  unverified.pcbaDiagnosis!.decisions[1].disposition = "advance";
  assert.throws(() => parse(unverified), /只能暂缓或排除/);
});

test("原 PCBA 诊断复用客户判据，为 B 的疑点分别设计同板遮蔽和开放区对照", () => {
  const { input, proposed, customer } = cleaningCase();
  const route = { id: randomUUID(), revision: 1, label: "路线 B" };
  const { plan, protocol } = pcbaTrial(customer, route.id);
  input.task = "pcba-validation";
  input.pcbaFollowup = { stage: "validation", route, diagnosisId: randomUUID(), decision: "暂缓",
    counterEvidence: proposed.routes![1].counterEvidence, questions: proposed.questions, criteria: proposed.pcbaDiagnosis!.criteria };
  input.projectContext = { records: [{ ...route, kind: "recommendation", status: "candidate" }] };
  input.sources.push(protocol);
  const read = new Set(input.sources.map(s=>s.id));
  const parse = (candidate: WorkspaceResult) => parseWorkspaceResult(JSON.stringify(candidate), input, read);
  assert.deepEqual(parse(plan).validationPlan[0].criteria?.map(c => c.key), ["shielded","open"]);
  const wrong = structuredClone(plan);
  wrong.validationPlan[0].criteria![0].target = "12";
  assert.throws(() => parse(wrong), /沿用原诊断/);
  wrong.validationPlan[0].criteria![0].target = "10";
  wrong.validationPlan[0].method = "R-02";
  assert.throws(() => parse(wrong), /已有客户方法/);
});

test("PCBA 同一计划逐次重评，缺测和未确认均暂缓，确认后按同等合格产出计算", async () => {
  const { input, customer } = cleaningCase();
  const routeId = randomUUID(), planId = randomUUID();
  const { plan, review, protocol, trial, trialCitation, report, readings } = pcbaTrial(customer, routeId);
  input.task = "pcba-review";
  input.sources.push(protocol, trial, report);
  const proposal = { id: input.proposalId, edition: 1 };
  const actor = randomUUID();
  const record = (data: ProjectData, status: ProjectRecord["status"], id = randomUUID()): ProjectRecord =>
    ({ id, kind: data.kind, data, status, created_by: actor, revision: 1, dependencies: [] });
  const route = record({ kind: "recommendation", label: "路线 B", productId: null, rationale: "须核对遮蔽区",
    exclusions: "局部残留超过阈值", counterEvidence: "存在遮蔽区失败", reconsiderWhen: "同板复测",
    citations: [trialCitation], caseComparisons: [], decision: "candidate", validationRequired: true }, "candidate", routeId);
  const planDraft = plan.validationPlan[0];
  const confirmedPlan = record({ kind: "test_plan", label: planDraft.task, objective: planDraft.acceptance,
    recommendationId: routeId, method: planDraft.method!, conditions: planDraft.conditions!,
    sampleBatch: planDraft.sampleBatch!, control: planDraft.control!, repeats: planDraft.repeats!, criteria: planDraft.criteria!,
    citations: planDraft.citations! }, "confirmed", planId);
  const runs = readings.map(([shielded, open], i) => record({
    kind: "test_run", label: "验证 " + (i + 1), planId, method: "R-01", conditions: "合成板件X / 对照工况",
    sampleBatch: "X-M", rawNotes: "配对复测", citations: [trialCitation],
    measurements: [{ key: "shielded", value: shielded, unit: "点", note: "" }, { key: "open", value: open, unit: "点", note: "" }],
  }, "candidate"));
  const conclusion = record({ kind: "conclusion", label: "限合成条件可推进", runId: runs[0].id,
    recommendationId: routeId, scope: review.pcbaReview!.scope, interpretation: "同板两部位均满足判据", citations: [trialCitation] }, "confirmed");
  const follow = async (extra: ProjectRecord[]) => loadPcbaFollowup("review", { routeId, basisId: planId }, proposal, actor,
    projectProjection([route,confirmedPlan,...extra]), input.sources, { query: async () => [] });
  const partial = await follow([runs[0]]);
  const unconfirmed = await follow(runs);
  const final = await follow([...runs,conclusion]);
  assert.equal(partial.stage, "review");
  assert.equal(unconfirmed.stage, "review");
  assert.equal(final.stage, "review");
  assert.equal(partial.disposition, "hold");
  assert.equal(unconfirmed.disposition, "hold");
  assert.equal(final.disposition, "advance");
  const incomparable = structuredClone(runs[2]);
  if (incomparable.data.kind === "test_run") incomparable.data.method = "R-02";
  assert.deepEqual(await follow([runs[0], runs[1], incomparable, conclusion]).then(r => r.stage === "review" && [r.disposition,r.progress.comparable]), ["hold",2]);
  const failed = structuredClone(runs[2]);
  if (failed.data.kind === "test_run") failed.data.measurements[0].value = "11";
  assert.equal(await follow([runs[0], runs[1], failed]).then(r => r.stage === "review" && r.disposition), "exclude");
  input.pcbaFollowup = partial;
  const ids = new Set(input.sources.map(s=>s.id));
  assert.throws(() => parseWorkspaceResult(JSON.stringify(review),input,ids), /须沿用试验判定/);
  input.pcbaFollowup = final;
  const cost = parseWorkspaceResult(JSON.stringify(review),input,ids).pcbaReview!.cost!;
  const { calculation } = pcbaValueComparison(cost);
  assert.equal(calculation?.baseline, "2500.00");
  assert.equal(calculation?.candidate, "2420.00");
  assert.equal(calculation?.baselineUnit, "2.500000");
  assert.equal(calculation?.candidateUnit, "2.420000");
  assert.equal(calculation?.difference, "80.00");
  assert.match(calculation!.claim, /不得声称已节省/);
  assert.equal(pcbaValueComparison({...cost,candidate:{...cost.candidate,qualifiedOutput:"900"}}).calculation, null);
  assert.equal(pcbaValueComparison({...cost,candidate:{...cost.candidate,period:"另一期间"}}).calculation, null);
  const invented = structuredClone(review);
  invented.pcbaReview!.cost!.candidate.items[0].amount = "1900";
  assert.throws(() => parseWorkspaceResult(JSON.stringify(invented),input,ids), /使用原文中的数字/);
});
