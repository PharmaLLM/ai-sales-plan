import { randomUUID } from "node:crypto";
import { Router } from "express";
import { editableStatus } from "../shared/ai.js";
import {
  automationInstructions, automationPolicyInput,
  type AutomationAction, type AutomationKind, type AutomationState,
} from "../shared/workspace-automation.js";
import { analyzeTest } from "../shared/project.js";
import type { WorkspaceInput } from "../shared/workspace.js";
import { parse, pool, rows, tx } from "./db.js";
import { loadAiSource } from "./jobs.js";
import { modelConfig, modelReady, providerFingerprint } from "./model.js";
import { projectPublicContext } from "./project.js";
import { ApiError, hash, requireRole } from "./security.js";

type Db = Pick<typeof pool, "query" | "execute">;
type Proposal = {
  id: string; edition: number; revision: number; title: string; scene: string;
  status: string; owner_id: string;
  body: {
    sections: { title: string; citations?: { versionId: string }[] }[];
    sectionBases?: Record<number, { records?: { id: string }[]; documents?: string[] }>;
  };
};
type Policy = {
  proposal_id: string; edition: number; id: string; owner_id: string; enabled: number;
  kinds: string; source_ids: string; model: string; provider: string;
  request_limit: number; requests: number; expires_at: string; after_event_id: number;
};
type Trigger = {
  id: number; payload: string; kind: AutomationKind; record_revision: number | null;
  plan_id?: string; route_id?: string;
  created_at: string; run_id?: string; run_status?: string; skipped_reason?: string;
};
type LoadProducts = (p: Proposal, sources: WorkspaceInput["sources"], db: Db) => Promise<WorkspaceInput["productContext"]>;

const triggerKind = `CASE
  WHEN e.type='source_changed' THEN 'source_changed'
  WHEN e.type='customer_feedback' THEN 'customer_reply'
  WHEN pr.kind='test_run' AND pr.status!='rejected' THEN 'test_result'
  WHEN pr.kind='question' AND pr.status!='rejected' AND json_extract(pr.data,'$.resolved')=1 THEN 'customer_reply'
END`;
const currentTriggers = `
  FROM sp_project_events e
  LEFT JOIN sp_project_records pr ON pr.id=json_extract(e.payload,'$.recordId') AND pr.proposal_id=e.proposal_id AND pr.edition=e.edition
  LEFT JOIN sp_project_records plan ON pr.kind='test_run' AND plan.kind='test_plan'
    AND plan.id=json_extract(pr.data,'$.planId') AND plan.proposal_id=e.proposal_id AND plan.edition=e.edition
  WHERE e.proposal_id=? AND e.edition=? AND e.resolved=0
    AND (
      e.type IN ('source_changed','customer_feedback') OR
      (e.type='object_changed' AND (${triggerKind}) IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM sp_project_events newer
        WHERE newer.proposal_id=e.proposal_id AND newer.edition=e.edition AND newer.type='object_changed'
          AND newer.id>e.id AND json_extract(newer.payload,'$.recordId')=pr.id
      ))
    )`;

function policyState(policy: Policy): NonNullable<AutomationState["policy"]>["state"] {
  if (!policy.enabled) return "paused";
  if (Date.parse(policy.expires_at) <= Date.now()) return "expired";
  if (policy.provider !== providerFingerprint() || policy.model !== modelConfig.model) return "model-changed";
  if (policy.requests >= policy.request_limit) return "budget";
  return "active";
}

function actionFor(proposal: Proposal, event: Trigger): AutomationAction {
  const { recordId, versionId, affected = [], chapters: knownChapters = [] } = parse(event.payload) as {
    recordId?: string; versionId?: string; affected?: string[]; chapters?: number[];
  };
  const linked = [...new Set([event.plan_id, event.route_id, ...affected].filter((id): id is string => !!id))];
  const impacted = new Set([recordId, ...linked]);
  const chapters = proposal.body.sections.flatMap((section, index) => {
    const basis = proposal.body.sectionBases?.[index];
    return knownChapters.includes(index) || basis?.records?.some(r => impacted.has(r.id)) ||
      (versionId && (basis?.documents?.includes(versionId) || section.citations?.some(c => c.versionId === versionId)))
      ? [{ index, title: section.title }]
      : [];
  });
  return { id: event.id, kind: event.kind, createdAt: event.created_at, recordId, affected: linked, chapters,
    runId: event.run_id ?? undefined, runStatus: event.run_status ?? undefined, skippedReason: event.skipped_reason ?? undefined };
}

async function loadSources(sourceIds: string[], proposalId: string, db: Db) {
  const sources: WorkspaceInput["sources"] = [];
  for (const id of sourceIds) {
    const s = await loadAiSource(id, proposalId, db);
    sources.push({ id: s.id, title: s.title, kind: s.kind, sha256: s.sha256, text: s.text_content, totalChars: s.text_content.length });
  }
  if (sources.reduce((n, s) => n + s.totalChars, 0) > 600000)
    throw new ApiError(422, "授权资料超过60万已解析字符，请减少范围");
  return sources;
}

export function workspaceAutomationRouter(access: any, audit: any) {
  const router = Router();
  router.get("/proposals/:id/workspace/automation", async (req, res) => {
    const p: Proposal = await access(req, req.params.id);
    const owner = p.owner_id === req.user.id && req.user.roles.includes("engineer");
    const [policy]: Policy[] = owner
      ? await rows("SELECT * FROM sp_workspace_auto_policies WHERE proposal_id=? AND edition=?", [p.id, p.edition]) : [];
    const events: Trigger[] = await rows(
      `WITH triggers AS (
        SELECT e.id,e.payload,e.created_at,pr.revision AS record_revision,${triggerKind} AS kind,
          plan.id AS plan_id,json_extract(plan.data,'$.recommendationId') AS route_id ${currentTriggers}
        ORDER BY e.id DESC LIMIT 20
      )
      SELECT t.*,w.id AS run_id,w.status AS run_status,a.skipped_reason
      FROM triggers t LEFT JOIN sp_workspace_auto_attempts a ON a.event_id=t.id
      LEFT JOIN sp_workspace_runs w ON w.id=a.run_id ORDER BY t.id DESC`,
      [p.id, p.edition],
    );
    const result: AutomationState = {
      edition: p.edition, canConfigure: owner && editableStatus(p.status), model: modelConfig.model, modelReady: modelReady(),
      policy: policy && { id: policy.id, enabled: !!policy.enabled, kinds: parse(policy.kinds), sourceIds: parse(policy.source_ids),
        model: policy.model, expiresAt: policy.expires_at, requestLimit: policy.request_limit, requests: policy.requests, state: policyState(policy) },
      actions: events.map(event => actionFor(p, event)),
    };
    res.json(result);
  });
  router.put("/proposals/:id/workspace/automation", async (req, res) => {
    const b = automationPolicyInput.parse(req.body);
    const id = await tx(async db => {
      const p: Proposal = await access(req, req.params.id, db);
      requireRole(req, "engineer");
      if (p.owner_id !== req.user.id) throw new ApiError(403, "只有项目负责人可管理自动推进");
      if (p.edition !== b.expectedEdition) throw new ApiError(409, "项目版次已改变，请刷新");
      const [old] = await rows("SELECT id FROM sp_workspace_auto_policies WHERE proposal_id=? AND edition=?", [p.id, p.edition], db);
      if ((old?.id ?? null) !== b.expectedPolicyId) throw new ApiError(409, "自动推进策略已变化，请刷新后再试");
      if (!b.enabled) {
        const replacement = old ? randomUUID() : null;
        if (replacement) await db.execute("UPDATE sp_workspace_auto_policies SET enabled=0,id=? WHERE id=?", [replacement, old.id]);
        await audit(db, req, "workspace.automation_paused", p.id, { edition: p.edition, policyId: old?.id });
        return replacement;
      }
      if (!editableStatus(p.status)) throw new ApiError(409, "当前版次只读");
      if (!modelReady()) throw new ApiError(503, "模型未配置，仍可使用人工推进");
      const now = Date.now(), expires = Date.parse(b.expiresAt);
      if (!(expires > now && expires <= now + 30 * 24 * 60 * 60 * 1000))
        throw new ApiError(422, "自动推进仅可授权未来30天内的期限");
      await loadSources(b.sourceIds, p.id, db);
      const [cutoff] = await rows("SELECT COALESCE(MAX(id),0) AS id FROM sp_project_events WHERE proposal_id=? AND edition=?", [p.id, p.edition], db);
      const id = randomUUID();
      await db.execute(
        `INSERT INTO sp_workspace_auto_policies
         (proposal_id,edition,id,owner_id,enabled,kinds,source_ids,provider,model,expires_at,request_limit,after_event_id)
         VALUES (?,?,?,?,1,?,?,?,?,?,?,?)
         ON CONFLICT(proposal_id,edition) DO UPDATE SET id=excluded.id,owner_id=excluded.owner_id,enabled=1,
           kinds=excluded.kinds,source_ids=excluded.source_ids,provider=excluded.provider,model=excluded.model,
           expires_at=excluded.expires_at,request_limit=excluded.request_limit,requests=0,after_event_id=excluded.after_event_id`,
        [p.id, p.edition, id, req.user.id, JSON.stringify(b.kinds), JSON.stringify([...b.sourceIds].sort()),
          providerFingerprint(), modelConfig.model, new Date(expires).toISOString(), b.requestLimit, cutoff.id],
      );
      await audit(db, req, "workspace.automation_enabled", p.id, { edition: p.edition, policyId: id,
        kinds: b.kinds, sourceIds: b.sourceIds, model: modelConfig.model, expiresAt: b.expiresAt, requestLimit: b.requestLimit });
      return id;
    });
    res.json({ id });
  });
  return router;
}

export async function scheduleWorkspaceAutomation(loadProducts: LoadProducts) {
  if (!modelReady()) return;
  return tx(async db => {
    const policies: Policy[] = await rows(
      `SELECT a.* FROM sp_workspace_auto_policies a
       JOIN sp_proposals p ON p.id=a.proposal_id AND p.edition=a.edition AND p.owner_id=a.owner_id
       JOIN sp_users u ON u.id=a.owner_id AND u.active=1
       WHERE a.enabled=1 AND a.requests<a.request_limit AND a.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
         AND a.provider=? AND a.model=? AND p.status IN ('DRAFT','CHANGES_REQUESTED','REJECTED')
         AND EXISTS (SELECT 1 FROM json_each(u.roles) WHERE value='engineer')
         AND NOT EXISTS (SELECT 1 FROM sp_workspace_runs w WHERE w.proposal_id=p.id AND w.status IN ('queued','running'))
         AND (SELECT COUNT(*) FROM sp_workspace_runs w WHERE w.requested_by=u.id AND w.status IN ('queued','running'))<3
       ORDER BY a.after_event_id`, [providerFingerprint(), modelConfig.model], db,
    );
    for (const policy of policies) {
      const [proposal] = await rows("SELECT * FROM sp_proposals WHERE id=?", [policy.proposal_id], db);
      const p: Proposal = { ...proposal, body: parse(proposal.body) };
      const events: Trigger[] = await rows(
        `SELECT e.id,e.payload,e.created_at,pr.revision AS record_revision,${triggerKind} AS kind,
           plan.id AS plan_id,json_extract(plan.data,'$.recommendationId') AS route_id ${currentTriggers}
         AND e.id>? AND e.type!='customer_feedback' AND (${triggerKind}) IN (SELECT value FROM json_each(?))
         AND NOT EXISTS (SELECT 1 FROM sp_workspace_auto_attempts a WHERE a.event_id=e.id)
         ORDER BY e.id DESC LIMIT 20`,
        [p.id, p.edition, policy.after_event_id, policy.kinds], db,
      );
      if (!events.length) continue;
      for (const event of events) {
        const action = actionFor(p, event);
        const triggerKey = action.recordId
          ? `${action.kind}:${action.recordId}:${event.record_revision}`
          : `${action.kind}:${action.id}`;
        const [recorded] = await rows(
          "SELECT event_id FROM sp_workspace_auto_attempts WHERE proposal_id=? AND edition=? AND trigger_key=?",
          [p.id, p.edition, triggerKey], db,
        );
        if (recorded) continue;
        const attemptKey = [action.id, p.id, p.edition, triggerKey, policy.id];
        const skip = (reason: string) => db.execute(
          "INSERT INTO sp_workspace_auto_attempts(event_id,proposal_id,edition,trigger_key,policy_id,skipped_reason) VALUES (?,?,?,?,?,?)",
          [...attemptKey, reason],
        );
        let sources: WorkspaceInput["sources"];
        try {
          sources = await loadSources(parse(policy.source_ids), p.id, db);
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          await skip("所授权的资料已不可用于模型，请人工核对范围。");
          continue;
        }
        const context = await projectPublicContext(p, db);
        const allowed = new Set(sources.map(s => s.id));
        const records = context.records.filter(r => "data" in r && r.data && !r.stale &&
          (r.status === "confirmed" || r.id === action.recordId) &&
          ["fact", "question", "recommendation", "test_plan", "test_run", "conclusion"].includes(r.kind) &&
          r.data.citations.length && r.data.citations.every(c => allowed.has(c.versionId)));
        if (action.recordId && !records.some(r => r.id === action.recordId)) {
          await skip("该次变更缺少本策略授权的有效原文，请人工补证。");
          continue;
        }
        // Avoid including projections derived from out-of-scope readings or commercial data.
        const snapshot = records.map(r => {
          if (!("data" in r)) return undefined;
          const { id, revision, kind, status, data, blocked } = r;
          return { id, revision, kind, status, data, blocked };
        }).filter(Boolean);
        const test = snapshot.find(r => r?.id === action.recordId)?.data;
        const plan = test?.kind === "test_run" ? snapshot.find(r => r?.id === test.planId)?.data : undefined;
        const trialAssessment = test?.kind === "test_run"
          ? plan?.kind === "test_plan" ? analyzeTest(plan, test) : { outcome: "unknown", reason: "本策略未授权可用的验证计划依据" }
          : undefined;
        const input: WorkspaceInput = {
          proposalId: p.id, edition: p.edition, revision: p.revision, title: p.title, scene: p.scene,
          requirements: "", sections: p.body.sections.map(s => ({ title: s.title, content: "", enabled: false })),
          instruction: automationInstructions[event.kind] +
            "如涉及原始试验，仅解读 read_project 提供的确定性判据；缺少判据时保留未知。本轮不准备正文补丁，chapters 必须为空。", sources,
          model: policy.model, provider: policy.provider, productContext: await loadProducts(p, sources, db),
          projectRevision: context.revision, projectContext: { records: snapshot, triggerRecordId: action.recordId, trialAssessment },
        };
        if (JSON.stringify(input).length > 900000) {
          await skip("本轮上下文超过上限，请缩小资料范围后人工运行。");
          continue;
        }
        const runId = randomUUID(), key = `automation:${action.id}`;
        await db.execute(
          "INSERT INTO sp_workspace_runs(id,proposal_id,requested_by,request_key,request_hash,input_snapshot) VALUES (?,?,?,?,?,?)",
          [runId, p.id, p.owner_id, key, hash(`${policy.id}:${triggerKey}`), JSON.stringify(input)],
        );
        await db.execute(
          "INSERT INTO sp_workspace_auto_attempts(event_id,proposal_id,edition,trigger_key,policy_id,run_id) VALUES (?,?,?,?,?,?)",
          [...attemptKey, runId],
        );
        await db.execute("INSERT INTO sp_workspace_events(run_id,type,payload) VALUES (?,'queued',?)",
          [runId, JSON.stringify({ origin: "automation", eventId: action.id, kind: action.kind, policyId: policy.id })]);
        return runId;
      }
    }
  });
}

export async function assertAutomationActive(runId: string, db: Db = pool) {
  const [attempt] = await rows("SELECT policy_id,event_id,proposal_id,edition FROM sp_workspace_auto_attempts WHERE run_id=?", [runId], db);
  if (!attempt) return undefined;
  const [active] = await rows(
    `SELECT a.id FROM sp_workspace_auto_policies a JOIN sp_project_events e ON e.id=?
     WHERE a.id=? AND a.enabled=1 AND a.proposal_id=? AND a.edition=? AND e.resolved=0
       AND a.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND a.provider=? AND a.model=?`,
    [attempt.event_id, attempt.policy_id, attempt.proposal_id, attempt.edition, providerFingerprint(), modelConfig.model], db,
  );
  if (!active) throw new ApiError(409, "自动推进策略已暂停、换版、失效，或事项已处理");
  return active.id as string;
}

export async function spendAutomationRequest(policyId: string, db: Db) {
  const result = await db.execute("UPDATE sp_workspace_auto_policies SET requests=requests+1 WHERE id=? AND enabled=1 AND requests<request_limit", [policyId]);
  if (!result.changes) throw new ApiError(429, "项目自动推进的模型请求额度已用完");
}
