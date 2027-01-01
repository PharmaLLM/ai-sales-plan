import assert from "node:assert/strict";
import test from "node:test";
import { extract } from "../server/extract.js";
import { pdfPageRange, validQuote } from "../shared/evidence.js";

test("PDF 解析按原文偏移定位重复引文、跨页引文并记录未解析的末页", async () => {
  const { text, pdfPages, notes } = await extract("样板.pdf", fixturePdf(51));
  assert.ok(pdfPages);
  assert.equal(pdfPages.total, 51);
  assert.equal(pdfPages.ranges.length, 50);
  assert.match(notes.join(" "), /前50页/);
  const quote = "Repeated specification";
  const start = text.indexOf(quote);
  const secondStart = text.indexOf(quote, start + quote.length);
  assert.ok(validQuote(text, { versionId: "pdf", start: secondStart, quote }));
  assert.deepEqual(pdfPageRange(pdfPages, start, start + quote.length), { first: 1, last: 1 });
  assert.deepEqual(pdfPageRange(pdfPages, secondStart, secondStart + quote.length), { first: 2, last: 2 });
  assert.deepEqual(pdfPageRange(pdfPages, start, secondStart + quote.length), { first: 1, last: 2 });
  assert.equal(pdfPageRange(pdfPages, 0, start), null);
  assert.equal(pdfPageRange(pdfPages, start + 1, start + 1), null);
  assert.doesNotMatch(text, /\[\[第51页\]\]/);
});

function fixturePdf(pageCount: number) {
  const stream = "BT /F1 12 Tf 32 100 Td (Repeated specification) Tj ET\n";
  const pages = Array.from({ length: pageCount }, (_, index) => `${index + 5} 0 R`);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.join(" ")}] /Count ${pageCount} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
    ...pages.map(() => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R >>"),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}
