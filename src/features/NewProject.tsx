import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Api } from "../Knowledge";
import { evidenceUploadAccept } from "../../shared/evidence";

type Customer = { id: string; name: string };
type FileStatus = "waiting" | "reading" | "uploading" | "done" | "failed";
type Material = { id: string; file: File; status: FileStatus; error?: string };
export const materialAccept = evidenceUploadAccept;

export function materialProblem(file: Pick<File, "name" | "size">) {
  if (!file.name || file.name.length > 240 || /[/\\]/.test(file.name)) return "文件名无效或超过 240 字符";
  if (!materialAccept.split(",").includes(file.name.toLowerCase().match(/\.[^.]+$/)?.[0] ?? ""))
    return "仅支持 TXT、Markdown、CSV、XLSX、DOCX 和 PDF";
  if (!file.size || file.size > 5 * 1024 * 1024) return "文件必须大于 0 且不超过 5 MB";
}

export function projectCreateBody(goal: string, customerId: string, title = "") {
  const scene = goal.trim();
  return { title: title.trim() || Array.from(scene).slice(0, 80).join("").slice(0, 160), customerId, scene };
}

export function customerMaterialBody(proposalId: string, filename: string, base64: string) {
  return { title: filename.trim().slice(0, 200), kind: "customer", proposalId, filename, base64, allowModel: false, expiresOn: null } as const;
}

function readAsBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = reader.onabort = () => reject(new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

export function NewProject({ api, customers, busy, onCustomer, onCreated }: {
  api: Api; customers: Customer[]; busy: boolean;
  onCustomer: (customer: Customer) => void; onCreated: (id: string) => Promise<void>;
}) {
  const [customerId, setCustomerId] = useState("");
  const [newCustomer, setNewCustomer] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [goal, setGoal] = useState("");
  const [title, setTitle] = useState("");
  const [authorized, setAuthorized] = useState(false);
  const [materials, setMaterials] = useState<Material[]>([]);
  const [created, setCreated] = useState<string>();
  const [working, setWorking] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [fileError, setFileError] = useState("");
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const needsCustomer = newCustomer || !customers.length && !busy;
  const selectedCustomer = customers.some(c => c.id === customerId) ? customerId
    : customers.length === 1 ? customers[0].id : "";
  const locked = working || busy;
  const complete = materials.filter(m => m.status === "done").length;
  const remaining = materials.length - complete;
  const statusLabels: Record<FileStatus, string> = {
    waiting: "等待上传", reading: "读取文件中…", uploading: "正在上传并解析…", done: "已上传 · 仅人工使用", failed: "上传失败",
  };
  const addFiles = (files: FileList | File[]) => {
    const errors: string[] = [];
    const additions: Material[] = [];
    for (const file of Array.from(files)) {
      const problem = materialProblem(file);
      if (problem) { errors.push(`${file.name}: ${problem}`); continue; }
      if ([...materials, ...additions].some(m => m.file.name === file.name && m.file.size === file.size && m.file.lastModified === file.lastModified)) continue;
      additions.push({ id: crypto.randomUUID(), file, status: "waiting" });
    }
    if (additions.length) setMaterials(items => [...items, ...additions]);
    setFileError(errors.join("；"));
  };
  const updateMaterial = (id: string, status: FileStatus, error?: string) =>
    setMaterials(items => items.map(item => item.id === id ? { ...item, status, error } : item));
  const uploadMaterial = async (proposalId: string, item: Material) => {
    try {
      updateMaterial(item.id, "reading");
      const base64 = await readAsBase64(item.file);
      if (!mounted.current) return false;
      const body = customerMaterialBody(proposalId, item.file.name, base64);
      if (item.status === "failed") {
        // A request can persist the document before its response is lost. Reconcile
        // against the scoped library before retrying this non-idempotent POST.
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await item.file.arrayBuffer()));
        const sha256 = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
        const docs = await api(`/documents?proposalId=${proposalId}`);
        if (!mounted.current) return false;
        if (docs.some((d: any) => d.proposal_id === proposalId && d.kind === "customer" &&
            d.filename === body.filename && d.title === body.title && d.sha256 === sha256 && d.status !== "withdrawn")) {
          updateMaterial(item.id, "done");
          return true;
        }
      }
      updateMaterial(item.id, "uploading");
      await api("/documents", "POST", body);
      if (mounted.current) updateMaterial(item.id, "done");
      return true;
    } catch (e) {
      if (mounted.current) updateMaterial(item.id, "failed", e instanceof Error ? e.message : "上传失败");
      return false;
    }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (running.current || locked) return;
    if (remaining && !authorized) { setError("请确认有权保存这些客户资料，或移除待上传文件。"); return; }
    running.current = true; setWorking(true); setError("");
    try {
      let proposalId = created;
      if (!proposalId) {
        if (!goal.trim()) throw new Error("请填写客户目标或行业应用场景");
        let id = selectedCustomer;
        if (needsCustomer) {
          const name = customerName.trim();
          if (!name) throw new Error("请填写客户名称");
          const saved = await api("/customers", "POST", { name, industry: "", contact: "" });
          id = saved.id;
          if (!mounted.current) return;
          onCustomer({ id, name });
          setCustomerId(id); setCustomerName(""); setNewCustomer(false);
        }
        if (!id) throw new Error("请选择本人负责的客户");
        const saved = await api("/proposals", "POST", projectCreateBody(goal, id, title));
        proposalId = saved.id as string;
        if (!mounted.current) return;
        setCreated(proposalId);
      }
      let failed = false;
      for (const item of materials.filter(m => m.status !== "done")) {
        if (!mounted.current) return;
        if (!(await uploadMaterial(proposalId, item))) failed = true;
      }
      if (!mounted.current) return;
      if (failed) setError("方案已创建。可重试未上传的文件，或直接进入工作空间。");
      else await onCreated(proposalId);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      running.current = false;
      if (mounted.current) setWorking(false);
    }
  };
  return <section className="form-section p0-new-project">
    <h1>创建应用方案</h1>
    <p>先记录客户要解决的问题。正文、产品、验证与送审信息可稍后补充。</p>
    {error && <p className="error" role="alert">{error}</p>}
    {created && <p className="notice" role="status">方案已创建；再次操作只会处理尚未完成的资料。</p>}
    <form onSubmit={e => void submit(e)}>
      <label>行业应用场景 · 客户目标
        <input name="scene" required maxLength={200} disabled={locked || !!created} value={goal}
          onChange={e => setGoal(e.target.value)} placeholder="例如：PCBA 清洗，确认残留来源并降低返工率" />
      </label>
      {needsCustomer
        ? <div className="p0-inline-customer">
          <label>客户名称
            <input name="customerName" required maxLength={160} disabled={locked || !!created} value={customerName} onChange={e => setCustomerName(e.target.value)} />
          </label>
          <p className="hint">创建方案时先建立本人负责的客户档案。</p>
          {!!customers.length && <button type="button" disabled={locked || !!created} onClick={() => setNewCustomer(false)}>选择已有客户</button>}
        </div>
        : <div className="p0-inline-customer">
          <label>客户
            <select name="customerId" required disabled={locked || !!created} value={selectedCustomer} onChange={e => setCustomerId(e.target.value)}>
              <option value="">选择本人负责的客户</option>
              {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <button type="button" disabled={locked || !!created} onClick={() => setNewCustomer(true)}>＋ 新增客户</button>
        </div>}
      <details className="p0-project-title">
        <summary>自定义方案名称（可选）</summary>
        <label>方案名称
          <input name="title" maxLength={160} disabled={locked || !!created} value={title} onChange={e => setTitle(e.target.value)}
            placeholder="留空则使用客户目标" />
        </label>
      </details>
      <fieldset className="p0-materials" disabled={locked}>
        <legend>客户资料（可选）</legend>
        <label className={`p0-drop-zone${dragging ? " dragging" : ""}`}
          onDragOver={e => { e.preventDefault(); if (!locked) setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={e => { e.preventDefault(); setDragging(false); if (!locked) addFiles(e.dataTransfer.files); }}>
          拖放或选择文件 <small>TXT、Markdown、CSV、XLSX、DOCX、PDF · 每份最多 5 MB</small>
          <input name="file" type="file" multiple accept={materialAccept} onChange={e => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = "";
          }}/>
        </label>
        <p className="hint">仅保存到本方案，待复核后可作依据。上传不会许可模型使用，也不会发送给模型。</p>
        {fileError && <p className="error" role="alert">{fileError}</p>}
        {!!materials.length && <>
          <ul className="p0-material-list">
            {materials.map(item => <li key={item.id}>
              <div><strong>{item.file.name}</strong><small>{statusLabels[item.status]}{item.error ? ` · ${item.error}` : ""}</small></div>
              {item.status !== "done" && <button type="button" onClick={() => setMaterials(items => items.filter(m => m.id !== item.id))}>移除</button>}
            </li>)}
          </ul>
          <p role="status">已完成 {complete} / {materials.length} 份</p>
          {working && <progress aria-label="资料上传进度" value={complete} max={materials.length}/>}
          {!!remaining && <label className="workspace-check">
            <input type="checkbox" checked={authorized} onChange={e => setAuthorized(e.target.checked)} />
            <span>我有权将所选客户资料保存到此方案</span>
          </label>}
        </>}
      </fieldset>
      <div className="actions">
        <button className="primary" disabled={locked}>
          {working ? "正在处理…" : created ? remaining ? "重试未完成的上传 →" : "进入工作空间 →" : "创建并进入工作空间 →"}
        </button>
        {created && !!remaining && <button type="button" disabled={locked} onClick={() => void onCreated(created)}>
          暂不上传，进入工作空间 →
        </button>}
      </div>
    </form>
  </section>;
}
