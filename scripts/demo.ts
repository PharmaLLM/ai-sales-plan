import "dotenv/config";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { runProjectScenario, ScenarioAccounts } from "./project-scenario.js";
import type { UpgradeDemoEntry } from "./demo-upgrade.js";

const mode = process.argv[2];
const dataDir = resolve(process.env.DEMO_DATA_DIR || "./data/demo-instance");
const port = Number(process.env.DEMO_PORT || 3201);
const base = `http://127.0.0.1:${port}`;
const manifestPath = resolve(dataDir, "private-manifest.json");
Object.assign(process.env, {
  DATA_DIR: dataDir,
  SQLITE_PATH: resolve(dataDir, "sales-plan.sqlite"),
  FILE_STORAGE_DIR: resolve(dataDir, "files"),
  PORT: String(port),
  APP_ORIGIN: base,
  NODE_ENV: "demo",
  MODEL_API_KEY: process.env.DEMO_MODEL_API_KEY || "",
  WORKER_ENABLED: "true",
});

type DemoCase = Awaited<ReturnType<typeof runProjectScenario>>["entry"];
type DemoManifest = {
  createdAt: string;
  synthetic: true;
  accounts: ScenarioAccounts;
  work: DemoCase;
  approved: DemoCase;
  upgrade?: UpgradeDemoEntry;
};

function startProgram(script: string, ...args: string[]) {
  const child = spawn(process.execPath, ["--import", "tsx", script, ...args], { stdio: "inherit" });
  const exited = new Promise<number | null>((resolveExit, reject) => {
    child.once("error", reject);
    child.once("exit", resolveExit);
  });
  return { child, exited };
}

async function healthy() {
  try {
    const response = await fetch(base + "/api/health", { signal: AbortSignal.timeout(1000) });
    return response.ok;
  } catch {
    return false;
  }
}

async function save(manifest: DemoManifest) {
  const temporary = `${manifestPath}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(manifest, null, 2), { mode: 0o600, flag: "wx" });
  await rename(temporary, manifestPath);
}

async function addUpgrade() {
  const { prepareUpgradeDemo } = await import("./demo-upgrade.js");
  assert.ok(await healthy(), "演示服务尚未就绪，请先运行 npm run demo:start");
  const manifest: DemoManifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.upgrade = await prepareUpgradeDemo(base, manifest.accounts);
  await save(manifest);
  console.log("AI 原生升级演示已准备：资料开局、证据发现、变更待办和段落预览。");
}

async function prepare(ai: boolean) {
  const { createScenarioAccounts, runProjectScenario } = await import("./project-scenario.js");
  const { prepareUpgradeDemo } = await import("./demo-upgrade.js");
  assert.ok(await healthy(), "演示服务尚未就绪，请先运行 npm run demo:start");
  if (ai) assert.ok(process.env.MODEL_API_KEY, "请先配置 DEMO_MODEL_API_KEY");
  const accounts = await createScenarioAccounts();
  const { entry: work } = await runProjectScenario({ base, mode: "work", accounts, ai });
  const { entry: approved } = await runProjectScenario({ base, mode: "approved", accounts });
  const upgrade = await prepareUpgradeDemo(base, accounts);
  await save({ createdAt: new Date().toISOString(), synthetic: true, accounts, work, approved, upgrade });
  console.log("合成工作版、批准交付版和 AI 原生升级演示已准备。");
}

async function check() {
  const { rows, schemaVersion } = await import("../server/db.js");
  const { storedFile } = await import("../server/storage.js");
  const { projectHttp } = await import("./project-scenario.js");
  const manifest: DemoManifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const { call, login } = projectHttp(base);
  const [db] = await rows("SELECT MAX(version) AS version FROM sp_migrations");
  assert.equal(db.version, schemaVersion, "演示库结构不匹配");
  assert.ok(await healthy(), "演示服务不可用");
  const engineer = await login(manifest.accounts.engineer);
  const { work, approved } = manifest;
  const workPath = `/proposals/${work.id}`;
  const draft = await call(engineer, workPath);
  const staged = await call(engineer, workPath + "/project");
  assert.equal(draft.status, "DRAFT", "工作版状态已变化，可准备新一轮演示");
  assert.equal(draft.revision, work.revision, "工作版修订已变化，可准备新一轮演示");
  assert.ok(staged.records.some((r: any) => r.id === work.questionId && r.data.blocking && !r.data.resolved), "工作版的待答复问题已变化");
  assert.ok(staged.records.some((r: any) => r.id === work.evidenceRecordId && r.status === "confirmed" && !r.unavailable), "工作版缺少可追溯的已确认结论");
  const proof = await call(engineer, `/documents/${work.sourceId}`);
  assert.equal(proof.status, "published", "工作版依据已失效");
  if (work.candidateId) {
    const state = await call(engineer, workPath + "/workspace");
    assert.ok(state.runs.some((run: any) => run.id === work.candidateId && run.canApply), "预生成候选需要重新准备");
  }
  const frozen = await call(engineer, `/proposals/${approved.id}`);
  assert.equal(frozen.status, "APPROVED", "展示版状态已变化");
  assert.ok(frozen.requests.some((r: any) => r.id === approved.approvalId && r.steps.length === 6 && r.steps.every((s: any) => s.status === "approved")), "展示版审批不完整");
  const delivered = await call(engineer, `/proposals/${approved.id}/project`);
  assert.ok(delivered.deliveries.some((r: any) => r.approval_id === approved.approvalId && r.artifact_hash === approved.artifactHash), "找不到匹配的交付记录");
  const [file] = await rows("SELECT * FROM sp_artifacts WHERE request_id=? AND format='docx'", [approved.approvalId]);
  assert.equal(file?.sha256, approved.artifactHash, "批准文件指纹不匹配");
  await storedFile(file);
  if (manifest.upgrade) {
    const { checkUpgradeDemo } = await import("./demo-upgrade.js");
    await checkUpgradeDemo(base, manifest.accounts, manifest.upgrade);
  }
  console.log("演示预检通过。SQLite、演示账号、工作版依据、六节点批准、Word 文件及交付回执均已核对。"
    + (manifest.upgrade ? "升级演示的证据发现、变更待办和段落预览也已核对。" : "未包含升级演示，可运行 npm run demo:prepare -- --upgrade 补充。"));
}

async function start() {
  assert.ok(existsSync("dist/index.html"), "请先运行 npm run build");
  const migration = startProgram("scripts/db.ts", "migrate");
  assert.equal(await migration.exited, 0, "演示库初始化失败");
  const app = startProgram("server/index.ts");
  const stop = () => app.child.kill("SIGTERM");
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await Promise.race([
      app.exited.then(() => { throw new Error("演示服务提前退出"); }),
      (async () => {
        for (let attempt = 0; attempt < 50; attempt++) {
          if (await healthy()) return;
          await delay(200);
        }
        throw new Error("演示服务启动超时");
      })(),
    ]);
    if (!existsSync(manifestPath)) await prepare(false);
    console.log(`演示入口 ${base}，账号文件 ${manifestPath}`);
    process.exitCode = (await app.exited) ?? 1;
  } finally {
    stop();
    await app.exited;
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

try {
  if (mode === "start") await start();
  else if (mode === "check") await check();
  else if (mode === "prepare") {
    if (process.argv.includes("--upgrade")) {
      assert.ok(existsSync(manifestPath), "请先运行 npm run demo:prepare");
      await addUpgrade();
    } else if (existsSync(manifestPath) && !process.argv.includes("--new-run"))
      console.log("已有演示材料。使用 --new-run 创建独立的新一轮样板，或用 --upgrade 补充升级演示。");
    else await prepare(process.argv.includes("--ai"));
  } else throw new Error("使用 start、prepare 或 check");
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  const { pool } = await import("../server/db.js");
  await pool.end();
}
