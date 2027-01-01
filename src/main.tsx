import React, { Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, createPath, parsePath, useBlocker, useLocation, useNavigate, type Path } from "react-router";
import { RouterProvider } from "react-router/dom";
import { roleLabels, statusLabels, type Role } from "../shared/workflow";
import "./style.css";
import { AppShell } from "./components/layout/AppShell";
import { NewProject } from "./features/NewProject";
import type { ReviewFocus, ReviewRound } from "./Presentation";
import type { ProposalDestination } from "./Operations";
import { approvalPath, discardsDraft, editorPath, pagePaths, proposalDestinationPath, readRoute, workspacePath, type TopPage } from "./app/routes";
import { Account, Assignments, Inbox, Knowledge, PageErrorBoundary, ProductSpecs, ProposalEditor, Templates, Workspace } from "./app/pages";
let csrf = "";
async function api(path: string, method = "GET", body?: any, signal?: AbortSignal) {
  const r = await fetch("/api" + path, {
    method,
    signal,
    headers: { "Content-Type": "application/json", "x-csrf-token": csrf },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await r.json();
  if (r.status === 401 && path !== "/login" && path !== "/me")
    window.dispatchEvent(new Event("session-expired"));
  if (!r.ok) throw new Error(data.error || "请求失败");
  return data;
}

function readProposal(id: string) {
  return Promise.all([api(`/proposals/${id}`), api(`/proposals/${id}/precheck`)]);
}

async function loadApproval(
  proposal: { id: string; owner_id: string; requests: ReviewRound[] },
  user: { id: string; roles: Role[] },
  requestId: string,
  stepId?: string,
) {
  const readPrevious = (id: string) => api(`/proposals/${proposal.id}/approvals/${id}`);
  const index = proposal.requests.findIndex(request => request.id === requestId);
  const round = proposal.requests[index];
  const canReadAll = proposal.owner_id === user.id || user.roles.includes("admin");
  const belongsToUser = (step: ReviewRound["steps"][number]) =>
    step.assignee_id === user.id && user.roles.includes(step.role);
  const review: ReviewFocus | undefined = round && {
    round,
    mine: round.steps.find(step => step.id === stepId)?.id ?? round.steps.find(belongsToUser)?.id,
    previous: proposal.requests.slice(index + 1).find(request => canReadAll || request.steps.some(belongsToUser)),
    readPrevious,
  };
  return { snapshot: await readPrevious(requestId), frozen: true, review };
}

function App() {
  const location = useLocation();
  const routerNavigate = useNavigate();
  const route = readRoute(location);
  const { page } = route;
  const proposalId = "proposalId" in route ? route.proposalId : undefined;
  const requestId = route.page === "editor" ? route.requestId : undefined;
  const stepId = route.page === "editor" ? route.stepId : undefined;
  const approvalKey = requestId ? `${proposalId}:${requestId}:${stepId ?? ""}` : "";
  const [user, setUser] = useState<any>(null),
    [ready, setReady] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [list, setList] = useState<any[]>([]),
    [users, setUsers] = useState<any[]>([]),
    [customers, setCustomers] = useState<any[]>([]),
    [products, setProducts] = useState<any[]>([]),
    [loadedProposal, setCurrent] = useState<any>(null),
    [editorDirty, setDirty] = useState(false),
    [search, setSearch] = useState(""),
    [audit, setAudit] = useState<any[]>([]);
  const [precheck, setPrecheck] = useState<any>(null);
  const [proposalError, setProposalError] = useState<{ id: string; message: string }>();
  const [loadedEditorId, setLoadedEditorId] = useState<string>();
  const [approvalResult, setApprovalResult] = useState<{ key: string; reader?: Awaited<ReturnType<typeof loadApproval>>; error?: string }>();
  const [workspaceDirty, setWorkspaceDirty] = useState({ prompt: false, project: false });
  const editing = page === "editor";
  const current = loadedProposal?.id === proposalId && (!editing || loadedEditorId === proposalId) ? loadedProposal : null;
  const dirty = editorDirty || workspaceDirty.prompt || workspaceDirty.project;
  const approval = approvalKey && approvalResult?.key === approvalKey ? approvalResult : undefined;
  const willDiscard = (next: Partial<Path>) =>
    discardsDraft(route, readRoute(next), { editor: editorDirty, ...workspaceDirty });
  const blocker = useBlocker(({ nextLocation, historyAction }) =>
    historyAction === "POP" && willDiscard(nextLocation));
  const has = (r: string) => user?.roles.includes(r);
  const clearSession = () => {
    csrf = "";
    setUser(null);
    setCurrent(null);
    setDirty(false);
    setWorkspaceDirty({ prompt: false, project: false });
    setApprovalResult(undefined);
    setProposalError(undefined);
    setLoadedEditorId(undefined);
    setPrecheck(null);
    setList([]);
    setUsers([]);
    setCustomers([]);
    setProducts([]);
    setAudit([]);
    setSearch("");
    setError("");
    setNotice("");
  };
  const run = async (fn: () => Promise<void>) => {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await fn();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const listSetters = {
    "/proposals": setList,
    "/users": setUsers,
    "/customers": setCustomers,
    "/products": setProducts,
  };
  const refresh = async (path?: keyof typeof listSetters) => {
    const lists = path ? [[path, listSetters[path]]] as const : Object.entries(listSetters);
    const results = await Promise.all(lists.map(([url]) => api(url)));
    lists.forEach(([, set], index) => set(results[index]));
  };
  useEffect(() => {
    const expired = () => {
      clearSession();
      setError("会话已失效，请重新登录");
    };
    window.addEventListener("session-expired", expired);
    return () => window.removeEventListener("session-expired", expired);
  }, []);
  useEffect(() => {
    api("/me")
      .then((u) => {
        csrf = u.csrf;
        setUser(u);
      })
      .catch(() => {})
      .finally(() => setReady(true));
  }, []);
  useEffect(() => {
    if (user) void run(refresh);
  }, [user]);
  useEffect(() => {
    if (!editing) setLoadedEditorId(undefined);
    if (!user || !proposalId) {
      setCurrent(null);
      setPrecheck(null);
      return;
    }
    if (!editing && loadedProposal?.id === proposalId) return;
    let active = true;
    setProposalError(undefined);
    void readProposal(proposalId).then(result => {
      if (!active) return;
      showProposal(result);
      if (editing) setLoadedEditorId(proposalId);
    }).catch(e => {
      if (active) setProposalError({ id: proposalId, message: e.message });
    });
    return () => { active = false; };
  }, [user, proposalId, editing]);
  useEffect(() => {
    setDirty(false);
    setWorkspaceDirty({ prompt: false, project: false });
  }, [page, proposalId]);
  useEffect(() => {
    if (!requestId || !current || !user) {
      setApprovalResult(undefined);
      return;
    }
    let active = true;
    void loadApproval(current, user, requestId, stepId).then(reader => {
      if (active) setApprovalResult({ key: approvalKey, reader });
    }).catch(e => {
      if (active) setApprovalResult({ key: approvalKey, error: e.message });
    });
    return () => { active = false; };
  }, [current, user, approvalKey]);
  useEffect(() => {
    if (!user) return;
    setError("");
    if (page === "audit" && has("admin")) void run(async () => setAudit(await api("/audit")));
  }, [page, user]);
  useEffect(() => {
    const fn = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", fn);
    return () => window.removeEventListener("beforeunload", fn);
  }, [dirty]);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (confirmLeave()) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
  const confirmLeave = () => {
    if (!confirm("有未保存修改，确定离开？")) return false;
    if (editorDirty) setDirty(false);
    return true;
  };
  const go = async (path: string, replace = false) => {
    if (path === createPath(location) || (willDiscard(parsePath(path)) && !confirmLeave())) return;
    await routerNavigate(path, { replace });
  };
  const navigate = (p: TopPage) => void go(pagePaths[p]);
  const open = (id: string, target?: ProposalDestination) => go(proposalDestinationPath(id, target));
  const closeApproval = () => {
    if (!proposalId) return;
    const step = approval?.reader?.review?.mine;
    void go(editorPath(proposalId, { anchor: step ? `review-step-${step}` : "review-controls" }), true);
  };
  const showProposal = ([p, check]: Awaited<ReturnType<typeof readProposal>>) => {
    setCurrent(p);
    setPrecheck(check);
  };
  const reloadProposal = async (id: string) => showProposal(await readProposal(id));
  const refreshSavedProposal = async (id: string) => {
    await reloadProposal(id);
    await refresh("/proposals");
  };
  const field = (e: React.FormEvent<HTMLFormElement>) =>
    Object.fromEntries(new FormData(e.currentTarget));
  const submitForm = (
    e: React.FormEvent<HTMLFormElement>,
    fn: (v: any) => Promise<void>,
  ) => {
    e.preventDefault();
    const form = e.currentTarget;
    const value = field(e);
    void run(async () => {
      await fn(value);
      form.reset();
      setNotice("已保存");
    });
  };
  if (!ready) return <div className="loading">正在连接工作台…</div>;
  if (!user)
    return (
      <div className="login">
        <div className="login-story">
          <div className="brand-mark">SP</div>
          <small>APPLICATION INTELLIGENCE</small>
          <h1>
            让每一份推荐，
            <br />
            都有依据。
          </h1>
          <p>
            从客户需求到技术与合规审核，
            <br />
            在同一工作台完成售前方案。
          </p>
          <span>应用匹配 / 技术依据 / 合规留痕</span>
        </div>
        <form
          className="login-form"
          onSubmit={(e) =>
            submitForm(e, async (b) => {
              const u = await api("/login", "POST", b);
              csrf = u.csrf;
              setUser(u);
            })
          }
        >
          <small>售前方案平台</small>
          <h2>登录工作台</h2>
          <p>使用管理员分配的账号继续</p>
          {error && (
            <div role="alert" className="error">
              {error}
            </div>
          )}
          <label>
            邮箱
            <input type="email" name="email" required autoComplete="username" />
          </label>
          <label>
            密码
            <input
              type="password"
              name="password"
              required
              autoComplete="current-password"
            />
          </label>
          <button disabled={busy} className="primary">
            {busy ? "登录中…" : "登录 →"}
          </button>
          <p className="hint">首次使用请由部署人员初始化管理员账号。</p>
        </form>
      </div>
    );
  const pending = list.filter((x) => x.status === "IN_REVIEW");
  const recent = page === "dashboard" ? [...list]
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)).slice(0, 6) : [];
  const workTitle = has("engineer") ? "今日推进" : has("finance") ? "财务复核" : has("chemist") ? "技术审核"
    : has("compliance") ? "合规复核" : has("quality") ? "供应与质量" : has("legal") ? "法务审核"
    : has("leader") ? "终审与交付" : "我的工作";
  const table = (items: any[]) => (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>方案 / 编号</th>
            <th>客户与场景</th>
            <th>负责人</th>
            <th>版本</th>
            <th>状态</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {items.map((p) => (
            <tr key={p.id}>
              <td>
                <strong>{p.title}</strong>
                <small>{p.code}</small>
              </td>
              <td>
                {p.customer_name}
                <small>{p.scene}</small>
              </td>
              <td>{p.owner_name}</td>
              <td>
                V{p.edition}.{p.revision}
              </td>
              <td>
                <span className={"badge " + p.status}>
                  {statusLabels[p.status]}
                </span>
              </td>
              <td>
                <button onClick={() => void open(p.id)}>
                  打开 →
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!items.length && (
        <div className="empty">{has("engineer")
          ? "还没有方案，点右上角「＋ 新建方案」开始吧"
          : "暂无可访问的方案，已分配的方案和审核任务将在此显示。"}</div>
      )}
    </div>
  );
  return (
    <AppShell
      page={page}
      proposalCode={current?.code}
      user={user}
      pendingCount={pending.length}
      dirty={dirty}
      busy={busy}
      onNavigate={navigate}
      onLogout={() => {
        if (dirty && !confirm("有未保存修改，确定退出？")) return;
        void run(async () => {
          await api("/logout", "POST");
          clearSession();
        });
      }}
    >
        <div className="content">
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          {notice && (
            <div className="notice" role="status">
              {notice}
            </div>
          )}
          <PageErrorBoundary key={page}>
            <Suspense fallback={<p role="status">正在加载页面…</p>}>
          {page === "not-found" && <section>
            <h1>页面不存在</h1>
            <button onClick={() => navigate("dashboard")}>返回工作台</button>
          </section>}
          {["users", "audit", "assignments"].includes(page) && !has("admin") && <section role="alert">
            此页面需要管理员权限。
          </section>}
          {proposalId && !current && (proposalError?.id === proposalId
            ? <p role="alert" className="error">{proposalError.message}</p>
            : <p role="status">正在加载方案…</p>)}
          {requestId && current && (!approval
            ? <p role="status">正在读取送审快照…</p>
            : approval.error && <section role="alert" className="error">
              <p>{approval.error}</p>
              <button onClick={closeApproval}>返回方案编制</button>
            </section>)}
          {page === "inbox" && <Inbox api={api} onOpen={open} />}
          {page === "templates" && <Templates api={api} user={user} />}
          {page === "account" && (
            <Account
              api={api}
              user={user}
              users={users}
              onSignedOut={() => {
                clearSession();
                setNotice("密码已修改，请用新密码重新登录");
              }}
            />
          )}
          {(page === "dashboard" ||
            page === "proposals" ||
            page === "approval") && (
            <>
              <div className="heading">
                <div>
                  <small>WORKSPACE</small>
                  <h1>
                    {page === "dashboard"
                      ? `Hi，${user.name} 👋`
                      : page === "approval"
                        ? "审批中心"
                        : "方案中心"}
                  </h1>
                  <p>
                    {page === "approval"
                      ? "打开审核中的方案，查看固定版本并办理本人待办。"
                      : page === "dashboard"
                        ? "先查看需要你处理的工作，再打开最近更新的方案。"
                        : "把客户需求转化为有技术依据、可追溯的应用方案。"}
                  </p>
                </div>
              </div>
              {page === "dashboard" ? <>
                <div className="p0-dashboard-grid">
                <section className="priority-work" aria-label="按本人职责显示的工作队列">
                  <div className="section-heading">
                    <h2>{workTitle} <small>我的工作队列</small></h2>
                    <button onClick={()=>navigate("inbox")}>全部待办 →</button>
                  </div>
                  <div className="p0-work-queue">
                    <Inbox compact api={api} onOpen={open}/>
                    <p className="hint p0-queue-hint">当前无需从此处办理事项时，可继续查看最近方案或进入全部待办。</p>
                  </div>
                </section>
                <section className="p0-recent" aria-label="最近方案">
                  <div className="section-heading">
                    <h2>最近方案</h2>
                    <button onClick={() => navigate("proposals")}>全部方案 →</button>
                  </div>
                  {!!recent.length ? <ul>
                    {recent.map(p => <li key={p.id}>
                      <div><strong>{p.title}</strong><small>{p.customer_name} · {p.code} · V{p.edition}.{p.revision}</small></div>
                      <span className={"badge " + p.status}>{statusLabels[p.status]}</span>
                      <button onClick={() => void open(p.id)}>打开 →</button>
                    </li>)}
                  </ul> : <p className="hint">{busy ? "正在读取最近方案…" : "暂无可访问的方案。"}</p>}
                </section>
                </div>
                <details className="stats-panel"><summary>数据概览</summary>
                <div className="stats">
                  {[
                    ["全部方案", list.length, "当前可访问范围"],
                    [
                      "编制中",
                      list.filter((x) =>
                        ["DRAFT", "CHANGES_REQUESTED"].includes(x.status),
                      ).length,
                      "完善需求与技术依据",
                    ],
                    ["审核中", pending.length, "按本轮实际节点审核"],
                    [
                      "已批准",
                      list.filter((x) => x.status === "APPROVED").length,
                      "可导出正式版本",
                    ],
                  ].map(([n, v, s]) => (
                    <div key={n}>
                      <span>{n}</span>
                      <b>{v}</b>
                      <small>{s}</small>
                    </div>
                  ))}
                </div>
                </details>
              </> : <section>
                <div className="section-heading">
                  <h2>{page === "approval" ? "审核中的方案" : "方案记录"}</h2>
                  <input
                    aria-label="搜索方案"
                    placeholder="搜方案、客户或编号…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  <button disabled={busy} onClick={() => void run(() => refresh("/proposals"))}>
                    刷新
                  </button>
                </div>
                {table(
                  (page === "approval" ? pending : list).filter((p) =>
                    `${p.title} ${p.customer_name} ${p.code}`.includes(search),
                  ),
                )}
              </section>}
            </>
          )}
          {page === "new" && !has("engineer") && (
            <section className="form-section">
              <h1>新建方案</h1>
              <p>新建方案需要“售前应用工程师”角色。当前账号角色：{user.roles.map((r: Role) => roleLabels[r]).join(" / ")}。</p>
              <p>{has("admin")
                ? "请在用户与角色中为需要编制方案的账号分配售前应用工程师角色，再使用该账号创建客户和方案。"
                : "请联系管理员分配售前应用工程师角色，或使用具备该角色的账号登录。"}</p>
              {has("admin") && (
                <button className="primary" onClick={() => navigate("users")}>
                  前往用户与角色
                </button>
              )}
            </section>
          )}
          {page === "new" && has("engineer") && (
            <NewProject api={api} busy={busy} customers={customers.filter(c => c.owner_id === user.id)}
              onCustomer={customer => setCustomers(current => current.some(c => c.id === customer.id) ? current :
                [...current, { ...customer, owner_id: user.id, industry: "", contact: "" }])}
              onCreated={async id => {
                await open(id);
                void refresh("/proposals").catch(() => { /* The new workspace reads the proposal directly. */ });
              }} />
          )}
          {route.page === "workspace" && current && <Workspace key={`${current.id}:${current.edition}`} api={api} proposal={current} user={user}
            precheck={precheck} target={route}
            onNavigate={target => void go(workspacePath(current.id, { ...target, runId: target.runId ?? route.runId }))}
            onCheck={async () => setPrecheck(await api(`/proposals/${current.id}/precheck`))}
            onReview={(requestId, stepId) => void go(approvalPath(current.id, requestId, stepId))}
            onDirty={(prompt, project) => setWorkspaceDirty({ prompt, project })}
            onSaved={() => refreshSavedProposal(current.id)}
            onEdit={(anchor, jobId) => void go(editorPath(current.id, { anchor, jobId }))} />}
          {route.page === "editor" && current && (
            <ProposalEditor key={current.id} api={api} current={current} precheck={precheck}
              user={user} users={users} products={products} busy={busy} dirty={editorDirty}
              anchor={route.anchor} jobId={route.jobId} approvalReader={approval?.reader} approvalOpen={!!requestId}
              onApprovalClose={closeApproval} onNavigate={go} onDirty={setDirty}
              onSaved={() => refreshSavedProposal(current.id)} setPrecheck={setPrecheck} setNotice={setNotice}
              run={run} submitForm={submitForm} />
          )}
          {page === "knowledge" && <Knowledge api={api} user={user} />}
          {page === "assignments" && has("admin") && (
            <Assignments api={api} users={users} />
          )}
          {page === "customers" && (
            <>
              <div className="heading">
                <div>
                  <small>CUSTOMERS</small>
                  <h1>客户管理</h1>
                  <p>维护本人客户档案，为需求和应用方案建立业务背景。</p>
                </div>
              </div>
              {has("engineer") && (
                <section>
                  <h2>新增客户</h2>
                  <form
                    className="inline-form"
                    onSubmit={(e) =>
                      submitForm(e, async (b) => {
                        await api("/customers", "POST", b);
                        await refresh("/customers");
                      })
                    }
                  >
                    <label>
                      客户名称
                      <input name="name" required maxLength={160} />
                    </label>
                    <label>
                      行业
                      <input name="industry" maxLength={100} />
                    </label>
                    <label>
                      联系人
                      <input name="contact" maxLength={160} />
                    </label>
                    <button disabled={busy} className="primary">
                      保存客户
                    </button>
                  </form>
                </section>
              )}
              <section>
                <table>
                  <thead>
                    <tr>
                      <th>客户</th>
                      <th>行业</th>
                      <th>联系人</th>
                    </tr>
                  </thead>
                  <tbody>
                    {customers.map((c) => (
                      <tr key={c.id}>
                        <td>{c.name}</td>
                        <td>{c.industry || "—"}</td>
                        <td>{c.contact || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!customers.length && <div className="empty">暂无客户档案</div>}
              </section>
            </>
          )}
          {page === "products" && (
            <>
              <div className="heading">
                <div>
                  <small>PRODUCTS</small>
                  <h1>产品档案</h1>
                  <p>
                    统一维护型号、CAS号及技术说明；具体适用性由专业人员审核。
                  </p>
                </div>
              </div>
              {has("admin") && (
                <section>
                  <h2>新增产品</h2>
                  <form
                    className="inline-form"
                    onSubmit={(e) =>
                      submitForm(e, async (b) => {
                        await api("/products", "POST", b);
                        await refresh("/products");
                      })
                    }
                  >
                    <label>
                      产品型号
                      <input name="code" required maxLength={80} />
                    </label>
                    <label>
                      名称
                      <input name="name" required maxLength={160} />
                    </label>
                    <label>
                      CAS号
                      <input name="cas" maxLength={80} />
                    </label>
                    <label>
                      技术说明
                      <textarea name="description" maxLength={20000} />
                    </label>
                    <button disabled={busy} className="primary">
                      保存产品
                    </button>
                  </form>
                </section>
              )}
              <ProductSpecs api={api} user={user} products={products} />
              <div className="product-grid">
                {products.map((p) => (
                  <section key={p.id}>
                    <small>{p.code}</small>
                    <h2>{p.name}</h2>
                    <span className="badge">CAS {p.cas || "未填写"}</span>
                    <p className="pre-wrap">
                      {p.description || "尚未提供技术说明"}
                    </p>
                  </section>
                ))}
              </div>
              {!products.length && (
                <section className="empty">
                  暂无产品，请管理员建立档案。
                </section>
              )}
            </>
          )}
          {page === "users" && has("admin") && (
            <>
              <div className="heading">
                <div>
                  <small>ADMINISTRATION</small>
                  <h1>用户与角色</h1>
                  <p>
                    五类固定角色，可兼任；每轮审核仍执行独立人员与禁止自审规则。
                  </p>
                </div>
              </div>
              <section>
                <h2>创建账号</h2>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const data = new FormData(e.currentTarget),
                      v = Object.fromEntries(data),
                      form = e.currentTarget;
                    void run(async () => {
                      await api("/users", "POST", {
                        ...v,
                        roles: data.getAll("roles"),
                      });
                      form.reset();
                      await refresh("/users");
                      setNotice("账号已创建");
                    });
                  }}
                >
                  <div className="inline-form">
                    <label>
                      姓名
                      <input name="name" required maxLength={80} />
                    </label>
                    <label>
                      邮箱
                      <input name="email" type="email" required />
                    </label>
                    <label>
                      初始密码
                      <input
                        name="password"
                        type="password"
                        minLength={12}
                        required
                        autoComplete="new-password"
                      />
                    </label>
                  </div>
                  <div className="checks">
                    {Object.entries(roleLabels).map(([r, l]) => (
                      <label key={r}>
                        <input type="checkbox" name="roles" value={r} />
                        {l}
                      </label>
                    ))}
                  </div>
                  <button className="primary" disabled={busy}>
                    创建账号
                  </button>
                </form>
              </section>
              <section>
                <table>
                  <thead>
                    <tr>
                      <th>姓名</th>
                      <th>邮箱</th>
                      <th>角色</th>
                      <th>状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.map((u) => (
                      <tr key={u.id}>
                        <td>{u.name}</td>
                        <td>{u.email}</td>
                        <td>
                          {u.roles.map((r: Role) => roleLabels[r]).join(" / ")}
                        </td>
                        <td>
                          <details>
                            <summary>
                              {u.active ? "启用" : "停用"} · 管理
                            </summary>
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                const d = new FormData(e.currentTarget);
                                void run(async () => {
                                  await api("/users/" + u.id, "PUT", {
                                    roles: d.getAll("roles"),
                                    active: d.get("active") === "on",
                                  });
                                  if (u.id === user.id) await refresh();
                                  else await refresh("/users");
                                  setNotice("用户权限已更新");
                                });
                              }}
                            >
                              {Object.entries(roleLabels).map(([r, l]) => (
                                <label key={r}>
                                  <input
                                    style={{ width: "auto" }}
                                    type="checkbox"
                                    name="roles"
                                    value={r}
                                    defaultChecked={u.roles.includes(r)}
                                  />
                                  {l}
                                </label>
                              ))}
                              <label>
                                <input
                                  style={{ width: "auto" }}
                                  type="checkbox"
                                  name="active"
                                  defaultChecked={!!u.active}
                                />
                                启用账号
                              </label>
                              <button disabled={busy}>保存权限</button>
                            </form>
                          </details>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            </>
          )}
          {page === "audit" && has("admin") && (
            <>
              <div className="heading">
                <div>
                  <small>AUDIT TRAIL</small>
                  <h1>审计日志</h1>
                  <p>最近200条业务操作，包含送审、审核、版本和正式导出。</p>
                </div>
              </div>
              <section>
                <table>
                  <thead>
                    <tr>
                      <th>时间</th>
                      <th>操作人</th>
                      <th>操作</th>
                      <th>方案</th>
                    </tr>
                  </thead>
                  <tbody>
                    {audit.map((a) => (
                      <tr key={a.id}>
                        <td>
                          {new Date(a.created_at).toLocaleString("zh-CN", {
                            timeZone: "Asia/Shanghai",
                          })}
                        </td>
                        <td>{a.actor_name}</td>
                        <td>{a.action}</td>
                        <td>{a.proposal_id || "系统管理"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            </>
          )}
          <footer>化学药剂售前方案平台 · 技术依据与审批记录贯穿每个版本</footer>
            </Suspense>
          </PageErrorBoundary>
        </div>
    </AppShell>
  );
}
const router = createBrowserRouter([{ path: "*", Component: App }]);
createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
