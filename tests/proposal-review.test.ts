import assert from "node:assert/strict";
import test from "node:test";
import { proposalChanges, type ReviewSnapshot } from "../shared/proposal-review.js";

const first = { versionId: "source-1", start: 5, quote: "初版试验依据" };
const second = { versionId: "source-2", start: 5, quote: "新版试验依据" };
const baseline: ReviewSnapshot = {
  edition: 1, revision: 2,
  body: { requirements: "确认材料", productIds: ["B", "A"], productSpecs: { A: "spec-1" },
    sections: [{ title: "试验验证", content: "仅完成初步试验", citations: [first, second] }] },
};

test("版本对照识别换版引用、固定参数和正式结论，保留前后文本", () => {
  const next: ReviewSnapshot = {
    ...structuredClone(baseline), revision: 3, publicTerms: "只覆盖样件",
    confirmedConclusions: [{ id: "c1", label: "样件试验", scope: "仅固定工况", interpretation: "完成试验" }],
  };
  next.body.productSpecs!.A = "spec-2";
  next.body.sections[0].content = "固定工况下完成试验";
  next.body.sections[0].citations = [second, { ...first, start: 9 }];
  const changes = proposalChanges(baseline, next, { A: "样件 A" });
  assert.deepEqual(changes.map(change => change.id), ["products", "section-0", "public-terms", "conclusion-c1"]);
  assert.match(changes[0].fields[0].after, /样件 A · 参数档案 spec-2/);
  assert.deepEqual(changes[1].fields, [{ label: "正文", before: "仅完成初步试验", after: "固定工况下完成试验" }]);
  assert.deepEqual(changes[1].removed, [first]);
  assert.deepEqual(changes[1].added, [{ ...first, start: 9 }]);
});

test("来源和产品顺序、默认章节状态及历史快照缺省值不会产生差异", () => {
  const reordered = structuredClone(baseline);
  reordered.body.productIds!.reverse();
  reordered.body.sections[0].citations!.reverse();
  reordered.body.sections[0].enabled = true;
  reordered.body.sections[0].required = true;
  assert.deepEqual(proposalChanges(baseline, reordered), []);
});
