import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("事务回滚后，排队的业务读取不会看到未提交的数据", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sales-plan-db-test-"));
  const previousPath = process.env.SQLITE_PATH;
  process.env.SQLITE_PATH = join(dir, "db.sqlite");
  const { pool, rows, tx } = await import("../server/db.js");
  try {
    await pool.execute("CREATE TABLE items(value INTEGER NOT NULL)");
    await pool.execute("INSERT INTO items VALUES (1)");
    let reportWrite!: () => void;
    let releaseTransaction!: () => void;
    const finishedWriting = new Promise<void>(resolve => { reportWrite = resolve; });
    const finishTransaction = new Promise<void>(resolve => { releaseTransaction = resolve; });
    const rollback = tx(async db => {
      await db.execute("UPDATE items SET value=2");
      reportWrite();
      await finishTransaction;
      throw new Error("回滚测试");
    });
    await Promise.race([finishedWriting, rollback]);
    const nextRead = rows("SELECT value FROM items");
    releaseTransaction();
    await assert.rejects(rollback, /回滚测试/);
    const [item] = await nextRead;
    assert.equal(item.value, 1);
  } finally {
    await pool.end();
    if (previousPath === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = previousPath;
    await rm(dir, { recursive: true, force: true });
  }
});
