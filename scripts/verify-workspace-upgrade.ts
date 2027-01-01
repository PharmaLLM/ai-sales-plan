import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Citation, EvidenceDiscoveryResult } from "../shared/evidence.js";
import type { AutomationState } from "../shared/workspace-automation.js";
import { workspaceParagraphReviewNote, type WorkspacePatchPreview } from "../shared/workspace-patch.js";
import type { WorkspaceResult } from "../shared/workspace.js";

const loopback = "127.0.0.1";
const model = "synthetic-workspace-acceptance";
const fakeKey = "synthetic-test-only";
const humanText = "SYN-HUMAN-PROSE must never be sent by automation.";
const humanRequirement = "SYN-HUMAN-REQUIREMENT must stay in the proposal.";
const externalText = "SYN-CROSS-PROJECT evidence must never be sent.";
const sourceText = "合成验收资料：客户要求核对样板验收方法 SYN-4021，不代表实际工况。";
const pollMs = 100;
// Exercise two idle scheduler loops (the worker currently polls every 700 ms).
const quietMs = 1_600;

type Session = { cookie: string; csrf: string };
type Run = {
  id: string;
  status: string;
  error?: string;
  unavailable: boolean;
  modelRequests: number;
  result: WorkspaceResult | null;
  sources: { id: string }[];
  events: { type: string; payload: Record<string, unknown> }[];
};
type Proposal = {
  id: string;
  edition: number;
  revision: number;
  body: {
    requirements: string;
    sections: { title: string; content: string; evidence: string; citations?: Citation[] }[];
  };
};

async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, loopback, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  return address.port;
}

async function close(server: Server) {
  if (!server.listening) return;
  const closed = new Promise<void>((resolve, reject) =>
    server.close(error => error ? reject(error) : resolve()));
  server.closeAllConnections();
  await closed;
}

async function until<T>(label: string, attempt: () => Promise<T | undefined> | T | undefined) {
  const deadline = Date.now() + 15_000;
  do {
    const result = await attempt();
    if (result !== undefined) return result;
    await delay(pollMs);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}

async function stop(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>(resolve => child.once("exit", () => resolve()));
  const force = setTimeout(() => child.kill("SIGKILL"), 5_000);
  child.kill("SIGTERM");
  try {
    await exited;
  } finally {
    clearTimeout(force);
  }
}

function fakeProvider() {
  type Message = { role: string; content: string | null };
  type Turn = { citation: Citation } & (
    { mode: "automation"; recordId: string }
    | { mode: "hold" }
    | { mode: "patch"; chapter: string }
  );
  let turn: Turn | undefined;
  let step = 0;
  let calls = 0;
  let held = false;
  let heldClosed = false;
  let error: unknown;
  const server = createServer(async (req, res) => {
    calls++;
    try {
      const current = turn;
      assert(current, "Unexpected model request");
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/v1/chat/completions");
      assert.equal(req.headers.authorization, `Bearer ${fakeKey}`);
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const payload = JSON.parse(raw) as { model: string; stream: boolean; messages: Message[] };
      assert.equal(payload.model, model);
      assert.equal(payload.stream, true, "Acceptance must run the Pi streaming client");
      for (const forbidden of ["SYN-HUMAN-PROSE", "SYN-HUMAN-REQUIREMENT", "SYN-CROSS-PROJECT"])
        assert(!raw.includes(forbidden), `Automation sent out-of-scope material: ${forbidden}`);
      if (current.mode === "hold") {
        assert.equal(step++, 0, "A guarded run made a second model request");
        res.writeHead(200, { "Content-Type": "text/event-stream" }).flushHeaders();
        held = true;
        res.once("close", () => { heldClosed = true; });
        return;
      }

      const id = "chatcmpl-" + randomUUID();
      const chunk = (delta: object, finishReason: string | null = null) =>
        `data: ${JSON.stringify({
          id, object: "chat.completion.chunk", created: 1, model,
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        })}\n\n`;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (step++ === 0) {
        assert(!payload.messages.some(message => message.role === "tool"), "No tools should have run yet");
        res.write(chunk({
          role: "assistant",
          tool_calls: [
            ["read_proposal", {}],
            ["read_project", {}],
            ["read_evidence", { versionId: current.citation.versionId, start: 0 }],
          ].map(([name, args], index) => ({
            index, id: `call_synthetic_${index}`, type: "function",
            function: { name, arguments: JSON.stringify(args) },
          })),
        }));
        res.write(chunk({}, "tool_calls"));
      } else {
        assert.equal(step, 2, "Unexpected extra model round trip");
        const toolText = payload.messages.filter(message => message.role === "tool")
          .map(message => message.content).join("\n");
        if (current.mode === "automation")
          assert(toolText.includes(current.recordId), "Pi did not receive the triggering project record");
        assert(toolText.includes(current.citation.quote), "Pi did not read the authorized evidence");
        const result: WorkspaceResult = {
          summary: "合成证据已核对，仍需人工确认。",
          facts: [{ label: "样板验收", text: "客户要求核对合成样板验收方法。", citations: [current.citation] }],
          questions: [{ question: "由谁确认样板验收？", reason: "合成流程验收", priority: "important" }],
          comparison: "", validationPlan: [], nextActions: ["人工核对验收范围"],
          chapters: current.mode === "patch"
            ? [{ sectionIndex: 0, content: current.chapter, citations: [current.citation] }]
            : [],
        };
        res.write(chunk({ role: "assistant", content: JSON.stringify(result) }));
        res.write(chunk({}, "stop"));
        turn = undefined;
      }
      res.end("data: [DONE]\n\n");
    } catch (issue) {
      error ??= issue;
      if (!res.headersSent) res.statusCode = 500;
      res.end();
    }
  });
  return {
    server,
    expect(next: Turn) { turn = next; step = 0; held = heldClosed = false; },
    get calls() { return calls; },
    get held() { return held; },
    get heldClosed() { return heldClosed; },
    check() { if (error) throw error; },
  };
}

function http(base: string) {
  async function request(session: Session | null, route: string, method = "GET", body?: unknown) {
    return fetch(`${base}/api${route}`, {
      method,
      headers: {
        origin: base,
        ...(session ? { cookie: session.cookie, "x-csrf-token": session.csrf } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
  }
  async function expect<T = unknown>(status: number, session: Session | null, route: string, method = "GET", body?: unknown) {
    const response = await request(session, route, method, body);
    const text = await response.text();
    assert.equal(response.status, status, `${method} ${route}: ${text}`);
    return JSON.parse(text) as T;
  }
  return {
    request, expect,
    ok: <T = unknown>(session: Session, route: string, method?: string, body?: unknown) =>
      expect<T>(200, session, route, method, body),
  };
}

async function verify() {
  const dir = await mkdtemp(join(tmpdir(), "workspace-upgrade-"));
  const provider = fakeProvider();
  const checks: string[] = [];
  let child: ChildProcess | undefined;
  let pool: typeof import("../server/db.js").pool | undefined;
  let logs = "";
  let appFailure: string | undefined;
  const pass = (check: string) => { checks.push(check); console.log(`PASS ${check}`); };
  try {
    // Set all filesystem configuration before dynamically importing DB/security modules.
    const isolated = {
      DATA_DIR: dir,
      SQLITE_PATH: join(dir, "sales.sqlite"),
      FILE_STORAGE_DIR: join(dir, "files"),
      DOTENV_CONFIG_PATH: join(dir, "no-dotenv"),
    };
    Object.assign(process.env, isolated);
    const db = await import("../server/db.js");
    pool = db.pool;
    const { passwordHash } = await import("../server/security.js");
    await db.migrateDatabase(await readFile(new URL("../server/schema.sql", import.meta.url), "utf8"));

    const providerPort = await listen(provider.server);
    const reservation = createServer();
    const appPort = await listen(reservation);
    await close(reservation);
    const base = `http://${loopback}:${appPort}`;
    child = spawn(process.execPath, [
      "--import", import.meta.resolve("tsx"), fileURLToPath(new URL("../server/index.ts", import.meta.url)),
    ], {
      cwd: dir,
      env: {
        ...isolated,
        HOST: loopback, PORT: String(appPort), APP_ORIGIN: base, WORKER_ENABLED: "true",
        MODEL_BASE_URL: `http://${loopback}:${providerPort}/v1`, MODEL_API_KEY: fakeKey, MODEL_ID: model,
        JOB_TIMEOUT_SECONDS: "25",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const app = child;
    let launchError: Error | undefined;
    app.on("error", issue => { launchError = issue; });
    app.on("exit", (code, signal) => { appFailure = `Isolated app exited (${signal ?? `code ${code}`})`; });
    for (const stream of [app.stdout, app.stderr])
      stream?.on("data", chunk => { logs = (logs + String(chunk)).slice(-16_000); });
    // Don't send any requests until our own child confirms the port it bound.
    await until("isolated API to listen", () => {
      if (launchError) throw launchError;
      assert(app.exitCode === null && app.signalCode === null, "Isolated app exited during startup");
      return logs.includes(`售前方案平台 ${base}`) ? true : undefined;
    });
    const api = http(base);
    assert.deepEqual(await api.expect(200, null, "/health"), { schema: db.schemaVersion });

    async function login(role: "engineer" | "finance") {
      const id = randomUUID(), email = `acceptance-${id}@example.test`;
      const password = randomBytes(24).toString("hex");
      await db.pool.execute("INSERT INTO sp_users (id,email,name,password_hash,roles) VALUES (?,?,?,?,?)",
        [id, email, `Synthetic ${role}`, passwordHash(password), JSON.stringify([role])]);
      await api.expect(401, null, "/login", "POST", { email, password: "incorrect-synthetic-password" });
      const response = await api.request(null, "/login", "POST", { email, password });
      assert.equal(response.status, 200);
      const user = await response.json() as { id: string; roles: string[]; csrf: string };
      assert.equal(user.id, id);
      assert.deepEqual(user.roles, [role]);
      const cookie = response.headers.get("set-cookie")?.split(";")[0];
      assert(cookie && cookie.startsWith("sp_session=") && user.csrf, "Login must return a session and CSRF token");
      return { id, cookie, csrf: user.csrf };
    }

    const owner = await login("engineer"), outsider = await login("engineer"), finance = await login("finance");
    await until("Pi worker to become ready", async () => {
      const config = await api.ok<{ runtime: string; model: string; configured: boolean; workerReady: boolean }>(
        owner, "/workspace/config");
      assert.equal(config.runtime, "pi-durable");
      assert.equal(config.model, model);
      assert.equal(config.configured, true);
      return config.workerReady ? true : undefined;
    });

    async function createProject(session: Session, title: string) {
      const customer = await api.ok<{ id: string }>(session, "/customers", "POST", {
        name: `${title} (synthetic customer)`, industry: "Software acceptance", contact: "",
      });
      const proposal = await api.ok<{ id: string }>(session, "/proposals", "POST", {
        title, customerId: customer.id, scene: "Synthetic workspace acceptance",
      });
      return `/proposals/${proposal.id}`;
    }

    const proposal = await createProject(owner, "Synthetic workspace acceptance");
    const otherProposal = await createProject(outsider, "Unrelated synthetic project");
    const project = `${proposal}/project`;
    const workspace = `${proposal}/workspace`;
    const automation = `${workspace}/automation`;
    const discovery = `${proposal}/evidence-discovery`;
    const readProject = (session = owner) => api.ok<{ edition: number; revision: number }>(session, project);
    const readAutomation = () => api.ok<AutomationState>(owner, automation);
    const readRuns = async () => (await api.ok<{ runs: Run[] }>(owner, workspace)).runs;
    const readProposal = () => api.ok<Proposal>(owner, proposal);
    const startingProject = await readProject();
    await api.expect(401, null, project);
    await api.expect(404, outsider, project);
    await api.expect(404, finance, project);
    await api.ok(owner, `${project}/reviewers`, "PUT", {
      requestId: randomUUID(), expectedEdition: startingProject.edition,
      expectedProjectRevision: startingProject.revision, financeId: finance.id, qualityId: null, legalId: null,
    });
    assert.equal((await readProject(finance)).edition, startingProject.edition);
    await api.expect(404, outsider, workspace);
    await api.expect(404, outsider, automation);
    pass("Login, owner access, assigned-finance access, and outsider isolation over HTTP");

    async function upload(session: Session, proposalPath: string, title: string, quote: string, allowModel: boolean, expiresOn?: string) {
      const result = await api.ok<{ versionId: string }>(session, "/documents", "POST", {
        title, proposalId: proposalPath.split("/").at(-1), kind: "customer", filename: "synthetic.txt",
        base64: Buffer.from(quote).toString("base64"), allowModel, ...(expiresOn ? { expiresOn } : {}),
      });
      return { versionId: result.versionId, quote, start: 0 };
    }
    const review = (session: Session, source: Citation, decision: "publish" | "withdraw") =>
      api.ok(session, `/documents/${source.versionId}/review`, "POST", { decision, note: "Synthetic acceptance review" });
    const find = (q: string, suffix = "") =>
      api.ok<EvidenceDiscoveryResult[]>(owner, `${discovery}?q=${encodeURIComponent(q)}${suffix}`);

    const source = await upload(owner, proposal, "Synthetic authorized source", sourceText, true);
    assert.deepEqual(await find(source.versionId), [], "Drafts must not be suggested");
    await review(owner, source, "publish");
    const downloaded = await api.request(owner, `/documents/${source.versionId}/download`);
    assert.equal(downloaded.status, 200);
    assert.equal(await downloaded.text(), sourceText, "Stored file round trip");
    const cross = await upload(outsider, otherProposal, "Synthetic unrelated source", externalText, true);
    const noConsent = await upload(owner, proposal, "Synthetic local-only source", "合成，仅允许本地查看。", false);
    const expiredSource = await upload(owner, proposal, "Synthetic expired source", "合成，原文已过期。", true, "2000-01-01");
    await review(outsider, cross, "publish");
    await review(owner, noConsent, "publish");
    await review(owner, expiredSource, "publish");
    await api.expect(404, outsider, `${discovery}?q=${source.versionId}`);
    assert.deepEqual(await find(source.versionId), [{
      versionId: source.versionId, title: "Synthetic authorized source", kind: "customer", version: 1,
      matchReasons: ["version-id"],
    }]);
    assert.deepEqual((await find("SYN-4021")).map(x => [x.versionId, x.matchReasons]), [[source.versionId, ["content"]]]);
    for (const hidden of [cross, noConsent, expiredSource]) assert.deepEqual(await find(hidden.versionId), []);
    assert.deepEqual(await find(source.versionId, "&kind=tds"), []);
    const initial = await readProposal();
    initial.body.requirements = humanRequirement;
    initial.body.sections[0].content = humanText;
    await api.ok(owner, proposal, "PUT", { expectedRevision: initial.revision, body: initial.body });
    const beforeAutomation = await readProposal();
    const runInput = {
      requestKey: randomUUID(), expectedEdition: initial.edition, expectedRevision: beforeAutomation.revision,
      versionIds: [cross.versionId], consent: true, instruction: "Synthetic negative scope check",
    };
    await api.expect(422, owner, `${workspace}/runs`, "POST", runInput);
    pass("Uploaded, published, and downloaded synthetic evidence; discovery returns IDs/metadata only and excludes drafts, cross-project, local-only, and expired sources");

    async function customerReply(citation: Citation, label: string, id: string = randomUUID()) {
      const { edition, revision } = await readProject();
      const input = {
        requestId: randomUUID(), id, expectedEdition: edition, expectedProjectRevision: revision,
        expectedRevision: 0, dependencies: [],
        data: {
          kind: "question", label, question: "Who verifies the synthetic acceptance method?", reason: "Software acceptance",
          blocking: false, resolved: true, answer: "The synthetic QA owner.", sourceNote: "Synthetic fixture",
          citations: [citation],
        },
      };
      const saved = await api.ok<{ id: string }>(owner, `${project}/records`, "POST", input);
      assert.deepEqual(await api.ok(owner, `${project}/records`, "POST", input), saved, "Trigger submission is idempotent");
      return saved.id;
    }
    async function actionFor(recordId: string) {
      const action = (await readAutomation()).actions.find(action => action.recordId === recordId);
      assert(action, `No local action for ${recordId}`);
      assert.equal(action.kind, "customer_reply");
      return action;
    }
    async function noMoreCalls(total: number, runCount: number) {
      await delay(quietMs);
      provider.check();
      assert.equal(provider.calls, total, "Unexpected model request");
      assert.equal((await readRuns()).length, runCount, "Unexpected queued or repeated run");
    }

    const localRecord = await customerReply(source, "Default local action");
    assert.equal((await readAutomation()).policy, undefined);
    const localAction = await actionFor(localRecord);
    assert.equal(localAction.runId, undefined);
    await noMoreCalls(0, 0);
    pass("Default change action stays local and does not enqueue a run or call a model");

    const settings = (expectedPolicyId: string | null, requestLimit = 2) => ({
      enabled: true, consent: true, expectedEdition: initial.edition, expectedPolicyId, requestLimit,
      kinds: ["customer_reply"], sourceIds: [source.versionId], expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const configure = (expectedPolicyId: string | null, requestLimit?: number) =>
      api.ok<{ id: string }>(owner, automation, "PUT", settings(expectedPolicyId, requestLimit));
    const pause = (expectedPolicyId: string) => api.ok<{ id: string }>(owner, automation, "PUT",
      { enabled: false, expectedEdition: initial.edition, expectedPolicyId });
    const wanted = settings(null);
    assert.equal((await api.ok<AutomationState>(finance, automation)).canConfigure, false);
    await api.expect(403, finance, automation, "PUT", wanted);
    await api.expect(404, outsider, automation, "PUT", wanted);
    await api.expect(403, { ...owner, csrf: "invalid" }, automation, "PUT", wanted);
    await api.expect(400, owner, automation, "PUT", { ...wanted, consent: false });
    const { consent: _consent, ...withoutConsent } = wanted;
    await api.expect(400, owner, automation, "PUT", withoutConsent);
    await api.expect(409, owner, automation, "PUT", { ...wanted, expectedEdition: initial.edition + 1 });
    await api.expect(422, owner, automation, "PUT", { ...wanted, sourceIds: [cross.versionId] });
    await api.expect(422, owner, automation, "PUT", { ...wanted, expiresAt: new Date(0).toISOString() });
    assert.equal((await readAutomation()).policy, undefined, "Denied settings must not persist");
    const concurrent = await Promise.all([
      api.request(owner, automation, "PUT", wanted), api.request(owner, automation, "PUT", wanted),
    ]);
    assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 409], "Only one CAS writer can win");
    const outcomes = await Promise.all(concurrent.map(async response => ({
      status: response.status, body: await response.json() as { id: string },
    })));
    const policyId = outcomes.find(outcome => outcome.status === 200)!.body.id;
    assert.equal((await readAutomation()).policy?.id, policyId);
    assert.equal((await api.ok<AutomationState>(finance, automation)).policy, undefined, "Policy details are owner-only");
    pass("Settings enforce role, access, CSRF, explicit consent, edition, source scope, expiry, and one-winner CAS");

    async function waitRun(recordId: string) {
      return until(`run for ${recordId} to settle`, async () => {
        provider.check();
        assert(!appFailure, appFailure);
        const action = await actionFor(recordId);
        const run = (await readRuns()).find(run => run.id === action.runId);
        return run && !["queued", "running"].includes(run.status) ? run : undefined;
      });
    }
    // Arm the provider before saving the event, so the real worker can claim it immediately.
    const realRecord = randomUUID();
    provider.expect({ mode: "automation", citation: source, recordId: realRecord });
    await customerReply(source, "Authorized automatic action", realRecord);
    const completed = await waitRun(realRecord);
    assert.equal(completed.status, "completed", completed.error);
    assert.equal(completed.modelRequests, 2);
    assert.deepEqual(completed.sources.map(x => x.id), [source.versionId]);
    assert.deepEqual(completed.result?.facts[0].citations, [source]);
    assert.deepEqual(completed.result?.chapters, []);
    assert.deepEqual(completed.events.filter(e => e.type === "tool_completed").map(e => e.payload.name),
      ["read_proposal", "read_project", "read_evidence"]);
    assert(completed.events.some(e => e.type === "queued" && e.payload.origin === "automation" && e.payload.policyId === policyId));
    assert.equal((await actionFor(realRecord)).runStatus, "completed");
    assert.equal((await actionFor(localRecord)).runId, undefined, "No backfill of pre-authorization events");
    assert.deepEqual(await readProposal(), beforeAutomation, "Automation must leave the saved proposal untouched");
    pass("Automatic customer reply completed through two real Pi SSE requests and three tools; cited candidate only, with saved proposal unchanged");

    assert.equal((await readAutomation()).policy?.requests, 2);
    assert.equal((await readAutomation()).policy?.state, "budget");
    const overBudget = await customerReply(source, "Out of budget");
    await noMoreCalls(2, 1);
    assert.equal((await actionFor(overBudget)).runId, undefined);
    assert.equal((await actionFor(realRecord)).runId, completed.id);
    pass("Spent request budget blocks fresh triggers; replay and worker polling did not duplicate the run");

    // P1: use an independent project with real evidence and a Pi-generated candidate,
    // so settings/record changes in the automation scenario cannot stale its basis.
    const patchSource = await upload(outsider, otherProposal, "Synthetic paragraph source", "合成段落演示：需核对验收范围。", true);
    const retainedSource = await upload(outsider, otherProposal, "Human-only paragraph reference", "合成旧引用，不可外发给模型。", false);
    await review(outsider, patchSource, "publish");
    await review(outsider, retainedSource, "publish");
    const patchBase = await api.ok<Proposal>(outsider, otherProposal);
    const originalChapter = "原稿第一段\n\n不变的过渡\n\n原稿第二段\n\n不变的收尾";
    patchBase.body.sections[0].content = originalChapter;
    patchBase.body.sections[0].evidence = "原稿的合成参考说明";
    patchBase.body.sections[0].citations = [retainedSource];
    await api.ok(outsider, otherProposal, "PUT", { expectedRevision: patchBase.revision, body: patchBase.body });
    const old = await api.ok<Proposal>(outsider, otherProposal);
    const candidateChapter = originalChapter.replace("原稿第一段", "候选第一段").replace("原稿第二段", "候选第二段");
    provider.expect({ mode: "patch", citation: patchSource, chapter: candidateChapter });
    const patchWorkspace = `${otherProposal}/workspace`;
    const patchRun = await api.ok<{ id: string }>(outsider, `${patchWorkspace}/runs`, "POST", {
      ...runInput, requestKey: randomUUID(), expectedEdition: old.edition, expectedRevision: old.revision,
      versionIds: [patchSource.versionId], instruction: "Prepare a synthetic paragraph candidate.",
    });
    await until("paragraph candidate to complete", async () => {
      provider.check();
      const state = await api.ok<{ runs: Run[] }>(outsider, patchWorkspace);
      const run = state.runs.find(run => run.id === patchRun.id);
      if (!run || ["queued", "running"].includes(run.status)) return;
      assert.equal(run.status, "completed", run.error);
      assert.equal(run.result?.chapters[0].content, candidateChapter);
      return true;
    });
    const patchPath = `${patchWorkspace}/runs/${patchRun.id}/apply`;
    const currentBody = structuredClone(old.body);
    currentBody.sections[0].content = originalChapter.replace("原稿第二段", "人工修订第二段");
    currentBody.sections[1].content = "人工修订未选章节";
    await api.ok(outsider, otherProposal, "PUT", { expectedRevision: old.revision, body: currentBody });
    await api.expect(404, owner, patchPath);
    const preview = await api.ok<WorkspacePatchPreview>(outsider, patchPath);
    assert.equal(preview.revision, old.revision + 1);
    assert.equal(preview.chapters.length, 1);
    const { edits, sectionIndex } = preview.chapters[0];
    assert.equal(sectionIndex, 0);
    assert.deepEqual(edits.map(edit => [edit.before, edit.after, Boolean(edit.conflict)]), [
      ["原稿第一段", "候选第一段", false], ["原稿第二段", "候选第二段", true],
    ]);
    const selection = {
      expectedEdition: preview.edition, expectedRevision: preview.revision, sectionIndexes: [], factIndexes: [],
      paragraphEdits: [{ sectionIndex, editIndex: edits[0].editIndex }],
    };
    await api.expect(409, outsider, patchPath, "POST", { ...selection, expectedRevision: old.revision });
    await api.expect(409, outsider, patchPath, "POST", {
      ...selection, paragraphEdits: [...selection.paragraphEdits, { sectionIndex, editIndex: edits[1].editIndex }],
    });
    const applied = await Promise.all([api.ok(outsider, patchPath, "POST", selection), api.ok(outsider, patchPath, "POST", selection)]);
    assert.deepEqual(applied, Array(2).fill({ ok: true, revision: preview.revision + 1 }));
    const finalPatch = await api.ok<Proposal>(outsider, otherProposal);
    assert.equal(finalPatch.revision, preview.revision + 1, "Identical concurrent applies must write once");
    assert.equal(finalPatch.body.sections[0].content, currentBody.sections[0].content.replace("原稿第一段", "候选第一段"));
    assert.deepEqual(finalPatch.body.sections.slice(1), currentBody.sections.slice(1));
    assert.deepEqual(finalPatch.body.sections[0].citations, currentBody.sections[0].citations);
    assert.equal(finalPatch.body.sections[0].evidence, `${old.body.sections[0].evidence}\n${workspaceParagraphReviewNote}`);
    pass("P1 HTTP paragraph preview/apply rebases the selected edit, refuses overlap and stale CAS, and preserves human edits with one idempotent write");

    const expiring = await configure(policyId, 4);
    // Move the persisted deadline, not the clock, so the worker is tested without a flaky real-time expiry race.
    await db.pool.execute("UPDATE sp_workspace_auto_policies SET expires_at=? WHERE id=?", [new Date(0).toISOString(), expiring.id]);
    assert.equal((await readAutomation()).policy?.state, "expired");
    const afterExpiry = await customerReply(source, "After policy expiry");
    await noMoreCalls(4, 1);
    assert.equal((await actionFor(afterExpiry)).runId, undefined);
    pass("Expired policy stays visible but cannot enqueue a new run");

    const active = await configure(expiring.id, 4);
    provider.expect({ mode: "hold", citation: source });
    const toPause = await customerReply(source, "Pause during SSE stream");
    await until("in-flight request to pause", () => { provider.check(); return provider.held || undefined; });
    const paused = await pause(active.id);
    await api.expect(409, owner, automation, "PUT", settings(active.id));
    assert.equal((await readAutomation()).policy?.state, "paused");
    const pausedRun = await waitRun(toPause);
    assert.equal(pausedRun.status, "failed");
    assert.equal(pausedRun.result, null);
    await until("paused SSE stream to disconnect", () => provider.heldClosed || undefined);
    const whilePaused = await customerReply(source, "While paused");
    await noMoreCalls(5, 2);
    assert.equal((await actionFor(whilePaused)).runId, undefined);
    pass("Pausing invalidates stale settings, aborts an in-flight stream, and blocks fresh triggers");

    const revocable = await configure(paused.id, 4);
    provider.expect({ mode: "hold", citation: source });
    const toRevoke = await customerReply(source, "Withdraw authorized source during SSE stream");
    await until("in-flight request to revoke", () => { provider.check(); return provider.held || undefined; });
    await review(owner, source, "withdraw");
    const revokedRun = await waitRun(toRevoke);
    assert.equal(revokedRun.status, "failed");
    assert.equal(revokedRun.result, null);
    await until("revoked SSE stream to disconnect", () => provider.heldClosed || undefined);
    assert((await readAutomation()).actions.some(action =>
      action.kind === "source_changed" && action.affected.includes(toRevoke) && !action.runId));
    assert.deepEqual(await find(source.versionId), []);
    await api.expect(422, owner, automation, "PUT", settings(revocable.id));
    await api.expect(422, owner, `${workspace}/runs`, "POST", { ...runInput, versionIds: [source.versionId] });
    const hidden = (await readRuns()).find(run => run.id === completed.id);
    assert(hidden?.unavailable);
    assert.equal(hidden.result, null);
    assert.deepEqual(hidden.sources, []);
    await noMoreCalls(6, 3);
    pass("Withdrawing authorized evidence aborts streaming, blocks discovery and new submissions, and hides prior results");
    console.log(`Workspace upgrade acceptance passed (${checks.length} checks, ${provider.calls} local SSE requests).`);
  } catch (error) {
    if (logs) console.error("Isolated application output:\n" + logs);
    throw error;
  } finally {
    try {
      await Promise.all([child && stop(child), close(provider.server)]);
    } finally {
      try {
        await pool?.end();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  }
}

await verify();
