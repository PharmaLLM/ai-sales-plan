import assert from "node:assert/strict";
import test from "node:test";
import { tableCitationAddress } from "../shared/table-citation.js";

test("表格引文按原字符范围定位 CSV、跨项及可见 XLSX 工作表", () => {
  const csv = "[[CSV]]\n[[A1]] 字段名\n[[B7]] 合成读数";
  assert.deepEqual(tableCitationAddress("sample.csv", csv, csv.indexOf("合成读数"), csv.length), [{ sheet: "CSV", first: "B7", last: "B7" }]);
  assert.deepEqual(tableCitationAddress("sample.csv", csv, csv.indexOf("字段名"), csv.length), [{ sheet: "CSV", first: "A1", last: "B7" }]);
  const xlsx = '[[工作表 "前段"]]\n[[A1]] 客户口径\n[[工作表 "后段"]]\n[[A24]] 对照口径';
  assert.deepEqual(tableCitationAddress("sample.xlsx", xlsx, xlsx.indexOf("客户口径"), xlsx.length), [
    { sheet: "前段", first: "A1", last: "A1" }, { sheet: "后段", first: "A24", last: "A24" },
  ]);
});

test("旧 CSV 或无效的引文范围只能回到字符位置，不虚构坐标", () => {
  assert.deepEqual(tableCitationAddress("legacy.csv", "名,值\n样板,数据", 4, 8), []);
  assert.deepEqual(tableCitationAddress("not-a-table.txt", "[[CSV]]\n[[A1]] 内容", 15, 17), []);
  assert.deepEqual(tableCitationAddress("sample.csv", "[[CSV]]\n[[A1]] 内容", -1, 200), []);
});
