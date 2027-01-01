import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { parse, pool, rows } from "../server/db.js";
import { pcbaVisibleRecords } from "../server/pcba-followup.js";
import { projectPublicContext } from "../server/project.js";
import { workspaceProducts } from "../server/workspace.js";
import { projectHttp, type ScenarioAccounts } from "./project-scenario.js";

export type UpgradeDemoEntry = {
  id: string;
  title: string;
  revision: number;
  csvVersionId: string;
  localOnlyVersionId: string;
  runId: string;
  questionId: string;
  searchTerm: string;
};

const title = "合成升级演示 · PCBA 清洗";
const searchTerm = "BGA";
const csv = [
  "工序,残留位置,离子残留（合成值）,验收备注",
  "回流焊后,BGA 底部,待测,客户质量代表提供的合成点位",
  "波峰焊后,连接器引脚,待测,仅用于软件演示，不是真实工艺数据",
].join("\n");
const original = [
  "客户希望降低 PCBA 清洗后的返工率。",
  "取样点位待客户质量代表确认。",
  "验收口径尚未书面确认。",
].join("\n\n");
const candidate = [
  "客户希望降低 PCBA 清洗后的返工率，并先核对 BGA 底部与连接器引脚两处残留位置。",
  "取样点位待客户质量代表确认。",
  "验收口径待客户质量代表书面确认后写入。",
].join("\n\n");
const humanEdit = [
  "客户希望降低 PCBA 清洗后的返工率。",
  "取样点位待客户质量代表确认。",
  "验收口径由客户质量代表下周书面提供。",
].join("\n\n");

/** Prepares a synthetic case that shows the upgraded workspace without needing a model key. */
export async function prepareUpgradeDemo(base: string, accounts: ScenarioAccounts): Promise<UpgradeDemoEntry> {
  const { call, login } = projectHttp(base);
  const engineer = await login(accounts.engineer);
  const customer = await call(engineer, "/customers", "POST", {
    name: "合成升级演示客户",
    industry: "电子制造（合成数据）",
    contact: "",
  });
  const created = await call(engineer, "/proposals", "POST", {
    title,
    customerId: customer.id,
    scene: "PCBA 清洗 · 残留与返工率（合成演示，不构成真实工艺建议）",
  });
  const proposalId: string = created.id;
  const proposalPath = `/proposals/${proposalId}`;

  async function upload(name: string, filename: string, text: string, allowModel: boolean) {
    const uploaded = await call(engineer, "/documents", "POST", {
      title: name, kind: "customer", proposalId, filename, allowModel,
      base64: Buffer.from(text).toString("base64"),
    });
    await call(engineer, `/documents/${uploaded.versionId}/review`, "POST", { decision: "publish", note: "合成演示资料" });
    return uploaded.versionId as string;
  }
  const csvVersionId = await upload("客户残留点位清单", "customer-residue-points.csv", csv, true);
  const localOnlyVersionId = await upload("客户内部备忘（仅本地查看）", "internal-note.txt", "合成备忘：仅供本地查看，不可发送给模型。", false);

  const [version] = await rows("SELECT sha256, text_content FROM sp_document_versions WHERE id=?", [csvVersionId]);
  const text: string = version.text_content;
  const cell = "[[B2]] BGA 底部";
  const start = text.indexOf(cell);
  assert.ok(start >= 0, "CSV 单元格坐标未生成");
  const citation = { versionId: csvVersionId, quote: cell, start };

  // A resolved customer reply creates a local follow-up todo in the automation panel.
  const stage = await call(engineer, `${proposalPath}/project`);
  const question = await call(engineer, `${proposalPath}/project/records`, "POST", {
    requestId: randomUUID(), id: randomUUID(), expectedEdition: stage.edition, expectedProjectRevision: stage.revision,
    expectedRevision: 0, dependencies: [],
    data: {
      kind: "question", label: "首批取样点位", question: "首批取样点位是否限定为 BGA 底部与连接器引脚？",
      reason: "决定验证范围", blocking: false, resolved: true, answer: "客户质量代表确认先取这两处。",
      sourceNote: "合成演示答复", citations: [citation],
    },
  });

  const draft = await call(engineer, proposalPath);
  draft.body.requirements = "合成演示：降低 PCBA 清洗后的返工率，先核对残留位置。";
  draft.body.sections[0].content = original;
  await call(engineer, proposalPath, "PUT", { expectedRevision: draft.revision, body: draft.body });
  const base0 = await call(engineer, proposalPath);

  // Offline fixture: a completed candidate equal in shape to a real model run.
  const sources = [{ id: csvVersionId, title: "客户残留点位清单", kind: "customer", sha256: version.sha256, text, totalChars: text.length }];
  const [row] = await rows("SELECT * FROM sp_proposals WHERE id=?", [proposalId]);
  const proposal = { ...row, body: parse(row.body) };
  const context = await projectPublicContext(proposal);
  const input = {
    proposalId, edition: base0.edition, revision: base0.revision, title: base0.title, scene: base0.scene,
    requirements: base0.body.requirements,
    sections: base0.body.sections.map(({ title, content, enabled }: any) => ({ title, content, enabled })),
    instruction: "离线合成演示：生成可逐段采用的章节候选。",
    sources, model: "synthetic-demo", provider: "synthetic-demo",
    productContext: await workspaceProducts(proposal, sources),
    projectRevision: context.revision,
    projectContext: { records: pcbaVisibleRecords(context.records as any, sources as any) },
  };
  const result = {
    summary: "合成候选：补充取样点位，并把验收口径改为待书面确认。",
    facts: [], questions: [], comparison: "", validationPlan: [], nextActions: [],
    chapters: [{ sectionIndex: 0, content: candidate, citations: [citation] }],
  };
  const runId = randomUUID();
  await pool.execute(
    "INSERT INTO sp_workspace_runs(id,proposal_id,requested_by,request_key,request_hash,input_snapshot,status,result_json) VALUES (?,?,?,?,?,?,'completed',?)",
    [runId, proposalId, accounts.engineer.id, randomUUID(), "synthetic-upgrade-demo", JSON.stringify(input), JSON.stringify(result)],
  );
  await pool.execute("INSERT INTO sp_workspace_events(run_id,type,payload) VALUES (?,'evidence_read',?)", [
    runId, JSON.stringify({ versionId: csvVersionId, start: 0, length: text.length }),
  ]);

  // The human edits the third paragraph afterwards, so the preview shows one clean edit and one conflict.
  await call(engineer, proposalPath, "PUT", {
    expectedRevision: base0.revision,
    body: { ...base0.body, sections: base0.body.sections.map((s: any, i: number) => i ? s : { ...s, content: humanEdit }) },
  });
  const current = await call(engineer, proposalPath);
  const entry: UpgradeDemoEntry = {
    id: proposalId, title, revision: current.revision, csvVersionId, localOnlyVersionId, runId,
    questionId: question.id, searchTerm,
  };
  await checkUpgradeDemo(base, accounts, entry);
  return entry;
}

/** Read-only verification of the upgrade case. */
export async function checkUpgradeDemo(base: string, accounts: ScenarioAccounts, entry: UpgradeDemoEntry) {
  const { call, login } = projectHttp(base);
  const engineer = await login(accounts.engineer);
  const path = `/proposals/${entry.id}`;
  const proposal = await call(engineer, path);
  assert.equal(proposal.status, "DRAFT", "升级演示状态已变化，可准备新一轮演示");
  assert.equal(proposal.revision, entry.revision, "升级演示修订已变化，可准备新一轮演示");

  const found: any[] = await call(engineer, `${path}/evidence-discovery?q=${encodeURIComponent(entry.searchTerm)}`);
  assert.deepEqual(found.map(x => x.versionId), [entry.csvVersionId], "证据发现应只返回已授权的 CSV");
  const hidden: any[] = await call(engineer, `${path}/evidence-discovery?q=${entry.localOnlyVersionId}`);
  assert.deepEqual(hidden, [], "仅本地资料不应出现在证据发现中");

  const automation = await call(engineer, `${path}/workspace/automation`);
  assert.ok(automation.actions.some((a: any) => a.recordId === entry.questionId && a.kind === "customer_reply"), "缺少本地变更待办");

  const preview = await call(engineer, `${path}/workspace/runs/${entry.runId}/apply`);
  assert.equal(preview.chapters.length, 1);
  assert.deepEqual(
    preview.chapters[0].edits.map((e: any) => Boolean(e.conflict)),
    [false, true],
    "段落预览应包含一处可采用修订和一处与人工修订冲突的修订",
  );
}
