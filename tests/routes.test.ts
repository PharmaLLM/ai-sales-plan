import assert from "node:assert/strict";
import test from "node:test";
import { approvalPath, discardsDraft, editorPath, pagePaths, readRoute, workspacePath } from "../src/app/routes.js";

function parse(path: string) {
  const { pathname, search, hash } = new URL(path, "http://localhost");
  return readRoute({ pathname, search, hash });
}

test("恢复审批步骤、编制章节及工作空间记录的深链接", () => {
  assert.deepEqual(parse(approvalPath("proposal-1", "round-1", "step-1")), {
    page: "editor", proposalId: "proposal-1", requestId: "round-1", stepId: "step-1",
  });
  assert.deepEqual(parse(editorPath("proposal-1", { anchor: "section-2", jobId: "job-1" })), {
    page: "editor", proposalId: "proposal-1", anchor: "section-2", jobId: "job-1",
  });
  assert.deepEqual(parse(workspacePath("proposal-1", { view: "experiments", recordId: "test-1" })), {
    page: "workspace", proposalId: "proposal-1", view: "experiments", recordId: "test-1",
    runId: undefined, anchor: undefined,
  });
  assert.deepEqual(parse(workspacePath("proposal-1", { view: "ai", runId: "run-1", anchor: "workspace-validation-0" })), {
    page: "workspace", proposalId: "proposal-1", view: "ai", recordId: undefined,
    runId: "run-1", anchor: "workspace-validation-0",
  });
  assert.deepEqual(parse(pagePaths.new), { page: "new" });
  assert.deepEqual(parse("/proposals/%2F/editor"), { page: "not-found" });
});

test("仅在导航会丢失现有草稿时拦截", () => {
  const editor = parse(editorPath("proposal-1"));
  const workspace = parse(workspacePath("proposal-1"));
  const experiments = parse(workspacePath("proposal-1", { view: "experiments" }));
  const editorDraft = { editor: true, prompt: false, project: false };
  const prompt = { editor: false, prompt: true, project: false };
  const projectDraft = { ...prompt, project: true };

  assert.equal(discardsDraft(editor, parse(editorPath("proposal-1", { anchor: "section-2" })), editorDraft), false);
  assert.equal(discardsDraft(editor, parse(approvalPath("proposal-1", "round-1")), editorDraft), false);
  assert.equal(discardsDraft(editor, workspace, editorDraft), true);
  assert.equal(discardsDraft(workspace, experiments, prompt), false);
  assert.equal(discardsDraft(workspace, editor, prompt), true);
  assert.equal(discardsDraft(experiments, workspace, projectDraft), true);
  assert.equal(discardsDraft(experiments, parse(workspacePath("proposal-1", {
    view: "experiments", recordId: "record-1",
  })), projectDraft), false);
  assert.equal(discardsDraft(experiments, parse(workspacePath("proposal-2", {
    view: "experiments",
  })), projectDraft), true);
});
