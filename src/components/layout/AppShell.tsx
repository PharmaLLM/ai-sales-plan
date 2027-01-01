import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import {
  BookOpen, Boxes, Building2, ClipboardCheck, Files, FileText, History, LayoutDashboard,
  ListTodo, Menu, PanelLeftClose, PanelLeftOpen, UserRound, UsersRound, Workflow, X,
} from "lucide-react";
import { roleLabels, type Role } from "../../../shared/workflow";
import type { TopPage } from "../../app/routes";

const navigation = {
  dashboard: { label: "工作台", icon: LayoutDashboard },
  inbox: { label: "我的待办", icon: ListTodo },
  templates: { label: "方案模板", icon: FileText },
  account: { label: "个人设置", icon: UserRound },
  proposals: { label: "方案中心", icon: Files },
  approval: { label: "审批中心", icon: ClipboardCheck },
  customers: { label: "客户管理", icon: Building2 },
  products: { label: "产品档案", icon: Boxes },
  knowledge: { label: "知识库", icon: BookOpen },
  users: { label: "用户与角色", icon: UsersRound },
  audit: { label: "审计日志", icon: History },
  assignments: { label: "流程分工", icon: Workflow },
};

const referencePages = ["customers", "products", "knowledge", "templates", "account"] as const;
const adminPages = ["users", "audit", "assignments"] as const;
const pages = {
  ...navigation,
  editor: { label: "方案工作区" },
  workspace: { label: "AI工作空间" },
  new: { label: "新建方案" },
  "not-found": { label: "页面不存在" },
};

export type Page = keyof typeof pages;

type AppShellProps = {
  page: Page;
  proposalCode?: string;
  user: { name: string; roles: Role[] };
  pendingCount: number;
  dirty: boolean;
  busy: boolean;
  onNavigate: (page: TopPage) => void;
  onLogout: () => void;
  children: ReactNode;
};

export function AppShell({ page, proposalCode, user, pendingCount, dirty, busy, onNavigate, onLogout, children }: AppShellProps) {
  const [collapsed, setCollapsed] = useState(false);
  const drawer = useRef<HTMLDialogElement>(null);
  const { key } = useLocation();
  useEffect(() => { drawer.current?.close(); }, [key]);
  const roleNames = user.roles.map(role => roleLabels[role]).join(" / ");
  const title = pages[page].label;
  const canCreate = user.roles.includes("engineer");
  const isAdmin = user.roles.includes("admin");
  const primaryPages = canCreate ? ["dashboard", "inbox", "proposals", "approval"] as const
    : ["dashboard", "inbox", "approval", "proposals"] as const;
  const navigationItems = (inDrawer: boolean) => (
    <nav className="app-navigation" aria-label="主导航">
      {primaryPages.map(id => item(id, inDrawer))}
      <details className="p0-nav-group" key={`reference:${page}`} open={referencePages.some(id => page === id) || undefined}>
        <summary title="资料与设置"><BookOpen size={16} aria-hidden="true"/><span>资料与设置</span></summary>
        {referencePages.map(id => item(id, inDrawer))}
      </details>
      {isAdmin && <details className="p0-nav-group" key={`admin:${page}`} open={adminPages.some(id => page === id) || undefined}>
        <summary title="管理"><UsersRound size={16} aria-hidden="true"/><span>管理</span></summary>
        {adminPages.map(id => item(id, inDrawer))}
      </details>}
    </nav>
  );
  const item = (id: keyof typeof navigation, inDrawer: boolean) => {
        const { label, icon: Icon } = navigation[id];
        const isCurrent = page === id || (id === "proposals" && ["workspace", "editor", "new"].includes(page));
        return (
          <button
            key={id}
            className={isCurrent ? "selected" : ""}
            aria-current={page === id ? "page" : undefined}
            aria-label={label}
            title={!inDrawer && collapsed ? label : undefined}
            onClick={() => {
              if (inDrawer && page === id) drawer.current?.close();
              onNavigate(id);
            }}
          >
            <Icon aria-hidden="true" size={18} />
            <span>{label}</span>
            {id === "approval" && pendingCount > 0 && <em title="可访问的审核中方案">{pendingCount}</em>}
          </button>
        );
  };

  return (
    <div className={`shell${collapsed ? " sidebar-collapsed" : ""}`}>
      <aside className="app-sidebar" id="desktop-navigation">
        <div className="brand">
          <b>SP<span>售前方案</span></b>
          <small>智能售前空间</small>
        </div>
        <button
          className="sidebar-toggle"
          aria-controls="desktop-navigation"
          aria-expanded={!collapsed}
          aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
          title={collapsed ? "展开侧栏" : "收起侧栏"}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? <PanelLeftOpen size={18} aria-hidden="true" /> : <PanelLeftClose size={18} aria-hidden="true" />}
        </button>
        {navigationItems(false)}
        <div className="side-footer" title={collapsed ? `${user.name} · ${roleNames}` : undefined}>
          <div className="avatar" aria-hidden="true">{user.name.slice(0, 1)}</div>
          <strong>{user.name}</strong>
          <small>{roleNames}</small>
        </div>
      </aside>
      <main>
        <header>
          <div className="app-context">
            <button
              className="mobile-navigation-toggle"
              aria-label="打开导航"
              aria-haspopup="dialog"
              onClick={() => drawer.current?.showModal()}
            >
              <Menu size={20} aria-hidden="true" />
            </button>
            <span>{proposalCode ? `方案中心 / ${proposalCode}` : "售前应用"} / {title}</span>
          </div>
          <div className="header-actions" aria-label="常用操作">
            {dirty && <span className="dirty-indicator" role="status">草稿未保存</span>}
            {(canCreate || isAdmin) && <button className={canCreate ? "primary" : undefined} disabled={busy}
              onClick={() => onNavigate("new")}>＋ 新建方案</button>}
            <button className="account-entry" onClick={() => onNavigate("account")} title={roleNames}>{user.name}</button>
            <button disabled={busy} onClick={onLogout}>退出登录</button>
          </div>
        </header>
        {children}
      </main>
      <dialog className="mobile-navigation" aria-label="导航" ref={drawer}>
        <div className="mobile-navigation-heading">
          <strong>售前方案</strong>
          <button autoFocus aria-label="关闭导航" onClick={() => drawer.current?.close()}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        {navigationItems(true)}
      </dialog>
    </div>
  );
}
