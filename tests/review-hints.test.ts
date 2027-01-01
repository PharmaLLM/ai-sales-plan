import assert from "node:assert/strict";
import test from "node:test";
import { reviewHints } from "../shared/review-hints.js";

test("承诺提示保留原句并区分明确条件、否定语境和重复文字", () => {
  const content = "引用 TDS 后仍保证适用。假设同工况，预计保证降本 2.5%。目前不能保证适用。引用 TDS 后仍保证适用。";
  assert.deepEqual(reviewHints(content, false), [
    { text: "引用 TDS 后仍保证适用。", kind: "commitment" },
    { text: "假设同工况，预计保证降本 2.5%。", kind: "conditional" },
  ]);
  assert.deepEqual(reviewHints("已通过客户验证。"), [{ text: "已通过客户验证。", kind: "commitment" }]);
  assert.deepEqual(reviewHints("这个工况可以保证适用吗？本方案已批准？", false), []);
});

test("办理状态提示只使用当前版次依据，历史表述或否定语境不误报", () => {
  const content = "上一版已批准。本方案已批准。不能视为本方案已批准。当前方案未获批。";
  assert.deepEqual(reviewHints(content, false), [{ text: "本方案已批准。", kind: "approval" }]);
  assert.deepEqual(reviewHints(content, true), []);
  assert.deepEqual(reviewHints(content), []);
});
