import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { pcbaSaveSchema, suggestPcbaFacts } from "../shared/pcba-application.js";

test("客户原文整理保持真实字符位置，所有线索仍为候选", () => {
  const text = "  板材为合成板件A。\n助焊剂残留待核对；\n客户验收方法由技术确认。";
  const source = { versionId: "v1", sha256: "a".repeat(64) };
  const items = suggestPcbaFacts(text, source);
  assert.ok(items.some(f => f.field === "materials"));
  assert.ok(items.some(f => f.field === "residues"));
  assert.ok(items.some(f => f.field === "acceptance"));
  for (const f of items) {
    assert.equal(f.status, "candidate");
    const c = f.citations[0];
    assert.equal(text.slice(c.start, c.start + c.quote.length), c.quote);
    assert.equal(c.sha256, source.sha256);
  }
  assert.deepEqual(suggestPcbaFacts("无相关线索", source), []);
});

test("确认必须有依据，重复字段和伪造身份不被接受", () => {
  const input = { requestId: "95a941eb-759f-426a-a3b8-e1a937f2f289", expectedEdition: 1,
    expectedProposalRevision: 1, expectedProfileRevision: 0,
    changes: [{ field: "materials", value: "模拟材料", status: "confirmed", citations: [] }] };
  assert.equal(pcbaSaveSchema.safeParse(input).success, false);
  input.changes[0].status = "candidate";
  assert.equal(pcbaSaveSchema.safeParse(input).success, true);
  assert.equal(pcbaSaveSchema.safeParse({ ...input, actorId: "forged" }).success, false);
  assert.equal(pcbaSaveSchema.safeParse({ ...input, changes: [...input.changes, ...input.changes] }).success, false);
});

test("SQLite 结构可重复应用，PCBA 档案和修订保留父键约束", async () => {
  const sql = await readFile(new URL("../server/schema.sql", import.meta.url), "utf8");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(sql);
    db.exec(sql);
    for (const table of ["sp_pcba_profiles", "sp_pcba_profile_versions"]) {
      const [parent] = db.prepare("SELECT * FROM pragma_foreign_key_list(?)").all(table);
      assert.equal(parent?.table, "sp_proposals");
      assert.equal(parent?.from, "proposal_id");
    }
    assert.throws(() => db.prepare("INSERT INTO sp_pcba_profiles(proposal_id,edition,revision,profile,updated_by) VALUES ('missing',1,1,'{}','user')").run(), /FOREIGN KEY/);
  } finally {
    db.close();
  }
});
