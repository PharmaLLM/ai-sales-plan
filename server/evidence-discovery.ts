import type { Request, Response } from "express";
import { z } from "zod";
import { documentKinds, type EvidenceDiscoveryMatch, type EvidenceDiscoveryResult } from "../shared/evidence.js";
import { pool, rows } from "./db.js";

export const discoveryQuery = z.object({
  q: z.string().trim().max(200).default(""),
  kind: z.enum(documentKinds).optional(),
});

type VersionSummary = Omit<EvidenceDiscoveryResult, "matchReasons">;
type Version = VersionSummary & {
  filename: string;
  text_content: string;
};
const limit = 30;
const pageSize = 32;
const normalize = (s: string) => s.normalize("NFKC").toLowerCase();
const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const shanghaiDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" });

export function evidenceDiscoveryHandler(
  access: (req: Request, id: string) => Promise<{ id: string }>,
  db: Pick<typeof pool, "query"> = pool,
) {
  return async (req: Request<{ id: string }>, res: Response) => {
    const p = await access(req, req.params.id);
    const results = await discoverEvidence(p.id, discoveryQuery.parse(req.query), db);
    res.setHeader("Cache-Control", "no-store");
    res.json(results);
  };
}

function termMatcher(term: string) {
  // Match identifiers whole (PC-100 is not PC-1000), while allowing keywords
  // inside prose, including unsegmented Chinese and mixed-script descriptions.
  if (!/^[a-z0-9]+(?:[./_-][a-z0-9]+)*$/.test(term) || !/\d/.test(term))
    return (field: string) => field.includes(term);
  const escaped = term.replace(/[.]/g, "\\.");
  const identifier = new RegExp(
    `(?<![a-z0-9])(?<![a-z0-9][./_-])${escaped}(?![a-z0-9]|[./_-][a-z0-9])`,
  );
  return (field: string) => identifier.test(field);
}

function summary(v: VersionSummary, matchReasons: EvidenceDiscoveryMatch[]): EvidenceDiscoveryResult {
  return { versionId: v.versionId, title: v.title, kind: v.kind, version: v.version, matchReasons };
}

export async function discoverEvidence(
  proposalId: string,
  query: z.infer<typeof discoveryQuery>,
  db: Pick<typeof pool, "query"> = pool,
  now = new Date(),
): Promise<EvidenceDiscoveryResult[]> {
  // Same publication, proposal scope, consent and Shanghai expiry boundary as
  // loadAiSource. The caller must authorize the proposal before invoking this
  // read. Submission and execution still reauthorize explicitly selected IDs.
  const today = shanghaiDate.format(now);
  const scope = `FROM sp_document_versions v JOIN sp_documents d ON d.id=v.document_id
    WHERE (d.proposal_id=? OR d.proposal_id IS NULL)
    AND v.status='published' AND v.allow_model<>0
    AND (v.expires_on IS NULL OR v.expires_on='' OR substr(v.expires_on,1,10)>=?)
    ${query.kind ? "AND d.kind=?" : ""}`;
  const args = query.kind ? [proposalId, today, query.kind] : [proposalId, today];
  const projection = "v.id AS versionId,d.title,d.kind,v.version";
  if (!query.q) {
    const candidates: VersionSummary[] = await rows(
      `SELECT ${projection} ${scope} ORDER BY v.version DESC,d.title,v.id LIMIT ?`,
      [...args, limit], db,
    );
    return candidates.map(v => summary(v, []));
  }

  const normalized = normalize(query.q);
  const terms = [...new Set(normalized.match(/[\p{L}\p{N}\p{M}]+(?:[./_-][\p{L}\p{N}\p{M}]+)*/gu) ?? [])];
  if (!terms.length) return [];
  const matches = terms.map(termMatcher);
  const ranked: { score: number; key: string; hit: EvidenceDiscoveryResult }[] = [];
  let cursor = "";
  // Batch text reads and keep only the best hits in memory. An older version
  // or a match beyond the initial batch is not silently discarded.
  for (;;) {
    const candidates: Version[] = await rows(
      `SELECT ${projection},v.filename,v.text_content ${scope}
       AND v.id>? ORDER BY v.id LIMIT ?`,
      [...args, cursor, pageSize], db,
    );
    for (const v of candidates) {
      const title = normalize(v.title);
      const fields: [EvidenceDiscoveryMatch, string, number][] = [
        ["title", title, 8],
        ["filename", normalize(`${v.filename} ${v.filename.replace(/\.[^.]+$/, "")}`), 4],
        ["content", normalize(v.text_content), 1],
      ];
      const reasons = new Set<EvidenceDiscoveryMatch>();
      let score = 0;
      if (normalize(v.versionId) === normalized) {
        reasons.add("version-id");
        score = 16 * matches.length;
      } else {
        for (const match of matches) {
          let found = false;
          for (const [reason, value, weight] of fields) {
            if (!match(value)) continue;
            found = true;
            score += weight;
            reasons.add(reason);
          }
          if (!found) {
            score = 0;
            break;
          }
        }
      }
      if (!score) continue;
      ranked.push({ score, key: title, hit: summary(v, [...reasons]) });
    }
    ranked.sort((a, b) => b.score - a.score || compareText(a.key, b.key) ||
      b.hit.version - a.hit.version || compareText(a.hit.versionId, b.hit.versionId));
    if (ranked.length > limit) ranked.length = limit;
    if (candidates.length < pageSize) return ranked.map(entry => entry.hit);
    cursor = candidates.at(-1)!.versionId;
  }
}
