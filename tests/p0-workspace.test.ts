import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ProjectNextAction, pcbaStages, projectNextAction, submissionPrecheckItems,
} from "../src/features/ProjectNextAction.js";
import { NewProject, customerMaterialBody, materialProblem, projectCreateBody } from "../src/features/NewProject.js";

type Inputs = Parameters<typeof projectNextAction>[0];
const draft: Inputs = {
  status: "DRAFT", hasPendingReview: false, myReview: false, editable: true, returned: false,
  readyToSubmit: false, requirementsSaved: false, hasRoutes: false, hasTrialBlocker: false, modelReady: true,
};

test("review, lock and returned paths do not offer model work", () => {
  assert.equal(projectNextAction({ ...draft, status: "IN_REVIEW", myReview: true, hasPendingReview: true, editable: false }).action, "review");
  assert.equal(projectNextAction({ ...draft, status: "IN_REVIEW", editable: false }).action, "waiting");
  assert.equal(projectNextAction({ ...draft, status: "APPROVED", editable: false }).action, "delivery");
  assert.equal(projectNextAction({ ...draft, status: "ARCHIVED", editable: false }).action, "inspect");
  assert.equal(projectNextAction({ ...draft, returned: true, status: "CHANGES_REQUESTED" }).action, "returned");
  assert.equal(projectNextAction({ ...draft, returned: true, editable: false }).action, "inspect");
});

test("submission readiness does not replace the ordinary project step when blocked", () => {
  assert.equal(projectNextAction({ ...draft, readyToSubmit: true }).action, "submission");
  assert.equal(projectNextAction({ ...draft }).action, "composer");
  assert.equal(projectNextAction({ ...draft, modelReady: false }).action, "requirements");
  assert.equal(projectNextAction({ ...draft, requirementsSaved: true, hasTrialBlocker: true }).action, "experiments");
  assert.equal(projectNextAction({ ...draft, requirementsSaved: true, hasRoutes: false }).action, "application");
  assert.equal(projectNextAction({ ...draft, requirementsSaved: true, hasRoutes: true }).action, "inspect");
});

test("the four PCBA stages preserve manual fallbacks and do not require a live model to preview", () => {
  for (const { id } of pcbaStages) {
    const pcba = { stage: id, evidence: "已有依据", hasCustomerEvidence: true, hasPreview: false, canPrepare: true };
    assert.equal(projectNextAction({ ...draft, pcba }).action, id);
    for (const patch of [{ modelReady: false, pcba }, { pcba: { ...pcba, hasCustomerEvidence: false } }, { pcba: { ...pcba, canPrepare: false } }]) {
      assert.equal(projectNextAction({ ...draft, ...patch }).action,
        id === "diagnosis" ? "application" : id === "proposal" ? "inspect" : "experiments");
    }
  }
  assert.equal(projectNextAction({ ...draft, modelReady: false, pcba: {
    stage: "proposal", evidence: "已完成", hasCustomerEvidence: false, hasPreview: true, canPrepare: false,
  } }).action, "proposal");
  assert.equal(projectNextAction({ ...draft, modelReady: false, pcba: {
    stage: "diagnosis", evidence: "待核对", hasCustomerEvidence: false, hasPreview: false, canPrepare: true, candidate: true,
  } }).action, "pcba-result");
});

test("precheck preserves API order and record destinations for distinct blockers sharing a message", () => {
  const first = { message: "验证不足", view: "experiments" as const, recordId: "test-1" };
  const second = { ...first, recordId: "test-2" };
  assert.deepEqual(submissionPrecheckItems({
    issues: [first.message, second.message, "章节已过时"],
    blockers: [first, second],
    targets: { "章节已过时": { anchor: "section-4" } },
  }), [
    { message: first.message, blocker: first, anchor: undefined },
    { message: second.message, blocker: second, anchor: undefined },
    { message: "章节已过时", blocker: undefined, anchor: "section-4" },
  ]);
  assert.deepEqual(submissionPrecheckItems({ issues: [], blockers: [second] })[0].blocker, second);
});

test("the stage card presents the rationale, evidence and effect separately from precheck", () => {
  const markup = renderToStaticMarkup(createElement(ProjectNextAction, {
    next: projectNextAction(draft), firstBlocker: true, action: "准备下一步任务",
    evidence: "已确认需求来源 1 条", onOpenPrecheck: () => undefined,
  }));
  assert.match(markup, /aria-label="方案首页"/);
  assert.match(markup, /为什么.*依据.*做完会怎样/);
  assert.match(markup, /href="#submission-precheck"/);
});

test("goal and authorized optional material use the existing create and upload payloads", () => {
  assert.deepEqual(projectCreateBody(" PCBA 清洗，降低返工率 ", "customer-1"), {
    title: "PCBA 清洗，降低返工率", scene: "PCBA 清洗，降低返工率", customerId: "customer-1",
  });
  assert.equal(projectCreateBody("客户目标", "customer-1", " 自定义标题 ").title, "自定义标题");
  assert.equal(projectCreateBody("🙂".repeat(90), "customer-1").title.length, 160);
  assert.equal(materialProblem({ name: "工况数据.CSV", size: 5 * 1024 * 1024 }), undefined);
  assert.ok(materialProblem({ name: "工况数据.pdf", size: 5 * 1024 * 1024 + 1 }));
  assert.ok(materialProblem({ name: "工况数据.exe", size: 500 }));
  assert.ok(materialProblem({ name: "工况数据.pdf", size: 0 }));
  assert.deepEqual(customerMaterialBody("proposal-1", "工况数据.pdf", "WA=="), {
    title: "工况数据.pdf", filename: "工况数据.pdf", base64: "WA==",
    kind: "customer", proposalId: "proposal-1", allowModel: false, expiresOn: null,
  });
});

test("project creation presents inline customer entry only when needed and keeps uploads optional", () => {
  const props = { api: async () => ({ id: "created" }), busy: false, onCustomer: () => undefined, onCreated: async () => {} };
  const noCustomers = renderToStaticMarkup(createElement(NewProject, { ...props, customers: [] }));
  assert.match(noCustomers, /name="customerName"/);
  assert.match(noCustomers, /<input(?=[^>]*name="scene")(?=[^>]*required="")[^>]*>/);
  assert.match(noCustomers, /type="file"[^>]*multiple/);
  assert.match(noCustomers, /上传不会许可模型使用，也不会发送给模型/);
  const oldCustomer = renderToStaticMarkup(createElement(NewProject, {
    ...props, customers: [{ id: "customer-1", name: "客户一" }],
  }));
  assert.match(oldCustomer, /value="customer-1" selected="">客户一/);
  assert.doesNotMatch(oldCustomer, /name="customerName"/);
  const manyCustomers = renderToStaticMarkup(createElement(NewProject, {
    ...props, customers: [{ id: "customer-1", name: "客户一" }, { id: "customer-2", name: "客户二" }],
  }));
  assert.match(manyCustomers, /value="" selected="">选择本人负责的客户/);
});
