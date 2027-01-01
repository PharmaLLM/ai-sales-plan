import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Api } from "../Knowledge";
import { documentKinds, kindLabels, type EvidenceDiscoveryMatch, type EvidenceDiscoveryResult } from "../../shared/evidence";

const reasons: Record<EvidenceDiscoveryMatch, string> = {
  title: "标题", filename: "文件名", content: "原文关键词", "version-id": "版本 ID",
};

export function WorkspaceEvidenceDiscovery({ api, proposalId, scene, selected, eligibleIds, disabled, onSelect }: {
  api: Api; proposalId: string; scene: string; selected: string[]; eligibleIds: string[]; disabled: boolean;
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState(scene);
  const [kind, setKind] = useState("");
  const [search, setSearch] = useState<{ q: string; kind: string; request: number }>();
  const results = useQuery<EvidenceDiscoveryResult[]>({
    queryKey: ["workspace-evidence-discovery", proposalId, search],
    enabled: !!search,
    gcTime: 0,
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ q: search!.q });
      if (search!.kind) params.set("kind", search!.kind);
      return api(`/proposals/${proposalId}/evidence-discovery?${params}`, "GET", undefined, signal);
    },
  });
  const available = results.data?.filter(v => eligibleIds.includes(v.versionId));
  const submit = (q: string) => setSearch(previous => ({ q: q.trim(), kind, request: (previous?.request || 0) + 1 }));
  return <details className="workspace-source-select">
    <summary>发现相关资料</summary>
    <form className="workspace-discovery" onSubmit={event => { event.preventDefault(); submit(query); }}>
      <label>关键词或产品型号<input type="search" maxLength={200} value={query} onChange={event => setQuery(event.target.value)} /></label>
      <label>资料类型<select value={kind} onChange={event => setKind(event.target.value)}>
        <option value="">全部</option>
        {documentKinds.map(value => <option key={value} value={value}>{kindLabels[value]}</option>)}
      </select></label>
      <div className="actions">
        <button type="submit" disabled={disabled || results.isFetching}>查找资料</button>
        <button type="button" disabled={disabled || results.isFetching} onClick={() => { setQuery(""); submit(""); }}>浏览获准资料</button>
      </div>
    </form>
    <p className="hint">在服务器本地搜索当前项目及共享的获准资料；加入只改变本轮选择，不会发给模型。</p>
    {results.isFetching && <p role="status">正在核对可用资料…</p>}
    {results.error && <p role="alert" className="error">{results.error.message}</p>}
    {available && <ul className="workspace-discovery-results">
      {available.map(hit => <li key={hit.versionId}>
        <div><strong>{hit.title} · V{hit.version}</strong>
          <p className="hint">{kindLabels[hit.kind]}{hit.matchReasons.length ? ` · 匹配：${hit.matchReasons.map(reason => reasons[reason]).join("、")}` : ""}</p>
        </div>
        <button type="button" disabled={disabled || selected.includes(hit.versionId) || selected.length >= 8}
          aria-label={selected.includes(hit.versionId) ? `已选：${hit.title}` : `加入本轮：${hit.title}`}
          onClick={() => onSelect(hit.versionId)}>{selected.includes(hit.versionId) ? "已加入" : "加入本轮"}</button>
      </li>)}
    </ul>}
    {available && available.length === 0 && <p role="status" className="hint">没有匹配当前权限和筛选的资料，可调整关键词或类型。</p>}
  </details>;
}
