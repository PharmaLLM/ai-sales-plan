import "dotenv/config";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export const dataDir = resolve(process.env.DATA_DIR || "./data");
export const databasePath = resolve(process.env.SQLITE_PATH || resolve(dataDir, "sales-plan.sqlite"));
export const schemaVersion = 12;

type Parameter = SQLInputValue | boolean;
type DbSession = {
  query(sql: string, args: Parameter[]): Promise<any[]>;
  execute(sql: string, args?: Parameter[]): Promise<{ changes: number | bigint }>;
};

let connection: DatabaseSync | undefined;
let pending = Promise.resolve();

function openDatabase() {
  if (!connection) {
    mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
    connection = new DatabaseSync(databasePath, { timeout: 2500 });
  }
  return connection;
}

function serial<T>(operation: () => T | Promise<T>) {
  const result = pending.then(operation);
  pending = result.then(() => {}, () => {});
  return result;
}

function parameters(args: Parameter[]) {
  return args.map(value => typeof value === "boolean" ? Number(value) : value);
}

const session: DbSession = {
  async query(sql, args) {
    return openDatabase().prepare(sql).all(...parameters(args));
  },
  async execute(sql, args = []) {
    return openDatabase().prepare(sql).run(...parameters(args));
  },
};

// Unrelated requests wait while an async transaction callback owns the connection.
export const pool = {
  query: (sql: string, args: Parameter[]) => serial(() => session.query(sql, args)),
  execute: (sql: string, args?: Parameter[]) => serial(() => session.execute(sql, args)),
  end: () => serial(() => { connection?.close(); connection = undefined; }),
};

export function rows(sql: string, args: Parameter[] = [], db: Pick<DbSession, "query"> = pool) {
  return db.query(sql, args);
}

export function tx<T>(fn: (db: DbSession) => Promise<T>) {
  return serial(async () => {
    const db = openDatabase();
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = await fn(session);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  });
}

export async function migrateDatabase(schema: string) {
  await serial(() => openDatabase().exec("PRAGMA journal_mode=WAL"));
  await tx(async db => {
    openDatabase().exec(schema);
    const columns = await rows("PRAGMA table_info(sp_document_versions)", [], db);
    if (!columns.some(column => column.name === "pdf_pages")) {
      await db.execute("ALTER TABLE sp_document_versions ADD COLUMN pdf_pages TEXT CHECK (json_valid(pdf_pages))");
    }
    await db.execute("INSERT INTO sp_migrations(version) VALUES (?) ON CONFLICT(version) DO NOTHING", [schemaVersion]);
  });
}

export const parse = (x: any) => (typeof x === "string" ? JSON.parse(x) : x);
