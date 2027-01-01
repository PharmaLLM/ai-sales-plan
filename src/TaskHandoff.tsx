import React, { useEffect, useState } from "react";
import type { Api } from "./Knowledge";
import { Modal } from "./Presentation";

export type HandoffPrompt = {
  path: string;
  item: string;
  context: string;
  selection?: { kind?: "workspace-question" | "workspace-validation"; index: number };
};

export function TaskHandoffForm({ api, prompt, edition, ownerId, onClose, onSaved }: {
  api: Api; prompt: HandoffPrompt; edition: number; ownerId: string;
  onClose: () => void; onSaved: (id: string) => void;
}) {
  const [users, setUsers] = useState<{ id: string; name: string; active: boolean }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void api("/users").then(setUsers).catch(failure => setError(failure.message));
  }, [api]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError("");
    try {
      const result = await api(prompt.path, "POST", { ...fields, expectedEdition: edition, ...prompt.selection });
      onSaved(result.id);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <Modal title="指派协作待办" onClose={onClose}>
    <p><strong>{prompt.item}</strong></p>
    {prompt.context && <p>{prompt.context}</p>}
    <form onSubmit={event => void save(event)}>
      <label>待办名称<input required name="label" maxLength={200}/></label>
      <label>应交付内容与完成标准<textarea required name="description" minLength={4} maxLength={4000} rows={3}/></label>
      <label>责任人<select name="assigneeId" required defaultValue="">
        <option value="">选择已有项目读取权限的责任人</option>
        {users.filter(user => user.active).map(user => <option key={user.id} value={user.id}>{user.name}{user.id === ownerId ? " · 项目负责人" : ""}</option>)}
      </select></label>
      <label>期限<input required type="date" name="dueOn"/></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={busy || !users.length}>{busy ? "正在指派…" : "指派并查看待办"}</button>
    </form>
  </Modal>;
}
