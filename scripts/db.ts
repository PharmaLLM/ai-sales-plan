import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { databasePath, migrateDatabase, pool, rows, schemaVersion, tx } from "../server/db.js";
import { passwordHash } from "../server/security.js";

async function bootstrap() {
  const password = process.env.BOOTSTRAP_PASSWORD;
  if (!password || password.length < 12)
    throw new Error("请配置至少12位的BOOTSTRAP_PASSWORD");
  const email = process.env.BOOTSTRAP_EMAIL || "admin@example.test";
  await tx(async db => {
    const [existing] = await rows("SELECT id FROM sp_users WHERE email=?", [email], db);
    if (existing) {
      console.log("账号已存在，未覆盖");
      return;
    }
    await db.execute("INSERT INTO sp_users(id,email,name,password_hash,roles) VALUES (?,?,?,?,?)", [
      randomUUID(), email, process.env.BOOTSTRAP_NAME || "系统管理员",
      passwordHash(password), JSON.stringify(["admin"]),
    ]);
    console.log("管理员已创建：", email);
  });
}

try {
  const mode = process.argv[2];
  if (mode === "check") {
    const [info] = await rows("SELECT sqlite_version() AS version");
    const tables = await rows("SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 'sp_*'");
    const schema = tables.some(table => table.name === "sp_migrations")
      ? (await rows("SELECT MAX(version) AS version FROM sp_migrations"))[0].version : null;
    const [integrity] = await rows("PRAGMA quick_check");
    const foreignKeys = await rows("PRAGMA foreign_key_check");
    if (integrity.quick_check !== "ok" || foreignKeys.length)
      throw new Error("SQLite 完整性或外键校验失败");
    console.log({ databasePath, sqlite: info.version, tables: tables.length, schema });
  } else if (mode === "migrate") {
    await migrateDatabase(await readFile(new URL("../server/schema.sql", import.meta.url), "utf8"));
    console.log(`SQLite 迁移 ${schemaVersion} 完成`);
  } else if (mode === "bootstrap") await bootstrap();
  else throw new Error("使用 check、migrate 或 bootstrap");
} catch (error) {
  console.error("数据库操作失败：", (error as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
