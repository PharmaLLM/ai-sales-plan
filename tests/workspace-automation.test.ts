import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { automationPolicyInput } from "../shared/workspace-automation.js";

test("自动授权合同要求明确同意、固定版本、有效期和有限额度", () => {
  const source = randomUUID();
  const valid = { expectedEdition: 1, expectedPolicyId: null, enabled: true, consent: true, kinds: ["test_result"],
    sourceIds: [source], expiresAt: new Date().toISOString(), requestLimit: 10 };
  assert.ok(automationPolicyInput.safeParse(valid).success);
  for (const change of [{ consent: false }, { sourceIds: [] }, { sourceIds: [source, source] },
    { kinds: ["anything"] }, { kinds: ["test_result", "test_result"] }, { requestLimit: 101 }, { expiresAt: "2099" }]) {
    assert.equal(automationPolicyInput.safeParse({ ...valid, ...change }).success, false);
  }
});

test("隔离业务库：迁移、默认关闭、版本范围、去重、预算和撤回", async () => {
  const dir = await mkdtemp(join(tmpdir(), "presales-automation-"));
  const old = process.env.SQLITE_PATH;
  process.env.SQLITE_PATH = join(dir, "sales.sqlite");
  const { pool, rows, tx, migrateDatabase, schemaVersion } = await import("../server/db.js");
  const { modelConfig, providerFingerprint } = await import("../server/model.js");
  const { scheduleWorkspaceAutomation, assertAutomationActive, spendAutomationRequest } = await import("../server/workspace-automation.js");
  const { checkWorkspaceSources } = await import("../server/workspace.js");
  const { projectSourceChanged } = await import("../server/project.js");
  const key = modelConfig.key;
  modelConfig.key = "offline-synthetic-no-provider-calls";
  try {
    const schema = await readFile(new URL("../server/schema.sql", import.meta.url), "utf8");
    const exec = pool.execute;
    await migrateDatabase(schema.replace(/CREATE TABLE IF NOT EXISTS sp_workspace_auto_policies[\s\S]+?(?=CREATE TABLE IF NOT EXISTS sp_deliveries)/, ""));
    await exec("UPDATE sp_migrations SET version=11");
    const owner = randomUUID(), customer = randomUUID(), project = randomUUID(), otherProject = randomUUID();
    const section = { title: "技术边界", content: "不得自动发送的正文", citations: [] };
    const body = JSON.stringify({ requirements: "不得自动发送的需求", sections: [section] });
    await exec("INSERT INTO sp_users(id,email,name,password_hash,roles) VALUES (?,?,?,?,?)",
      [owner, "owner@example.test", "工程师", "-", '["engineer"]']);
    await exec("INSERT INTO sp_customers(id,name,industry,contact,owner_id) VALUES (?,?,?,?,?)", [customer, "合成客户", "", "", owner]);
    for (const id of [project, otherProject]) {
      await exec("INSERT INTO sp_proposals(id,code,title,customer_id,owner_id,created_by,scene,body) VALUES (?,?,?,?,?,?,?,?)",
        [id, id, "合成项目", customer, owner, owner, "PCBA 清洗", body]);
    }
    await migrateDatabase(schema);
    await migrateDatabase(schema);
    assert.deepEqual((await rows("SELECT version FROM sp_migrations ORDER BY version")).map(r => r.version), [11, schemaVersion]);
    assert.equal((await rows("SELECT body FROM sp_proposals WHERE id=?", [project]))[0].body, body);
    const doc = randomUUID(), source = randomUUID(), otherDoc = randomUUID(), otherSource = randomUUID();
    for (const [d, v, p] of [[doc, source, project], [otherDoc, otherSource, otherProject]]) {
      await exec("INSERT INTO sp_documents(id,title,kind,proposal_id,created_by) VALUES (?,?,?,?,?)", [d, "合成技术依据", "customer", p, owner]);
      await exec(
        `INSERT INTO sp_document_versions(id,document_id,version,filename,sha256,storage_provider,storage_key,byte_size,
         text_content,parse_notes,status,allow_model,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,'published',1,?)`,
        [v, d, 1, "input.txt", "a".repeat(64), "local", v, 10, "合成验证仅用于软件测试", "[]", owner],
      );
    }
    const changed = () => exec("INSERT INTO sp_project_events(proposal_id,edition,type,payload) VALUES (?,1,'source_changed',?)",
      [project, JSON.stringify({ affected: [], versionId: source })]);
    const products = async () => ({ selected: [], discovered: [] });
    await exec("UPDATE sp_proposals SET body=? WHERE id=?", [JSON.stringify({
      requirements: "不得自动发送的需求",
      sections: [{ ...section, citations: [{ versionId: source, start: 0, quote: "合成验证仅用于软件测试" }] }],
    }), project]);
    await tx(db => projectSourceChanged(source, db));
    const [chapterChange] = await rows("SELECT payload FROM sp_project_events WHERE proposal_id=? AND type='source_changed'", [project]);
    assert.deepEqual(JSON.parse(chapterChange.payload).chapters, [0], "只在正文中使用的依据也会产生影响事件");
    assert.equal(await scheduleWorkspaceAutomation(products), undefined, "没有项目授权不能入队");
    const [cutoff] = await rows("SELECT MAX(id) AS id FROM sp_project_events");
    const expired = new Date(Date.now() - 86400000).toISOString();
    const future = new Date(Date.now() + 86400000).toISOString();
    const policy = randomUUID();
    await exec(
      `INSERT INTO sp_workspace_auto_policies(proposal_id,edition,id,owner_id,enabled,kinds,source_ids,provider,model,expires_at,request_limit,after_event_id)
       VALUES (?,1,?,?,1,'["source_changed"]',?,?,?,?,1,?)`,
      [project, policy, owner, JSON.stringify([source]), providerFingerprint(), modelConfig.model, expired, cutoff.id],
    );
    await changed();
    assert.equal(await scheduleWorkspaceAutomation(products), undefined, "已到期授权不能入队");
    await exec("UPDATE sp_workspace_auto_policies SET expires_at=?,source_ids=? WHERE id=?", [future, JSON.stringify([otherSource]), policy]);
    assert.equal(await scheduleWorkspaceAutomation(products), undefined, "跨项目资料不能入队");
    assert.equal((await rows("SELECT COUNT(*) AS n FROM sp_workspace_auto_attempts WHERE run_id IS NULL"))[0].n, 1);
    await exec("UPDATE sp_workspace_auto_policies SET source_ids=? WHERE id=?", [JSON.stringify([source]), policy]);
    assert.equal(await scheduleWorkspaceAutomation(products), undefined, "不会补跑授权前或已处理的事件");
    await changed();
    const [runId, second] = await Promise.all([scheduleWorkspaceAutomation(products), scheduleWorkspaceAutomation(products)]);
    assert.ok(runId);
    assert.equal(second, undefined);
    const [run] = await rows("SELECT input_snapshot FROM sp_workspace_runs WHERE id=?", [runId]);
    const input = JSON.parse(run.input_snapshot);
    assert.equal(input.requirements, "");
    assert.deepEqual(input.sections, [{ title: section.title, content: "", enabled: false }]);
    assert.deepEqual(input.sources.map((v: { id: string }) => v.id), [source]);
    assert.equal(await assertAutomationActive(runId), policy);
    await tx(db => spendAutomationRequest(policy, db));
    await assert.rejects(tx(db => spendAutomationRequest(policy, db)), /额度已用完/);
    await exec("UPDATE sp_document_versions SET status='withdrawn' WHERE id=?", [source]);
    await assert.rejects(checkWorkspaceSources(input), /已撤回/);
    await exec("UPDATE sp_workspace_auto_policies SET enabled=0 WHERE id=?", [policy]);
    await assert.rejects(assertAutomationActive(runId), /已暂停/);
    await exec("UPDATE sp_workspace_runs SET status='failed' WHERE id=?", [runId]);
    assert.equal(await scheduleWorkspaceAutomation(products), undefined);
    assert.equal((await rows("SELECT COUNT(*) AS n FROM sp_workspace_runs"))[0].n, 1);
  } finally {
    modelConfig.key = key;
    await pool.end();
    if (old === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = old;
    await rm(dir, { recursive: true, force: true });
  }
});
