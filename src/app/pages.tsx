import { Component, lazy, type ReactNode } from "react";

export const ProposalEditor = lazy(() => import("../features/ProposalEditor").then(m => ({ default: m.ProposalEditor })));
export const Workspace = lazy(() => import("../Workspace").then(m => ({ default: m.Workspace })));
export const Knowledge = lazy(() => import("../Knowledge").then(m => ({ default: m.Knowledge })));
export const Assignments = lazy(() => import("../Knowledge").then(m => ({ default: m.Assignments })));
export const ProductSpecs = lazy(() => import("../Matching").then(m => ({ default: m.ProductSpecs })));
export const Account = lazy(() => import("../Operations").then(m => ({ default: m.Account })));
export const Inbox = lazy(() => import("../Operations").then(m => ({ default: m.Inbox })));
export const Templates = lazy(() => import("../Operations").then(m => ({ default: m.Templates })));

export class PageErrorBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return <section role="alert">
        <h2>页面加载失败</h2>
        <button onClick={() => window.location.reload()}>重新加载</button>
      </section>;
    }
    return this.props.children;
  }
}
