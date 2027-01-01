import React, { useState } from "react";
import type { Citation } from "../shared/evidence";
import { diffLines } from "../shared/presentation";
import { proposalChanges, type ReviewSnapshot } from "../shared/proposal-review";
import type { Api } from "./Knowledge";

type ProductNames = Readonly<Record<string, string>>;
type SavedVersion = { id: number; edition: number; revision: number };

export function VersionChanges({ before, after, productNames, onOpenCitation }: {
  before: ReviewSnapshot;
  after: ReviewSnapshot;
  productNames: ProductNames;
  onOpenCitation?: (citation: Citation) => void;
}) {
  const [changesOnly, setChangesOnly] = useState(false);
  const changes = proposalChanges(before, after, productNames);
  return <div className="proposal-version-changes">
    <div className="section-heading">
      <p>V{before.edition}.{before.revision} → V{after.edition}.{after.revision}</p>
      {changes.some(change => change.fields.length > 0) && <label className="workspace-check">
        <input type="checkbox" checked={changesOnly} onChange={event => setChangesOnly(event.target.checked)} />
        只看变更
      </label>}
    </div>
    {changes.length === 0 && <p>两份快照中的需求、正文、引用和可对照的结论及条款一致。</p>}
    {changes.map(change => <details key={change.id} className="proposal-version-change">
      <summary>{change.label} · {[
        ...change.fields.map(field => field.label),
        ...(change.added.length || change.removed.length ? ["引用"] : []),
      ].join("、")}</summary>
      {change.fields.map(({ label, before, after }) => {
        const lines = diffLines(before, after);
        return <div key={label}>
          <h4>{label}</h4>
          <div className="proposal-version-pair">
            <VersionSide label="对照前" lines={lines.filter(line => line.kind !== "added")} changesOnly={changesOnly} />
            <VersionSide label="对照后" lines={lines.filter(line => line.kind !== "removed")} changesOnly={changesOnly} />
          </div>
        </div>;
      })}
      {change.removed.length > 0 && <CitationChanges label="移除的引用" citations={change.removed} onOpen={onOpenCitation}/>}
      {change.added.length > 0 && <CitationChanges label="新增的引用" citations={change.added} onOpen={onOpenCitation}/>}
    </details>)}
  </div>;
}

function VersionSide({ label, lines, changesOnly }: { label: string; lines: ReturnType<typeof diffLines>; changesOnly: boolean }) {
  const visible = lines.map((line, index) => ({ ...line, number: index + 1 }))
    .filter(line => !changesOnly || line.kind !== "same");
  return <div><small>{label}</small><pre>{visible.length ? visible.map(line =>
    <span key={line.number} className={`version-line ${line.kind}`}><i aria-hidden="true">{line.number}</i>{line.text || "\u00a0"}</span>)
    : lines.length ? "此侧无变更" : "无内容"}</pre></div>;
}

function CitationChanges({ label, citations, onOpen }: {
  label: string;
  citations: Citation[];
  onOpen?: (citation: Citation) => void;
}) {
  return <div><h4>{label}</h4><ul>{citations.map((citation, index) => <li key={index}>
    <span>{citation.quote}</span> {onOpen && <button type="button" onClick={() => onOpen(citation)}>定位原文 ↗</button>}
  </li>)}</ul></div>;
}

export function ProposalVersions({ api, proposal, productNames }: {
  api: Api;
  proposal: ReviewSnapshot & { id: string; versions: SavedVersion[] };
  productNames: ProductNames;
}) {
  const [before, setBefore] = useState(String(proposal.versions[0]?.id ?? ""));
  const [after, setAfter] = useState("saved");
  const [comparison, setComparison] = useState<{ before: ReviewSnapshot; after: ReviewSnapshot }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const options = [{ id: "saved", label: `V${proposal.edition}.${proposal.revision} · 当前已保存` }, ...proposal.versions.map(v =>
    ({ id: String(v.id), label: `V${v.edition}.${v.revision}` }))];

  async function compare() {
    setBusy(true);
    setComparison(undefined);
    setError("");
    try {
      const read = async (id: string): Promise<ReviewSnapshot> => id === "saved"
        ? proposal : (await api(`/proposals/${proposal.id}/history/${id}`)).snapshot;
      const [old, next] = await Promise.all([read(before), read(after)]);
      setComparison({ before: old, after: next });
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <div className="proposal-version-select">
      <label>基线版本<select value={before} disabled={busy} onChange={event => { setBefore(event.target.value); setComparison(undefined); }}>
        {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select></label>
      <label>对照版本<select value={after} disabled={busy} onChange={event => { setAfter(event.target.value); setComparison(undefined); }}>
        {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select></label>
      <button type="button" className="primary" disabled={busy || before === after || !before} onClick={() => void compare()}>
        {busy ? "读取快照中…" : "比较已保存版本"}
      </button>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    {comparison && <VersionChanges {...comparison} productNames={productNames}/>}
  </>;
}
