import { mkdir, writeFile } from "node:fs/promises";
import { pool } from "../server/db.js";
import {
  createScenarioAccounts,
  removeScenarioAccounts,
  runProjectScenario,
} from "./project-scenario.js";

const base = process.env.PROJECT_VERIFY_BASE || "http://127.0.0.1:3201";
await mkdir("data/qa/project", { recursive: true });
const accounts = await createScenarioAccounts();
try {
  const { checks, bytes } = await runProjectScenario({
    base,
    accounts,
    mode: "verify",
    ai: process.argv.includes("--ai"),
    browser: process.argv.includes("--browser"),
  });
  await writeFile(
    "data/qa/project/result.json",
    JSON.stringify(
      {
        createdAt: new Date().toISOString(),
        synthetic: true,
        professionalValidation: false,
        checks,
      },
      null,
      2,
    ),
  );
  await writeFile("data/qa/project/approved-synthetic.docx", bytes!);
  console.log(JSON.stringify({ passed: true, checks }, null, 2));
} finally {
  await removeScenarioAccounts(accounts);
  await pool.end();
}
