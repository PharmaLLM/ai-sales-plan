import {workspaceProducts} from "../server/workspace.js";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import mammoth from "mammoth";
import { pool, rows, parse, tx } from "../server/db.js";
import { hash, passwordHash } from "../server/security.js";
import { storage } from "../server/storage.js";
import { roleLabels } from "../shared/workflow.js";
import { verifyProjectBrowser } from "./project-browser.js";

const roles = [
  "engineer",
  "chemist",
  "compliance",
  "finance",
  "quality",
  "legal",
  "leader",
  "outsider",
] as const;
type ScenarioRole = (typeof roles)[number];
export type ScenarioAccounts = Record<
  ScenarioRole,
  { id: string; email: string; password: string }
>;
type Client = { id: string; cookie: string; csrf: string };

export function projectHttp(base: string) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base))
    throw new Error("仅允许本机验收");
  async function request(
    client: Client | null,
    route: string,
    method = "GET",
    body?: unknown,
  ) {
    return fetch(base + "/api" + route, {
      method,
      headers: {
        origin: base,
        cookie: client?.cookie || "",
        "x-csrf-token": client?.csrf || "",
        "content-type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15000),
    });
  }
  async function call(
    client: Client | null,
    route: string,
    method = "GET",
    body?: unknown,
  ) {
    const response = await request(client, route, method, body);
    const data = await response.json();
    assert.ok(
      response.ok,
      `${method} ${route} ${response.status}: ${JSON.stringify(data)}`,
    );
    return data;
  }
  async function status(
    client: Client,
    expectedStatus: number,
    route: string,
    method = "GET",
    body?: unknown,
  ) {
    const response = await request(client, route, method, body);
    assert.equal(response.status, expectedStatus, await response.text());
  }
  async function login(
    account: ScenarioAccounts[ScenarioRole],
  ): Promise<Client> {
    const response = await request(null, "/login", "POST", {
      email: account.email,
      password: account.password,
    });
    assert.equal(
      response.status,
      200,
      "无法登录合成演示账号，请检查应用与演示库是否一致",
    );
    const user = await response.json();
    assert.equal(user.id, account.id);
    return {
      id: user.id,
      cookie: response.headers.get("set-cookie")!.split(";")[0],
      csrf: user.csrf,
    };
  }
  return { request, call, status, login };
}

export async function createScenarioAccounts(): Promise<ScenarioAccounts> {
  const accounts = {} as ScenarioAccounts;
  const inserts = roles.map((role) => {
    const id = randomUUID(),
      email = `project-${role}-${id}@example.test`,
      password = randomBytes(24).toString("hex");
    accounts[role] = { id, email, password };
    const label = role === "outsider" ? "未分派工程师" : roleLabels[role];
    return [
      id,
      email,
      `合成演示 · ${label}`,
      passwordHash(password),
      JSON.stringify([role === "outsider" ? "engineer" : role]),
    ];
  });
  await tx(async (db) => {
    for (const args of inserts)
      await db.execute(
        "INSERT INTO sp_users(id,email,name,password_hash,roles) VALUES (?,?,?,?,?)",
        args,
      );
  });
  return accounts;
}

export async function removeScenarioAccounts(accounts: ScenarioAccounts) {
  await tx(async (db) => {
    for (const { id } of Object.values(accounts)) {
      await db.execute("DELETE FROM sp_review_assignments WHERE owner_id=?", [
        id,
      ]);
      await db.execute("DELETE FROM sp_sessions WHERE user_id=?", [id]);
      await db.execute("DELETE FROM sp_audit_logs WHERE actor_id=?", [id]);
      await db.execute("DELETE FROM sp_users WHERE id=?", [id]);
    }
  });
}

export async function runProjectScenario({
  base,
  mode,
  accounts,
  browser = false,
  ai = false,
}: {
  base: string;
  mode: "verify" | "work" | "approved";
  accounts: ScenarioAccounts;
  browser?: boolean;
  ai?: boolean;
}) {
  const { request, call, status, login } = projectHttp(base);
  const docs: string[] = [],
    checks: string[] = [];
  const clients = {} as Record<string, Client>;
  let proposal = "",
    customer = "",
    candidateId: string | null = null;
  const title =
    mode === "work"
      ? "合成售前演示 · 工作版"
      : mode === "approved"
        ? "合成售前演示 · 批准交付版"
        : "三批完整专业与商务闭环验收";
  async function source(kind: string, text: string, privateDoc = false) {
    const id = randomUUID(),
      versionId = randomUUID();
    docs.push(id);
    const f = await storage.put("documents", Buffer.from(text));
    await pool.execute(
      "INSERT INTO sp_documents(id,title,kind,proposal_id,created_by) VALUES (?,?,?,?,?)",
      [
        id,
        `合成${kind}验收资料`,
        kind,
        privateDoc ? proposal : null,
        clients.engineer.id,
      ],
    );
    await pool.execute(
      "INSERT INTO sp_document_versions(id,document_id,version,filename,sha256,storage_provider,storage_key,byte_size,text_content,parse_notes,status,allow_model,created_by) VALUES (?,?,1,'synthetic.txt',?,?,?,?,?,?,'published',TRUE,?)",
      [
        versionId,
        id,
        f.sha256,
        f.provider,
        f.key,
        f.size,
        text,
        JSON.stringify({ synthetic: true, fixture: true }),
        clients.engineer.id,
      ],
    );
    return { versionId, quote: text, start: 0 };
  }
  async function state(c = clients.engineer) {
    return call(c, `/proposals/${proposal}/project`);
  }
  async function save(data: any, dependencies: any[] = [], old?: any) {
    const s = await state();
    return call(
      clients.engineer,
      `/proposals/${proposal}/project/records`,
      "POST",
      {
        requestId: randomUUID(),
        expectedEdition: s.edition,
        expectedProjectRevision: s.revision,
        id: old?.id || randomUUID(),
        expectedRevision: old?.revision || 0,
        dependencies,
        data,
      },
    );
  }
  async function confirm(
    id: string,
    client = clients.chemist,
    decision = "confirmed",
  ) {
    const s = await state(),
      r = s.records.find((r: any) => r.id === id);
    return call(
      client,
      `/proposals/${proposal}/project/records/${id}/confirm`,
      "POST",
      {
        requestId: randomUUID(),
        expectedEdition: s.edition,
        expectedProjectRevision: s.revision,
        expectedRevision: r.revision,
        decision,
        note: "独立核对合成软件验收记录，仅验证工程流程",
      },
    );
  }
  async function record(id: string) {
    return (await state()).records.find((r: any) => r.id === id);
  }

  try {
    for (const role of roles) clients[role] = await login(accounts[role]);
    const e = clients.engineer;
    customer = (
      await call(e, "/customers", "POST", {
        name: "三批闭环合成客户",
        industry: "合成清洗与材料评估",
        contact: "",
      })
    ).id;
    proposal = (
      await call(e, "/proposals", "POST", {
        title,
        customerId: customer,
        scene: "合成应用问题，不构成真实工艺建议",
      })
    ).id;
    const path = `/proposals/${proposal}/project`;
    await pool.execute(
      "INSERT INTO sp_review_assignments(owner_id,chemist_id,compliance_id,leader_id,revision) VALUES (?,?,?,?,1) ON CONFLICT(owner_id) DO NOTHING",
      [e.id, clients.chemist.id, clients.compliance.id, clients.leader.id],
    );
    const customerSource = await source(
        "customer",
        "【合成客户资料】需核实材料和验收边界，仅用于软件验收。",
        true,
      ),
      tds = await source(
        "tds",
        "【合成技术说明】样板路线仅用于比较合成指标，客户适用性必须按固定样品、方法和工况验证，不提供真实性能保证。",
      ),
      sds = await source(
        "sds",
        "【合成安全说明】真实危险分类、人员防护、废弃处置和合规要求须由专业人员核实，仅用于软件验收。",
      ),
      long = await source(
        "application",
        "普通段落。".repeat(4000) + "后段反证：合成条件Z不支持迁移。 ",
      );
    const p = await call(e, `/proposals/${proposal}`);
    p.body.requirements = "工业清洗路线筛选，比较同批次清洗指标与同等处理量成本，确认现场验收边界";
    const chapters = [
      "客户希望在保持合格处理量的前提下评估清洗路线。双方应书面确认验收代表、材料清单与现场验收方法。",
      "本次仅比较 SYN-S1 样品、SYN-M1 方法、SYN-C1 工况下的合成指数。单次下限为 10 合成单位，不同工况需重新验证。",
      "优先安排路线 B 的现场复核。路线 A 读数为 8，低于下限，已排除。结论仅用于路线筛选，不指定商品型号。",
      "同一期处理 1,000 单位，基线成本 2,500 元，候选成本 2,420 元。等效是假设，80 元为条件差额，实际收益待现场核实。",
      "路线 B 三次合成读数为 12、11、13，均达到下限。现场应先确认材料、方法及验收方，再按双方约定的判据复验。",
      "本样例不提供实际操作参数。正式使用前由专业人员核对有效安全资料、人员防护与废弃处置要求。"
    ];
    p.body.sections = p.body.sections.map((s: any, i: number) => ({
      ...s,
      content: chapters[i],
      evidence: "合成评估，仅限约定样品和方法，不构成现场保证。",
      citations: [i === 5 ? sds : tds],
    }));
    await call(e, `/proposals/${proposal}`, "PUT", {
      expectedRevision: p.revision,
      body: p.body,
    });
    await status(clients.outsider, 404, path);
    const fact = await save({
      kind: "fact",
      label: "材料边界",
      statement: "实际材料待客户确认",
      value: null,
      unit: "",
      conditions: "合成工况",
      origin: "customer",
      sourceNote: "合成客户问卷",
      citations: [customerSource],
    });
    await confirm(fact.id, e);
    const f = await record(fact.id);
    const recData = (name: string, decision = "selected") => ({
      kind: "recommendation",
      label: name,
      productId: null,
      rationale: name==="路线B"?"同批次按约定下限逐次比较，现场仍需复核。":"评估基线路线的适用性。",
      exclusions: decision==="excluded"?"读数 8 低于约定下限 10，保留失败记录。":"条件不一致时排除",
      counterEvidence: "须保留失败及限制",
      decision,
      validationRequired: true,
      citations: [tds],
    });
    await status(e,422,path+"/records","POST",{
      requestId:randomUUID(),expectedEdition:1,expectedProjectRevision:(await state()).revision,
      id:randomUUID(),expectedRevision:0,dependencies:[],data:{...f.data,citations:[tds],origin:"customer"}
    });
    const a = await save(recData("路线A"), [
      { id: f.id, revision: f.revision },
    ]);
    await confirm(a.id);
    const planData = (id: string, label: string) => ({
      kind: "test_plan",
      label,
      recommendationId: id,
      objective: "比较合成指标",
      sampleBatch: "SYN-S1",
      method: "SYN-M1",
      conditions: "SYN-C1",
      control: "合成基线对照",
      repeats: 3,
      criteria: [
        {
          key: "metric",
          label: "合成指数",
          unit: "合成单位",
          operator: "gte",
          target: "10",
        },
      ],
      citations: [tds],
    });
    const pa = await save(planData(a.id, "A验证计划"));
    await status(e, 403, `${path}/records/${pa.id}/confirm`, "POST", {
      requestId: randomUUID(),
      expectedEdition: 1,
      expectedProjectRevision: (await state()).revision,
      expectedRevision: 1,
      decision: "confirmed",
      note: "不得自己确认专业计划",
    });
    await confirm(pa.id);
    const runData = (planId: string, value: string | null) => ({
      kind: "test_run",
      label: `原始结果${value ?? "缺测"}`,
      planId,
      sampleBatch: "SYN-S1",
      method: "SYN-M1",
      conditions: "SYN-C1",
      rawNotes: "合成原始记录；非真实化工结果",
      measurements: [
        {
          key: "metric",
          value,
          unit: "合成单位",
          note: "原始值保留，不作统计显著性推断",
        },
      ],
      citations: [],
    });
    const ra = await save(runData(pa.id, "8"));
    assert.equal((await record(ra.id)).calculation.outcome, "fail");
    const ca = await save({
      kind: "conclusion",
      label: "A不支持",
      runId: ra.id,
      recommendationId: a.id,
      scope: "仅对SYN-M1/C1/S1有效",
      interpretation: "合成指标未达到判据，停止A路线推荐",
      citations: [],
    });
    await confirm(ca.id);
    assert.equal((await record(a.id)).blocked, true);
    await status(e, 422, path + "/records", "POST", {
      requestId: randomUUID(),
      expectedEdition: 1,
      expectedProjectRevision: (await state()).revision,
      id: ca.id,
      expectedRevision: 2,
      dependencies: [],
      data: { ...(await record(ca.id)).data, interpretation: "试图覆盖失败" },
    });
    const oldA = await record(a.id);
    await save({ ...oldA.data, decision: "excluded" }, oldA.dependencies, oldA);
    assert.equal((await record(a.id)).blocked, true);
    const b = await save(recData("路线B"), [
      { id: f.id, revision: f.revision },
    ]);
    await confirm(b.id);
    const pb = await save(planData(b.id, "B验证计划"));
    await confirm(pb.id);
    const rb = await save(runData(pb.id, "12"));
    const cb = await save({
      kind: "conclusion",
      label: "B有限通过",
      runId: rb.id,
      recommendationId: b.id,
      scope: "仅对固定合成条件有效，不能外推",
      interpretation: "合成判据通过，真实现场需另行验证",
      citations: [tds],
    });
    const partial=(await record(pb.id)).progress;
    assert.equal(partial.comparable,1);
    assert.equal(partial.passed,false);
    const incomplete=await call(e,"/proposals/"+proposal+"/precheck");
    assert.ok(incomplete.blockers.some((item:any)=>item.recordId===pb.id && item.message.includes("1/3")));
    await status(clients.chemist,422,path+"/records/"+cb.id+"/confirm","POST",{
      requestId:randomUUID(),expectedEdition:1,expectedProjectRevision:(await state()).revision,
      expectedRevision:1,decision:"confirmed",note:"单次达标不能作为计划通过依据"
    });
    await save(runData(pb.id,"11"));
    await save(runData(pb.id,"13"));
    assert.equal((await record(pb.id)).progress.passed,true);
    await confirm(cb.id);
    checks.push(
      "应用事实、路线A失败保留并阻断、路线B计划独立确认/原始值/技术结论与依赖闭环",
    );
    checks.push("技术资料不能误标客户，1/3 试验定位计划并阻止通过，补齐 3 次后独立确认");
    const q = await save({
      kind: "question",
      label: "阻断追问",
      question: "确认验收方？",
      reason: "决定验收口径",
      blocking: true,
      resolved: false,
      answer: "",
      sourceNote: "",
      citations: [],
    });
    const value = await save({
      kind: "value",
      label: "客户价值情景",
      basis: "同等合格处理量1000单位，待证明等效",
      period: "同一期",
      currency: "CNY",
      equivalence: "assumed",
      assumptions: "本例只比较条件成本",
      outputQuantity: "1000",
      baseline: [
        { label: "基线应用总成本", amount: "2500", source: "合成底稿" },
      ],
      candidate: [
        { label: "候选应用总成本", amount: "2420", source: "合成底稿" },
      ],
      citations: [],
    });
    assert.equal((await record(value.id)).calculation.difference, "80.00");
    const commercial = await save({
      kind: "commercial",
      label: "内部商务底稿",
      mode: "quote",
      currency: "CNY",
      quantity: "1000",
      netUnitPrice: "24",
      unitCost: "18",
      discount: "100",
      specialExpense: "500",
      validUntil: "2099-01-01",
      publicTerms: "公开合成报价条件，仅限固定范围",
      internalNotes: "PRIVATE-PROFIT-NOTES-DO-NOT-EXPORT",
      sourceNote: "合成不含税成本及专项费用，各项不重复扣减",
      supplyCommitment: true,
      legalException: true,
      citations: [],
    });
    assert.equal(
      (await record(commercial.id)).calculation.contribution,
      "5400.00",
    );
    const config = {
      requestId: randomUUID(),
      expectedEdition: 1,
      expectedProjectRevision: (await state()).revision,
      financeId: clients.finance.id,
      qualityId: clients.quality.id,
      legalId: clients.legal.id,
    };
    await call(e, path + "/reviewers", "PUT", config);
    assert.ok(
      (await call(clients.finance, "/proposals")).some(
        (x: any) => x.id === proposal,
      ),
    );
    const obligation = await save({
      kind: "task",
      label: "交付后核对义务",
      description: "核对合成客户接收确认，不改变专业结论",
      assigneeId: clients.quality.id,
      dueOn: "2099-01-01",
      done: false,
      completionNote: "",
      citations: [],
    });
    assert.ok(
      (await call(clients.quality, "/inbox")).projectTasks.some(
        (x: any) => x.id === obligation.id,
      ),
    );
    if (mode === "verify") {
      const expired = await save({
        kind: "task", label: "逾期协作样例", description: "核对补充材料",
        assigneeId: clients.quality.id, dueOn: "2000-01-01", done: false, completionNote: "", citations: [],
      });
      const inbox = await call(clients.quality, "/inbox");
      assert.deepEqual(inbox.projectTasks.slice(0, 2).map((task: any) => [task.id, task.deadline]), [
        [expired.id, "overdue"], [obligation.id, null],
      ]);
      checks.push("协作待办按期限排序并标记逾期");
    }
    assert.ok(
      !(await state(clients.chemist)).records.some(
        (r: any) => r.kind === "commercial",
      ),
    );
    assert.ok(
      (await state(clients.finance)).records.some(
        (r: any) => r.kind === "commercial",
      ),
    );
    await status(
      clients.chemist,
      404,
      `${path}/records/${commercial.id}/history`,
    );
    const text = JSON.stringify(
      await call(clients.chemist, `/proposals/${proposal}`),
    );
    assert.ok(!text.includes("PRIVATE-PROFIT"));
    const found = await call(e, path + "/evidence-search", "POST", {
      query: "后段反证",
      versionIds: [long.versionId],
    });
    assert.ok(found.matches.some((m: any) => m.start > 12000));
    checks.push(
      "长文后段定位、客户价值80元/3.2%复算、内部收入/毛利/贡献复算及跨角色底稿隔离",
    );
    const s = await state(),
      hypothesisId = randomUUID(),
      body = {
        requestId: randomUUID(),
        expectedEdition: 1,
        expectedProjectRevision: s.revision,
        id: hypothesisId,
        expectedRevision: 0,
        dependencies: [],
        data: {
          kind: "hypothesis",
          label: "假设记录",
          statement: "仍为待验证解释",
          support: "已有观察",
          counterEvidence: "保留反证",
          citations: [],
        },
      };
    const saved = await call(e, path + "/records", "POST", body);
    assert.deepEqual(await call(e, path + "/records", "POST", body), saved);
    await status(e, 409, path + "/records", "POST", {
      ...body,
      requestId: randomUUID(),
    });
    await status(e, 409, path + "/records", "POST", {
      ...body,
      data: { ...body.data, statement: "不同内容" },
    });
    const submit = {
      expectedRevision: 2,
      note: "合成软件验收，固定专业依据和商务口径后进入独立审核",
      assignments: {
        chemist: clients.chemist.id,
        compliance: clients.compliance.id,
        leader: clients.leader.id,
      },
    };
    if (mode === "verify") await verifyTaskHandoffs({
      base, proposal, clients, questionId:q.id, source:customerSource, checks,
    });
    if (browser) await verifyProjectBrowser(base, proposal, clients, checks);
    if (mode !== "work") {
      const question = await record(q.id);
      await save({
        ...question.data,
        resolved: true,
        answer: "由合成客户质量代表核对",
        sourceNote: "合成确认记录",
      }, [], question);
    }
    const conflictData = (value: string) => ({
      kind: "fact",
      label: "冲突指标",
      attributeKey: "alignment-metric",
      statement: "合成现场读数",
      value,
      unit: "合成单位",
      conditions: "同一合成工况",
      origin: "observation",
      sourceNote: "合成核对记录",
      citations: [],
    });
    const left = await save(conflictData("1")),
      right = await save(conflictData("2"));
    await confirm(left.id, e);
    await confirm(right.id, e);
    assert.equal((await state()).conflicts.length, 1);
    await status(e, 422, `/proposals/${proposal}/submit`, "POST", submit);
    await confirm(right.id, e, "rejected");
    assert.equal((await state()).conflicts.length, 0);
    checks.push("显式属性/单位/工况的事实冲突识别、正式送审阻断及否决后解除");
    const caseSource = await source(
      "case",
      "【合成失败案例】原方法M0、条件C0下失败，不能推断当前方法M1有效。",
      true,
    );
    const caseRoute = await save({
      ...recData("案例比较候选", "candidate"),
      reconsiderWhen: "取得当前工况验证后重新考虑",
      caseComparisons: [
        {
          sourceVersionId: caseSource.versionId,
          outcome: "failure",
          sourceConditions: "M0/C0",
          targetConditions: "M1/C1",
          differences: "方法和条件不同，须重新验证",
        },
      ],
      citations: [caseSource],
    });
    assert.equal((await record(caseRoute.id)).data.caseComparisons.length, 1);
    checks.push("案例类来源绑定、失败案例与当前条件差异的独立保存");
    if (ai) {
      const task = await call(
        e,
        `/proposals/${proposal}/workspace/runs`,
        "POST",
        {
          requestKey: randomUUID(),
          expectedEdition: 1,
          expectedRevision: 2,
          versionIds: [customerSource.versionId, tds.versionId, long.versionId],
          consent: true,
          instruction:
            (mode === "work"
              ? "【预先生成的合成演示候选】准备一条可供负责人确认的客户资料事实，引用客户资料完整原文，start为0。"
              : "") +
            "读取方案、read_project中的专业对象与确定性试验结果，核对路线A已经失败且被排除、路线B结论适用范围。检索长文中的后段反证，给出下一步与客户价值的有条件解释。引用使用真实整份原文偏移。不要输出正文章节，不读取内部利润底稿。",
        },
      );
      let run: any;
      for (let i = 0; i < 300; i++) {
        run = (await call(e, `/proposals/${proposal}/workspace`)).runs.find(
          (r: any) => r.id === task.id,
        );
        if (!["queued", "running"].includes(run.status)) break;
        await new Promise((r) => setTimeout(r, 1000));
      }
      assert.equal(run.status, "completed", run.error);
      assert.ok(
        run.events.some(
          (x: any) =>
            x.type === "tool_completed" && x.payload.name === "read_project",
        ),
      );
      const [savedInput] = await rows(
        "SELECT input_snapshot FROM sp_workspace_runs WHERE id=?",
        [task.id],
      );
      assert.ok(!JSON.stringify(savedInput).includes("PRIVATE-PROFIT"));
      assert.ok(!JSON.stringify(run.result).includes("PRIVATE-PROFIT"));
      checks.push(
        "真实模型读取专业对象、失败/通过结论、长文反证和客户价值，内部底稿不进入模型上下文",
      );
      candidateId = run.id;
      if (mode === "work")
        assert.ok(
          run.canApply &&
            run.result.facts.some((f: any) =>
              f.citations.every(
                (c: any) => c.versionId === customerSource.versionId,
              ),
            ),
          "演示候选须包含可采用的事实",
        );
      if (mode === "verify")
        await writeFile(
          "data/qa/project/real-agent.json",
          JSON.stringify(
            {
              modelRequests: run.modelRequests,
              result: run.result,
              synthetic: true,
            },
            null,
            2,
          ),
        );
    }
    const summary = {
      id: proposal,
      title,
      sourceId: tds.versionId,
      questionId: q.id,
      evidenceRecordId: cb.id,
      candidateId,
    };
    if (mode === "work") {
      assert.equal((await call(e, "/proposals/"+proposal+"/precheck")).blockers[0].recordId,q.id);
      assert.ok((await call(e,"/inbox")).actions.some((a:any)=>a.recordId===q.id));
      await status(e, 422, `/proposals/${proposal}/submit`, "POST", submit);
      return {
        entry: { ...summary, revision: 2, approvalId: null, artifactHash: null },
        checks,
        bytes: null,
      };
    }
    const approvalPath = `/proposals/${proposal}`;
    if (mode === "verify") {
      await call(e, approvalPath + "/submit", "POST", submit);
      const first = (await call(e, approvalPath)).requests[0];
      await call(e,approvalPath+"/withdraw","POST");
      await call(e,approvalPath+"/submit","POST",submit);
      const reopened=(await call(e,approvalPath)).requests[0];
      const chemistStep=reopened.steps.find((step:any)=>step.role==="chemist");
      await call(clients.chemist,approvalPath+"/decide","POST",{
        stepId:chemistStep.id,decision:"changes_requested",comment:"请补充适用工况限制",sectionIndex:0,
      });
      checks.push("退回意见固定到第一章，保留上一轮送审内容");
      const draft = await call(e, approvalPath);
      assert.equal(draft.requests[0].steps.find((step:any)=>step.id===chemistStep.id).sectionIndex,0);
      draft.body.sections[0].content += "\n本轮新增工况限制。";
      await call(e, approvalPath, "PUT", { expectedRevision: draft.revision, body: draft.body });
      submit.expectedRevision = draft.revision + 1;
      const archived = await call(clients.chemist, approvalPath + "/approvals/" + first.id);
      assert.equal(archived.revision, draft.revision);
      assert.ok(!archived.body.sections[0].content.includes("本轮新增工况限制"));
    }
    await call(e, approvalPath + "/submit", "POST", submit);
    let loaded = await call(e, `/proposals/${proposal}`),
      approval = loaded.requests[0];
    assert.equal(approval.steps.length, 6);
    const snapshotPath = `/proposals/${proposal}/approvals/${approval.id}`;
    const frozen = await call(clients.chemist, snapshotPath);
    assert.equal(frozen.revision, approval.revision);
    assert.ok(!JSON.stringify(frozen).includes("PRIVATE-PROFIT"));
    await status(clients.outsider, 404, snapshotPath);
    const waiting = await call(clients.finance, "/inbox"), financeStep = approval.steps.find((s: any) => s.role === "finance");
    assert.ok(waiting.waitingReviews.some((item: any) => item.step_id === financeStep.id));
    assert.ok(!waiting.reviews.some((item: any) => item.step_id === financeStep.id));
    if (browser) {
      await verifyProjectBrowser(base, proposal, clients, checks, "waiting-review");
      await verifyProjectBrowser(base, proposal, clients, checks, "technical-review");
    }
    const decide = async (role: string) => {
      const p = await call(clients[role], `/proposals/${proposal}`),
        step = p.requests[0].steps.find((s: any) => s.role === role);
      return call(clients[role], `/proposals/${proposal}/decide`, "POST", {
        stepId: step.id,
        decision: "approved",
        comment: "独立核对合成软件验收，不作专业质量签收",
      });
    };
    await status(
      clients.finance,
      409,
      `/proposals/${proposal}/decide`,
      "POST",
      { stepId: financeStep.id, decision: "approved", comment: "前序未通过" },
    );
    await decide("chemist");
    await decide("compliance");
    await decide("quality");
    assert.equal(
      (await call(e, `/proposals/${proposal}`)).requests[0].steps.find(
        (s: any) => s.role === "finance",
      ).status,
      "waiting",
    );
    await decide("legal");
    const ready = await call(clients.finance, "/inbox");
    assert.ok(ready.reviews.some((item: any) => item.step_id === financeStep.id));
    assert.ok(!ready.waitingReviews.some((item: any) => item.step_id === financeStep.id));
    checks.push("财务待办随前序完成从等待转为可办理");
    await decide("finance");
    if (browser) await verifyProjectBrowser(base, proposal, clients, checks, "final-review");
    await decide("leader");
    loaded = await call(e, `/proposals/${proposal}`);
    assert.equal(loaded.status, "APPROVED");
    approval = loaded.requests[0];
    const delivery = {
      requestId: randomUUID(),
      approvalId: approval.id,
      recipient: "合成客户接收人",
      channel: "人工演示渠道",
      deliveredAt: new Date().toISOString(),
      note: "合成实际交付登记，无外部发送",
    };
    await status(e, 422, path + "/deliveries", "POST", delivery);
    const file = await request(e, `/proposals/${proposal}/export.docx`);
    assert.equal(file.status, 200);
    const bytes = Buffer.from(await file.arrayBuffer());
    const extracted = (await mammoth.extractRawText({ buffer: bytes })).value;
    for (const chapter of chapters) assert.ok(extracted.includes(chapter));
    const count = browser ? 4 : 3;
    assert.ok(extracted.includes("可比较 "+count+"/3"));
    assert.equal(extracted.split("原始记录 ").length-1,count);
    assert.ok(extracted.includes("23900.00"));
    assert.ok(extracted.includes("独立财务复核"));
    assert.ok(extracted.includes("已确认验证结论与适用范围"));
    assert.ok(extracted.includes("SYN-M1"));
    assert.ok(!extracted.includes("PRIVATE-PROFIT"));
    assert.ok(!extracted.includes("5400.00"));
    const completion = {
      requestId: randomUUID(),
      expectedEdition: 1,
      expectedRevision: 1,
      note: "合成接收确认已核对，不涉及变更批准内容",
      ...(mode === "verify" ? {citations:[{...long,quote:long.quote.slice(0,35)}]} : {}),
    };
    const completed = await call(
      clients.quality,
      `${path}/records/${obligation.id}/complete`,
      "POST",
      completion,
    );
    assert.deepEqual(
      await call(
        clients.quality,
        `${path}/records/${obligation.id}/complete`,
        "POST",
        completion,
      ),
      completed,
    );
    assert.ok(
      !(await call(clients.quality, "/inbox")).projectTasks.some(
        (x: any) => x.id === obligation.id,
      ),
    );
    if (mode === "verify") {
      await call(clients.chemist, `/documents/${long.versionId}/review`, "POST", {
        decision:"withdraw",note:"撤回独立的合成办理回执材料",
      });
      const receipt=(await state()).taskReceipts[obligation.id];
      assert.deepEqual(receipt.citations,[]);
      assert.match(receipt.unavailableReason,/已撤回/);
      checks.push("批准后的办理回执单独保存。撤回回执材料会隐藏其原文，已批准 Word 保持同一文件指纹");
    }
    const second = await request(e, `/proposals/${proposal}/export.docx`);
    assert.deepEqual(Buffer.from(await second.arrayBuffer()), bytes);
    const sent = await call(e, path + "/deliveries", "POST", delivery);
    assert.deepEqual(
      await call(e, path + "/deliveries", "POST", delivery),
      sent,
    );
    assert.equal((await state()).deliveries.length, 1);
    checks.push(
      "技术/合规/供应/法务→财务→终审六节点顺序、固定公开商务Word、底稿不泄露、原件重取及交付回执幂等",
    );
    const result = {
      entry: { ...summary, revision: loaded.revision, approvalId: approval.id, artifactHash: hash(bytes) },
      checks,
      bytes,
    };
    if (mode === "approved") return result;
    const deliveryState=await state();
    assert.ok(deliveryState.downloads.includes(approval.id));
    const feedback={deliveryId:sent.id,recordId:b.id,note:"合成现场反馈，待另行确认"};
    await status(e,422,path+"/feedback","POST",{...feedback,recordId:randomUUID()});
    await call(e,path+"/feedback","POST",feedback);
    assert.equal((await state()).deliveries[0].feedback[0].note,feedback.note);
    await verifyLegacyApproval(e, proposal, approval.id, request);
    checks.push("历史三节点批准快照仍可生成原合同 Word");
    await call(clients.chemist, `/documents/${tds.versionId}/review`, "POST", {
      decision: "withdraw",
      note: "合成验收资料失效，验证批准文件新使用受限",
    });
    await status(
      e,
      422,
      `/proposals/${proposal}/export.docx?requestId=${approval.id}`,
    );
    if (browser) await verifyProjectBrowser(base, proposal, clients, checks, "withdrawn");
    await call(e, `/proposals/${proposal}/new-version`, "POST");
    assert.equal((await state()).records.length, 0);
    assert.ok(
      !(await call(e, `/proposals/${proposal}`)).body.projectDependencies,
    );
    assert.equal((await state()).deliveries.length, 1);
    checks.push("新版隔离、历史交付保留、资料撤回立即阻断批准文件新下载");
    const next=await state();
    assert.ok(next.deliveries[0].followUp);
    const previous=next.outstanding[0];
    assert.ok(previous);
    const carry={expectedEdition:2,label:previous.label,description:previous.description,assigneeId:e.id,dueOn:"2099-12-01"};
    const carryPath=path+"/carry/"+previous.id;
    const carried=await call(e,carryPath,"POST",carry);
    assert.equal((await call(e,carryPath,"POST",carry)).id,carried.id);
    assert.ok(!(await state()).outstanding.some((t:any)=>t.id===previous.id));
    checks.push("批准版记录下载、关联反馈和撤回影响，新版承接历史待办并去重");

    const ref=await source("tds","【合成修订资料】仅对样板方法有效。");
    const fact2=await save({...f.data,label:"新版确认条件"});
    await confirm(fact2.id,e);
    const baseFact=await record(fact2.id);
    let edition=await call(e,approvalPath);
    await call(e,approvalPath,"PUT",{expectedRevision:edition.revision,body:edition.body,reuseFact:fact2.id});
    edition=await call(e,approvalPath);
    assert.ok(edition.body.requirements.includes(f.data.statement));
    const sources=[{id:ref.versionId,kind:"tds",text:ref.quote,title:"合成样板",sha256:hash(ref.quote),totalChars:ref.quote.length}];
    const productContext=await workspaceProducts(edition,sources);
    const route={label:"有依据的路线",productId:null,rationale:"仅样板适用",counterEvidence:"现场尚未验证",exclusions:"条件不同",reconsiderWhen:"完成复测",recordIds:[fact2.id],citations:[ref]};
    const fixture=async()=>{
      const runId=randomUUID();
      const p=await call(e,approvalPath);
      const input={proposalId:proposal,edition:2,revision:p.revision,instruction:"离线合成修订校验",sections:p.body.sections,sources,productContext,
        projectRevision:(await state()).revision,projectContext:{records:[baseFact]}};
      const candidate={summary:"合成候选",facts:[],questions:[{question:"不选择的问题",reason:"测试",priority:"optional"}],
        comparison:"比较说明",routes:[route],validationPlan:[],nextActions:[],
        chapters:[2,4].map(sectionIndex=>({sectionIndex,content:"局部修订"+sectionIndex,citations:[ref],recordIds:sectionIndex===2?[fact2.id]:[],productIds:[]}))};
      await pool.execute("INSERT INTO sp_workspace_runs(id,proposal_id,requested_by,request_key,request_hash,input_snapshot,status,result_json) VALUES (?,?,?,?,?,?,'completed',?)",
        [runId,proposal,e.id,randomUUID(),"p1",JSON.stringify(input),JSON.stringify(candidate)]);
      await pool.execute("INSERT INTO sp_workspace_events(run_id,type,payload) VALUES (?,'evidence_read',?)",
        [runId,JSON.stringify({versionId:ref.versionId,start:0,length:ref.quote.length})]);
      return runId;
    };
    const runId=await fixture();
    const importBody={runId,requestId:randomUUID(),expectedEdition:2,expectedProjectRevision:(await state()).revision,selection:["route:0"]};
    const {ids}=await call(e,path+"/import-workspace","POST",importBody);
    assert.equal(ids.length,1);
    assert.equal((await record(ids[0])).dependencies[0].revision,baseFact.revision);
    const applyPath=approvalPath+"/workspace/runs/"+await fixture()+"/apply";
    const apply={expectedEdition:2,expectedRevision:edition.revision,sectionIndexes:[2,4],factIndexes:[]};
    await call(e,applyPath,"POST",apply);
    await call(e,applyPath,"POST",apply);
    const revised=await call(e,approvalPath);
    assert.equal(revised.revision,edition.revision+1);
    assert.deepEqual(revised.body.sections[0],edition.body.sections[0]);
    assert.equal(revised.body.sections[4].content,"局部修订4");
    assert.equal(revised.body.sectionBases[2].documents[0],ref.versionId);
    await save({...baseFact.data,statement:"修订后的材料条件"},[],baseFact);
    const review=await call(e,approvalPath+"/precheck");
    assert.deepEqual(Object.values(review.targets).filter((t:any)=>t.code==="basis").map((t:any)=>t.anchor),["section-2"]);
    await status(e,422,approvalPath,"PUT",{expectedRevision:revised.revision,body:revised.body,reviewed:[2]});
    await confirm(fact2.id,e);
    await call(e,approvalPath,"PUT",{expectedRevision:revised.revision,body:revised.body,reviewed:[2]});
    assert.deepEqual((await call(e,approvalPath)).body.sections,revised.body.sections);
    checks.push("客户事实复用、路线逐条保存和依赖，3/5 章采用幂等、单章失效、保留人工正文复核");

    return result;
  } finally {
    if (mode === "verify") await removeProject(proposal, customer, docs);
  }
}

async function verifyTaskHandoffs({base,proposal,clients,questionId,source,checks}:{
  base:string;proposal:string;clients:Record<string,Client>;questionId:string;
  source:{versionId:string;quote:string;start:number};checks:string[];
}){
  const {call,status}=projectHttp(base);
  const owner=clients.engineer, assignee=clients.quality;
  const path=`/proposals/${proposal}`, project=path+"/project";
  const runId=randomUUID(), jobId=randomUUID();
  const info={edition:1,revision:2,sectionIndex:0,sectionTitle:"客户应用场景理解",instruction:"合成验收候选，人工准备",proposalId:proposal,projectRevision:(await call(owner,project)).revision};
  const version={id:source.versionId,title:"合成客户资料",kind:"customer",sha256:hash(source.quote),text:source.quote,totalChars:source.quote.length};
  await pool.execute("INSERT INTO sp_workspace_runs(id,proposal_id,requested_by,request_key,request_hash,input_snapshot,status,result_json) VALUES (?,?,?,?,?,?,'completed',?)",
    [runId,proposal,owner.id,randomUUID(),"fixture",JSON.stringify({...info,sources:[version]}),JSON.stringify({
      summary:"合成软件验收候选",facts:[],questions:[{question:"补齐客户验收记录？",reason:"确认交付边界",priority:"blocking"}],
      comparison:"",validationPlan:[{task:"核对试验记录适用范围",acceptance:"注明合成记录的适用条件",owner:"供应质量"}],chapters:[],nextActions:[],
    })]);
  await pool.execute("INSERT INTO sp_jobs(id,proposal_id,requested_by,request_key,request_hash,input_snapshot,status,result_json) VALUES (?,?,?,?,?,?,'completed',?)",
    [jobId,proposal,owner.id,randomUUID(),"fixture",JSON.stringify({...info,sources:[version]}),JSON.stringify({
      gaps:["补齐章节佐证"],content:"章节合成验收候选",citations:[],
    })]);
  const data={expectedEdition:1,assigneeId:assignee.id,dueOn:"2099-01-01",label:"合成补件办理",description:"提交带来源的客户验收记录并注明适用条件"};
  const aiPath=path+`/workspace/runs/${runId}/handoff`;
  const question={...data,kind:"workspace-question",index:0};
  await status(owner,422,aiPath,"POST",{...question,assigneeId:clients.outsider.id});
  await status(clients.chemist,403,aiPath,"POST",question);
  await status(owner,404,aiPath,"POST",{...question,index:3});
  const task=await call(owner,aiPath,"POST",question);
  assert.deepEqual(await call(owner,aiPath,"POST",question),{id:task.id,created:false});
  const linked=await call(owner,project+`/questions/${questionId}/handoff`,"POST",{...data,label:"核对待确认事项"});
  const chapterPath=path+`/jobs/${jobId}/handoff`;
  const chapter=await call(owner,chapterPath,"POST",{...data,index:0,label:"章节佐证办理"});
  assert.deepEqual(await call(owner,chapterPath,"POST",{...data,index:0}),{id:chapter.id,created:false});
  const inbox=await call(assignee,"/inbox");
  assert.ok(inbox.projectTasks.some((item:any)=>item.id===task.id&&item.dueOn===data.dueOn));
  const state=await call(owner,project);
  assert.deepEqual(state.taskOrigins[task.id],{kind:"workspace-question",id:runId,index:0});
  assert.deepEqual(state.taskOrigins[linked.id],{kind:"project-question",id:questionId});
  assert.deepEqual(state.taskOrigins[chapter.id],{kind:"chapter-gap",id:jobId,index:0});
  const complete={requestId:randomUUID(),expectedEdition:1,expectedRevision:1,note:"合成来源由责任人核对",citations:[source]};
  const completion=project+`/records/${linked.id}/complete`;
  await status(clients.chemist,403,completion,"POST",complete);
  await status(assignee,422,completion,"POST",{...complete,citations:[{...source,quote:"不存在于来源的内容"}]});
  const finished=await call(assignee,completion,"POST",complete);
  assert.deepEqual(await call(assignee,completion,"POST",complete),finished);
  const after=await call(owner,project);
  const closed=after.records.find((record:any)=>record.id===linked.id);
  assert.ok(closed.data.done);
  assert.deepEqual(after.taskReceipts[linked.id].citations,[source]);
  assert.equal(after.records.find((record:any)=>record.id===questionId).data.resolved,false);
  assert.ok(!(await call(assignee,"/inbox")).projectTasks.some((item:any)=>item.id===linked.id));
  await pool.execute("UPDATE sp_document_versions SET allow_model=FALSE WHERE id=?",[source.versionId]);
  try {
    await status(owner,422,aiPath,"POST",{...data,kind:"workspace-validation",index:0});
  } finally {
    await pool.execute("UPDATE sp_document_versions SET allow_model=TRUE WHERE id=?",[source.versionId]);
  }
  checks.push("AI 追问、章节缺证和专业待确认问题接入协作待办。验收覆盖权限、去重、原文校验、办理回执、原问题保留和撤销模型许可");
}

async function removeProject(
  proposal: string,
  customer: string,
  docs: string[],
) {
  if (proposal) {
    await pool.execute("DELETE FROM sp_job_events WHERE job_id IN (SELECT id FROM sp_jobs WHERE proposal_id=?)",[proposal]);
    await pool.execute("DELETE FROM sp_jobs WHERE proposal_id=?",[proposal]);
    await pool.execute(
      "DELETE FROM sp_workspace_events WHERE run_id IN (SELECT id FROM sp_workspace_runs WHERE proposal_id=?)",
      [proposal],
    );
    await pool.execute("DELETE FROM sp_workspace_runs WHERE proposal_id=?", [
      proposal,
    ]);
    for (const table of [
      "sp_deliveries",
      "sp_project_events",
      "sp_project_receipts",
      "sp_project_controls",
      "sp_exports",
      "sp_proposal_versions",
      "sp_audit_logs",
    ])
      await pool.execute(`DELETE FROM ${table} WHERE proposal_id=?`, [
        proposal,
      ]);
    await pool.execute(
      "DELETE FROM sp_project_versions WHERE record_id IN (SELECT id FROM sp_project_records WHERE proposal_id=?)",
      [proposal],
    );
    await pool.execute("DELETE FROM sp_project_records WHERE proposal_id=?", [
      proposal,
    ]);
    await pool.execute(
      "DELETE FROM sp_artifacts WHERE request_id IN (SELECT id FROM sp_approval_requests WHERE proposal_id=?)",
      [proposal],
    );
    await pool.execute(
      "DELETE FROM sp_approval_steps WHERE request_id IN (SELECT id FROM sp_approval_requests WHERE proposal_id=?)",
      [proposal],
    );
    await pool.execute("DELETE FROM sp_approval_requests WHERE proposal_id=?", [
      proposal,
    ]);
  }
  for (const id of docs) {
    await pool.execute("DELETE FROM sp_document_versions WHERE document_id=?", [
      id,
    ]);
    await pool.execute("DELETE FROM sp_documents WHERE id=?", [id]);
  }
  if (proposal)
    await pool.execute("DELETE FROM sp_proposals WHERE id=?", [proposal]);
  if (customer)
    await pool.execute("DELETE FROM sp_customers WHERE id=?", [customer]);
}

async function verifyLegacyApproval(
  engineer: Client,
  proposalId: string,
  currentId: string,
  request: ReturnType<typeof projectHttp>["request"],
) {
  const [current] = await rows(
    "SELECT snapshot,edition,revision FROM sp_approval_requests WHERE id=?",
    [currentId],
  );
  const snapshot = parse(current.snapshot);
  delete snapshot.approvalPolicy;
  delete snapshot.projectSnapshot;
  const serialized = JSON.stringify(snapshot),
    legacyId = randomUUID();
  await tx(async (db) => {
    await db.execute(
      "INSERT INTO sp_approval_requests(id,proposal_id,edition,revision,snapshot,snapshot_hash,status,note) VALUES (?,?,?,?,?,?,'approved',?)",
      [
        legacyId,
        proposalId,
        current.edition,
        current.revision,
        serialized,
        hash(serialized),
        "历史三节点合成验收",
      ],
    );
    const steps = await rows(
      "SELECT role,assignee_id,decided_at FROM sp_approval_steps WHERE request_id=? AND role IN ('chemist','compliance','leader')",
      [currentId],
      db,
    );
    for (const step of steps)
      await db.execute(
        "INSERT INTO sp_approval_steps(id,request_id,role,assignee_id,status,decided_at) VALUES (?,?,?,?,'approved',?)",
        [randomUUID(), legacyId, step.role, step.assignee_id, step.decided_at],
      );
  });
  const response = await request(
    engineer,
    `/proposals/${proposalId}/export.docx?requestId=${legacyId}`,
  );
  assert.equal(response.status, 200);
  const { value } = await mammoth.extractRawText({
    buffer: Buffer.from(await response.arrayBuffer()),
  });
  assert.ok(value.includes("工业清洗路线筛选"));
  assert.ok(!value.includes("独立财务复核"));
}
