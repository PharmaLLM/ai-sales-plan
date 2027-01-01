import { matchPath, type Path } from "react-router";
import type { ProposalDestination } from "../Operations";
import type { ProjectView } from "../ProjectPanel";

export const pagePaths = {
  dashboard: "/",
  inbox: "/inbox",
  templates: "/templates",
  account: "/account",
  new: "/proposals/new",
  proposals: "/proposals",
  approval: "/approvals",
  customers: "/customers",
  products: "/products",
  knowledge: "/knowledge",
  users: "/admin/users",
  audit: "/admin/audit",
  assignments: "/admin/assignments",
} as const;

export type TopPage = keyof typeof pagePaths;
export type WorkspaceView = "ai" | "evidence" | ProjectView;

export type WorkspaceTarget = {
  view: WorkspaceView;
  recordId?: string;
  runId?: string;
  anchor?: string;
};

type EditorTarget = { anchor?: string; jobId?: string };
type Route =
  | { page: TopPage | "not-found" }
  | ({ page: "workspace"; proposalId: string } & WorkspaceTarget)
  | ({ page: "editor"; proposalId: string; requestId?: string; stepId?: string } & EditorTarget);

const workspaceViews: readonly WorkspaceView[] = ["ai", "application", "experiments", "value", "delivery", "evidence"];
const topPages = Object.keys(pagePaths) as TopPage[];

export function readRoute({ pathname = "/", search = "", hash = "" }: Partial<Path>): Route {
  const topPage = topPages.find(page => pagePaths[page] === (pathname.replace(/\/+$/, "") || "/"));
  if (topPage) return { page: topPage };

  const query = new URLSearchParams(search);
  const anchor = urlToken(hash.slice(1));
  const approval = matchPath("/proposals/:proposalId/approvals/:requestId", pathname);
  if (approval) {
    const proposalId = urlToken(approval.params.proposalId);
    const requestId = urlToken(approval.params.requestId);
    if (proposalId && requestId) {
      return { page: "editor", proposalId, requestId, stepId: urlToken(query.get("stepId")) };
    }
  }

  const proposal = matchPath("/proposals/:proposalId/:section?", pathname);
  const proposalId = urlToken(proposal?.params.proposalId);
  if (proposalId && proposal?.params.section === "editor") {
    return { page: "editor", proposalId, anchor, jobId: urlToken(query.get("jobId")) };
  }
  if (proposalId && (!proposal?.params.section || proposal.params.section === "workspace")) {
    const view = workspaceViews.find(view => view === query.get("view")) ?? "ai";
    return { page: "workspace", proposalId, view, anchor,
      recordId: urlToken(query.get("recordId")), runId: urlToken(query.get("runId")) };
  }
  return { page: "not-found" };
}

function urlToken(value?: string | null) {
  return value && /^[\w-]+$/.test(value) ? value : undefined;
}

export function workspacePath(proposalId: string, { view, recordId, runId, anchor }: WorkspaceTarget = { view: "ai" }) {
  return withTarget(`/proposals/${encodeURIComponent(proposalId)}/workspace`, {
    view: view !== "ai" ? view : undefined, recordId, runId,
  }, anchor);
}

export function editorPath(proposalId: string, { anchor, jobId }: EditorTarget = {}) {
  return withTarget(`/proposals/${encodeURIComponent(proposalId)}/editor`, { jobId }, anchor);
}

export function approvalPath(proposalId: string, requestId: string, stepId?: string) {
  return withTarget(`/proposals/${encodeURIComponent(proposalId)}/approvals/${encodeURIComponent(requestId)}`, { stepId });
}

function withTarget(path: string, values: Record<string, string | undefined>, anchor?: string) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value) query.set(key, value);
  return `${path}${query.size ? `?${query}` : ""}${anchor ? `#${encodeURIComponent(anchor)}` : ""}`;
}

export function proposalDestinationPath(proposalId: string, target?: ProposalDestination) {
  if (target?.view === "approval") return approvalPath(proposalId, target.requestId, target.stepId);
  if (target?.view === "editor") return editorPath(proposalId, { anchor: target.anchor });
  return workspacePath(proposalId, target);
}

export function discardsDraft(from: Route, to: Route, dirty: { editor: boolean; prompt: boolean; project: boolean }) {
  if (from.page === "editor") {
    return dirty.editor && (to.page !== "editor" || to.proposalId !== from.proposalId);
  }
  if (from.page === "workspace") {
    if (to.page === "workspace" && to.proposalId === from.proposalId) {
      return dirty.project && from.view !== to.view;
    }
    return dirty.prompt || dirty.project;
  }
  return false;
}
