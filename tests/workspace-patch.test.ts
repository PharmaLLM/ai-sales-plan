import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Request, Response } from "express";
import { ZodError } from "zod";
import type { Citation } from "../shared/evidence.js";
import { workspaceApplySchema, type WorkspaceInput } from "../shared/workspace.js";
import {
  applyWorkspaceParagraphEdits, deriveWorkspaceParagraphEdits, rebaseWorkspaceParagraphEdits,
  workspaceParagraphReviewNote, workspaceSectionWithParagraphs,
} from "../shared/workspace-patch.js";

test("exact paragraph splices preserve independent text, blanks, and CRLF", () => {
  const base = "前言\r\n\r\n旧文😀\r\n中间\r\n\r\n旧收尾  \r\n";
  const candidate = "前言\r\n\r\n新文😀\r\n中间\r\n\r\n新增一段\r\n";
  const edits = deriveWorkspaceParagraphEdits(base, candidate);
  assert.equal(edits.length, 2);
  assert.equal(applyWorkspaceParagraphEdits(base, edits), candidate);
  assert.equal(applyWorkspaceParagraphEdits(base, [edits[0]]), base.replace("旧文", "新文"));
  for (const [before, after] of [
    ["", "新增"], ["原文", ""], ["尾段\n", "开头\n尾段\n"], ["头段\n尾段", "头段"],
    ["甲\n\n乙", "甲\n乙"], ["甲\n乙\n丙", "丙\n乙\n甲"], ["   \r\n", " \n\n\t"],
  ]) assert.equal(applyWorkspaceParagraphEdits(before, deriveWorkspaceParagraphEdits(before, after)), after);
});

test("exact rebase tolerates adjacent unrelated changes and rejects overlap, displaced duplicates, and simultaneous insertions", () => {
  const base = "原稿甲\n\n原稿乙\n\n原稿丙";
  const candidate = "原稿甲\n\n候选乙\n\n原稿丙";
  const current = "人工修改甲\n\n原稿乙\n\n人工修改丙";
  const [{ rebased }] = rebaseWorkspaceParagraphEdits(base, candidate, current);
  assert.ok(rebased);
  assert.equal(applyWorkspaceParagraphEdits(current, [rebased]), "人工修改甲\n\n候选乙\n\n人工修改丙");
  assert.equal(rebaseWorkspaceParagraphEdits(base, candidate, base.replace("原稿乙", "人工乙"))[0].rebased, null);
  assert.equal(rebaseWorkspaceParagraphEdits(base, candidate, base.replace("原稿乙", "原稿乙\n\n原稿乙"))[0].rebased, null);
  assert.equal(rebaseWorkspaceParagraphEdits(base, base.replace("原稿乙", "甲方新增\n\n原稿乙"),
    base.replace("原稿乙", "乙方新增\n\n原稿乙"))[0].rebased, null);

  const duplicate = "开始\n\n重复\n\n重复\n\n结束";
  const proposal = duplicate.replace("重复", "修改");
  const changes = deriveWorkspaceParagraphEdits(duplicate, proposal);
  assert.equal(changes.length, 1, "identical paragraphs are not independently addressable without unique anchors");
  assert.match(changes[0].before, /重复\n\n重复/);
  assert.equal(applyWorkspaceParagraphEdits(duplicate, changes), proposal);
  assert.equal(rebaseWorkspaceParagraphEdits(duplicate, proposal, duplicate.replace("重复\n\n结束", "人工\n\n结束"))[0].rebased, null);
  assert.equal(applyWorkspaceParagraphEdits(duplicate, [...changes, ...changes]), null);
});

test("paragraph apply schema accepts server-derived IDs only, and preserves chapter references without certifying new text", () => {
  const base = { expectedEdition: 1, expectedRevision: 2, factIndexes: [], sectionIndexes: [] };
  const edit = { sectionIndex: 2, editIndex: 0 };
  assert.ok(workspaceApplySchema.safeParse({ ...base, paragraphEdits: [edit] }).success);
  for (const overrides of [
    { paragraphEdits: [] }, { paragraphEdits: [edit, edit] }, { paragraphEdits: [{ ...edit, after: "client text" }] },
    { paragraphEdits: [edit], sectionIndexes: [2] }, { paragraphEdits: [edit], factIndexes: [0] },
  ]) assert.equal(workspaceApplySchema.safeParse({ ...base, ...overrides }).success, false);
  const section = { title: "技术边界", content: "原稿", evidence: "已有说明", citations: [{ versionId: randomUUID(), start: 0, quote: "合成旧引文" }] };
  const updated = workspaceSectionWithParagraphs(section, "候选新文字")!;
  assert.equal(updated.citations, section.citations);
  assert.equal(updated.evidence, "已有说明\n" + workspaceParagraphReviewNote);
  assert.equal(workspaceSectionWithParagraphs(updated, "别的候选文字")!.evidence, updated.evidence);
});

test("real apply route: exact revision rebase, transaction retries, references and approval snapshots", async t => {
  const dir = await mkdtemp(join(tmpdir(), "presales-paragraph-"));
  const old = process.env.SQLITE_PATH;
  process.env.SQLITE_PATH = join(dir, "sales.sqlite");
  const { pool, rows, parse, migrateDatabase } = await import("../server/db.js");
  const { ApiError, hash } = await import("../server/security.js");
  const { workspaceRouter, WorkspaceWorker, workspaceProducts } = await import("../server/workspace.js");
  const owner = randomUUID(), customer = randomUUID();
  const exec = pool.execute;
  const router = workspaceRouter(async (_req: unknown, id: string, db: typeof pool) => {
    const [proposal] = await rows("SELECT * FROM sp_proposals WHERE id=?", [id], db);
    if (!proposal) throw new ApiError(404, "not found");
    return { ...proposal, body: parse(proposal.body) };
  }, async (db: typeof pool, _req: unknown, action: string, id: string, details: unknown) => {
    await db.execute("INSERT INTO sp_audit_logs(actor_id,proposal_id,action,details) VALUES (?,?,?,?)", [owner,id,action,JSON.stringify(details)]);
  }, new WorkspaceWorker());

  const path = "/proposals/:id/workspace/runs/:run/apply";
  async function call(method: "get" | "post", f: { id: string; run: string }, body?: unknown, requester = owner) {
    const handler = router.stack.filter(layer => layer.route?.path === path)
      .flatMap(layer => layer.route!.stack).find(layer => layer.method === method);
    assert.ok(handler);
    let data: any;
    const res = {
      set: () => res,
      json: (payload: unknown) => { data = payload; },
    };
    try {
      await handler.handle(
        { params: { id: f.id, run: f.run }, body, user: { id: requester, roles: ["engineer"] } } as unknown as Request,
        res as unknown as Response,
        error => { throw error ?? new Error("Unmatched apply route"); },
      );
      return { status: 200, data };
    } catch (error) {
      if (error instanceof ApiError) return { status: error.status, data: error.message };
      if (error instanceof ZodError) return { status: 422, data: error.issues };
      throw error;
    }
  }

  async function fixture() {
    const id = randomUUID(), run = randomUUID(), approval = randomUUID();
    const body = {
      requirements: "合成需求", productIds: [], productSpecs: {}, matchingRequirements: [],
      sections: [{ title: "合成章", content: "原始第一段\n\n不变过渡\n\n原始第二段\n\n原始收尾",
        enabled: true, required: true, evidence: "原始说明", citations: [] as Citation[] }],
    };
    await exec("INSERT INTO sp_proposals(id,code,title,customer_id,owner_id,created_by,scene,status,body) VALUES (?,?,?,?,?,?,?,?,?)",
      [id,id,"合成项目",customer,owner,owner,"测试","CHANGES_REQUESTED",JSON.stringify(body)]);
    async function source(allowModel: boolean) {
      const doc = randomUUID(), versionId = randomUUID(), quote = allowModel ? "候选技术资料原文" : "原有人工引文原文";
      await exec("INSERT INTO sp_documents(id,title,kind,proposal_id,created_by) VALUES (?,?,?,?,?)", [doc,quote,"tds",id,owner]);
      await exec(
        `INSERT INTO sp_document_versions(id,document_id,version,filename,sha256,storage_provider,storage_key,byte_size,text_content,
         parse_notes,status,allow_model,created_by) VALUES (?,?,1,'input.txt',?,'local',?,1,?,'[]','published',?,?)`,
        [versionId,doc,hash(quote),versionId,quote,allowModel,owner]);
      return { versionId, quote, start: 0 };
    }
    const retained = await source(false), proposed = await source(true);
    const original = {
      ...body,
      sections: [{ ...body.sections[0], citations: [retained] }],
      sectionBases: { 0: { records: [], specs: {}, documents: [retained.versionId] } },
    };
    await exec("UPDATE sp_proposals SET body=? WHERE id=?", [JSON.stringify(original),id]);
    const [row] = await rows("SELECT * FROM sp_proposals WHERE id=?", [id]);
    const base = { ...row, body: original };
    const input: WorkspaceInput = {
      proposalId: id, edition: 1, revision: 1, title: base.title, scene: base.scene, requirements: original.requirements,
      sections: original.sections.map(({ title, content, enabled }) => ({ title, content, enabled })),
      instruction: "段落对比", sources: [{ id: proposed.versionId, sha256: hash(proposed.quote), title: proposed.quote,
        kind: "tds", text: proposed.quote, totalChars: proposed.quote.length }],
      model: "offline", provider: "offline", projectRevision: 0, projectContext: { revision: 0, records: [] },
    };
    input.productContext = await workspaceProducts(base, input.sources);
    const content = original.sections[0].content.replaceAll("原始第一段", "候选第一段").replaceAll("原始第二段", "候选第二段");
    const result = { summary: "候选摘要", facts: [], questions: [], comparison: "", validationPlan: [],
      chapters: [{ sectionIndex: 0, content, citations: [proposed] }], nextActions: [] };
    await exec("INSERT INTO sp_workspace_runs(id,proposal_id,requested_by,request_key,request_hash,input_snapshot,status,result_json) VALUES (?,?,?,?,?,?,'completed',?)",
      [run,id,owner,randomUUID(),"request",JSON.stringify(input),JSON.stringify(result)]);
    await exec("INSERT INTO sp_workspace_events(run_id,type,payload) VALUES (?,'evidence_read',?)",
      [run, JSON.stringify({ versionId: proposed.versionId, start: 0, length: proposed.quote.length })]);
    await exec("INSERT INTO sp_approval_requests(id,proposal_id,edition,revision,snapshot,snapshot_hash,status,note) VALUES (?,?,1,1,?,?,'withdrawn','')",
      [approval,id,JSON.stringify(base),hash(JSON.stringify(base))]);
    async function revise(change: (draft: typeof original) => void, saveBasis = true) {
      const draft = structuredClone(original);
      change(draft);
      if (saveBasis) await exec("INSERT INTO sp_proposal_versions(proposal_id,edition,revision,snapshot,actor_id) VALUES (?,1,1,?,?)",
        [id, JSON.stringify(base), owner]);
      await exec("UPDATE sp_proposals SET body=?, revision=2 WHERE id=?", [JSON.stringify(draft),id]);
    }
    return { id, run, approval, base, original, proposed, retained, content, revise };
  }
  const selection = (revision: number, ...indexes: number[]) => ({
    expectedEdition: 1, expectedRevision: revision, factIndexes: [], sectionIndexes: [],
    paragraphEdits: indexes.map(editIndex => ({ sectionIndex: 0, editIndex })),
  });

  try {
    await migrateDatabase(await readFile(new URL("../server/schema.sql", import.meta.url), "utf8"));
    await exec("INSERT INTO sp_users(id,email,name,password_hash,roles) VALUES (?,?,?,?,?)", [owner,"paragraph@example.test","Owner","-",'["engineer"]']);
    await exec("INSERT INTO sp_customers(id,name,industry,contact,owner_id) VALUES (?,?,?,?,?)", [customer,"Customer","","",owner]);

    await t.test("preserves unrelated latest edits, references, snapshots, and one apply per run", async () => {
      const f = await fixture();
      await f.revise(draft => { draft.sections[0].content = draft.sections[0].content.replace("原始收尾", "人工收尾"); });
      const preview = await call("get", f);
      assert.equal(preview.status, 200);
      assert.equal(preview.data.revision, 2);
      assert.deepEqual(preview.data.chapters[0].edits.map((e: any) => e.conflict), [undefined,undefined]);
      assert.equal((await call("post", f, selection(1, 0))).status, 409);
      const applied = await Promise.all([call("post", f, selection(2, 1, 0)), call("post", f, selection(2, 0, 1))]);
      assert.deepEqual(applied.map(r => r.data), [{ ok: true, revision: 3 }, { ok: true, revision: 3 }]);
      assert.equal((await call("post", f, selection(2, 0))).status, 409);
      assert.equal((await call("get", f)).status, 409);
      const [saved] = await rows("SELECT revision,body,status FROM sp_proposals WHERE id=?", [f.id]);
      const body = parse(saved.body);
      assert.equal(saved.revision, 3);
      assert.equal(saved.status, "DRAFT");
      assert.equal(body.sections[0].content, f.content.replace("原始收尾", "人工收尾"));
      assert.deepEqual(body.sections[0].citations, [f.retained]);
      assert.match(body.sections[0].evidence, /未经逐段核验/);
      assert.deepEqual(body.sectionBases, f.original.sectionBases);
      const [version] = await rows("SELECT snapshot FROM sp_proposal_versions WHERE proposal_id=? AND revision=2", [f.id]);
      assert.equal(parse(version.snapshot).body.sections[0].content, f.original.sections[0].content.replace("原始收尾", "人工收尾"));
      const [approval] = await rows("SELECT snapshot FROM sp_approval_requests WHERE id=?", [f.approval]);
      assert.deepEqual(parse(approval.snapshot), f.base);
      assert.equal((await rows("SELECT * FROM sp_audit_logs WHERE proposal_id=? AND action='workspace.applied'", [f.id])).length, 1);
    });

    await t.test("overlap blocks the atomic selection but a second independent change still applies", async () => {
      const f = await fixture();
      await f.revise(draft => { draft.sections[0].content = draft.sections[0].content.replace("原始第一段", "人工第一段"); });
      const preview = await call("get", f);
      assert.match(preview.data.chapters[0].edits[0].conflict, /无法唯一定位/);
      assert.equal(preview.data.chapters[0].edits[1].conflict, undefined);
      assert.equal((await call("post", f, selection(2, 0, 1))).status, 409);
      assert.equal((await call("post", f, selection(2, 9))).status, 422);
      assert.equal((await call("post", f, selection(2, 1))).status, 200);
      const [saved] = await rows("SELECT body FROM sp_proposals WHERE id=?", [f.id]);
      assert.equal(parse(saved.body).sections[0].content, f.content.replace("候选第一段", "人工第一段"));
    });

    await t.test("rejects missing history, changed references or project, unread sources and read-only proposals", async () => {
      const missing = await fixture();
      await missing.revise(draft => { draft.sections[0].content += "人工修改"; }, false);
      assert.equal((await call("get", missing)).status, 409);
      const refs = await fixture();
      await refs.revise(draft => { draft.sections[0].citations = [refs.proposed]; });
      assert.equal((await call("post", refs, selection(2, 0))).status, 409);
      const project = await fixture();
      await exec("INSERT INTO sp_project_controls(proposal_id,edition,revision) VALUES (?,1,1)", [project.id]);
      assert.equal((await call("post", project, selection(1, 0))).status, 409);
      const revoked = await fixture();
      await exec("UPDATE sp_document_versions SET allow_model=0 WHERE id=?", [revoked.proposed.versionId]);
      assert.equal((await call("post", revoked, selection(1, 0))).status, 422);
      const retained = await fixture();
      await exec("UPDATE sp_document_versions SET status='withdrawn' WHERE id=?", [retained.retained.versionId]);
      assert.match((await call("get", retained)).data.chapters[0].edits[0].conflict, /既有引用已失效/);
      assert.equal((await call("post", retained, selection(1, 0))).status, 409);
      const unread = await fixture();
      await exec("UPDATE sp_workspace_events SET payload=? WHERE run_id=?",
        [JSON.stringify({ versionId: unread.proposed.versionId, start: 0, length: 4 }),unread.run]);
      assert.equal((await call("post", unread, selection(1, 0))).status, 409);
      const frozen = await fixture();
      assert.equal((await call("get", frozen, undefined, randomUUID())).status, 403);
      await exec("UPDATE sp_proposals SET status='APPROVED' WHERE id=?", [frozen.id]);
      assert.equal((await call("post", frozen, selection(1, 0))).status, 409);
    });

    await t.test("whole-section apply keeps its existing semantics and hash", async () => {
      const f = await fixture();
      const body = { expectedEdition: 1, expectedRevision: 1, factIndexes: [], sectionIndexes: [0] };
      assert.deepEqual((await call("post", f, body)).data, { ok: true, revision: 2 });
      const [run] = await rows("SELECT apply_hash FROM sp_workspace_runs WHERE id=?", [f.run]);
      assert.equal(run.apply_hash, hash(JSON.stringify(body)));
      assert.deepEqual((await call("post", f, body)).data, { ok: true, revision: 2 });
      const [saved] = await rows("SELECT body FROM sp_proposals WHERE id=?", [f.id]);
      assert.deepEqual(parse(saved.body).sections[0].citations, [f.proposed]);
      assert.deepEqual(parse(saved.body).sectionBases[0].documents, [f.proposed.versionId]);
    });
  } finally {
    await pool.end();
    if (old === undefined) delete process.env.SQLITE_PATH; else process.env.SQLITE_PATH = old;
    await rm(dir, { recursive: true, force: true });
  }
});
