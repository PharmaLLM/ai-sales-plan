import { useState } from "react";
import type { Api } from "../Knowledge";
import {
  maxWorkspaceParagraphEdits,
  type WorkspaceParagraphSelection,
  type WorkspacePatchPreview as PatchPreview,
} from "../../shared/workspace-patch";
import type { WorkspaceApplySelection } from "../../shared/workspace";

type Props = {
  api: Api;
  proposalId: string;
  runId: string;
  onApplied: (revision: number) => void | Promise<void>;
  disabled?: boolean;
};

export function WorkspacePatchPreview(props: Props) {
  const { proposalId, runId } = props;
  const path = `/proposals/${encodeURIComponent(proposalId)}/workspace/runs/${encodeURIComponent(runId)}/apply`;
  return <ParagraphAdoption key={path} path={path} {...props} />;
}

function ParagraphAdoption({ api, path, onApplied, disabled }: Props & { path: string }) {
  const [preview, setPreview] = useState<PatchPreview>();
  const [selected, setSelected] = useState<WorkspaceParagraphSelection[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [applied, setApplied] = useState(false);
  const [error, setError] = useState("");

  async function load() {
    setLoading(true);
    setError("");
    try {
      setPreview(await api(path));
      setSelected([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "无法核对段落候选");
    } finally { setLoading(false); }
  }

  async function apply() {
    if (!preview || !selected.length || disabled || loading || saving || applied) return;
    const body: WorkspaceApplySelection = {
      expectedEdition: preview.edition, expectedRevision: preview.revision,
      sectionIndexes: [], factIndexes: [], paragraphEdits: selected,
    };
    setSaving(true);
    setError("");
    try {
      const { revision }: { revision: number } = await api(path, "POST", body);
      setApplied(true);
      try { await onApplied(revision); }
      catch { setError("修改已采用，但页面未能刷新。请重新加载方案。"); }
    } catch (e) {
      setError(e instanceof Error ? e.message : "无法采用所选修改");
    } finally { setSaving(false); }
  }

  return <section aria-label="按段落采用">
    {!applied && <button type="button" disabled={disabled || loading || saving} onClick={() => void load()}>
      {loading ? "正在核对现稿…" : preview ? "刷新段落对比" : "按段落核对与采用"}
    </button>}
    {error && <p role="alert">{error}</p>}
    {applied ? <p role="status">所选段落已采用，仍待专业审核。</p> : preview && <>
      <p className="hint">对比基于本轮原稿（现稿 r{preview.revision}）。仅写入所选修改，保留其余现稿与既有引用；候选章节引文并未核验所选段落，不会自动加入。每轮只能提交一次采用。</p>
      {!preview.chapters.length && <p>候选正文与原稿相同，没有可采用的段落修改。</p>}
      {preview.chapters.map(({ sectionIndex, title, edits }) => <fieldset key={sectionIndex} disabled={disabled || loading || saving}>
        <legend>第 {sectionIndex + 1} 章 · {title}</legend>
        {edits.map(({ editIndex, before, after, conflict }) => {
          const matches = (entry: WorkspaceParagraphSelection) => entry.sectionIndex === sectionIndex && entry.editIndex === editIndex;
          const checked = selected.some(matches);
          const label = before.length === 0 ? "新增" : after.length === 0 ? "删除" : "替换";
          return <div key={editIndex}>
            <label><input type="checkbox" checked={checked}
              disabled={!!conflict || (!checked && selected.length >= maxWorkspaceParagraphEdits)}
              onChange={event => {
                const next = event.target.checked;
                setSelected(previous => next ? [...previous, { sectionIndex, editIndex }] : previous.filter(entry => !matches(entry)));
              }} /> {label} {editIndex + 1}</label>
            {conflict && <p className="hint">不可采用：{conflict}</p>}
            <PatchText label="原稿" text={before} />
            <PatchText label="候选" text={after} />
          </div>;
        })}
      </fieldset>)}
      {preview.chapters.length > 0 && <button type="button"
        disabled={disabled || loading || saving || !selected.length} onClick={() => void apply()}>
        {saving ? "正在采用…" : `采用所选修改（${selected.length}）`}
      </button>}
    </>}
  </section>;
}

function PatchText({ label, text }: { label: string; text: string }) {
  return <div><small>{label}</small>
    <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{text === "" ? "（无）" : text.trim() ? text : JSON.stringify(text)}</pre>
  </div>;
}
