export type ReviewHint = {
  text: string;
  kind: "commitment" | "conditional" | "approval";
};

const commitment = /保证(?:适用|兼容|达标|通过(?:客户)?验证|降本)|(?:确保|承诺)(?:适用|达标|降本)|已(?:经)?通过客户(?:验证|验收)/u;
const approval = /(?:本方案|该方案|当前方案|本版(?:方案|次)?)(?:现)?已(?:经)?(?:正式)?(?:批准|通过审批|获批)|^已(?:经)?(?:正式)?批准(?:本方案|当前方案|本版次)/u;
const negated = /(?:不(?:能|可|宜|得)?|未(?:能)?|没有|无法|并非|不能视为|不代表|尚未)(?:作出|宣称|声称|视为|认定)?\s*$/u;
const tentative = /假设|预计|拟(?:在|按|以|用于|写为)|待(?:确认|核实|验证)|尚需(?:确认|验证)|(?:若|如果).+[，,]/u;

export function reviewHints(content: string, approved?: boolean): ReviewHint[] {
  const hints: ReviewHint[] = [];
  for (const text of new Set(content.split(/(?<=[。！？!?；;])|\r?\n/u).map(line => line.trim()))) {
    if (/[？?]$/u.test(text)) continue;
    const claim = commitment.exec(text);
    if (claim && !negated.test(text.slice(0, claim.index))) {
      hints.push({ text, kind: tentative.test(text) ? "conditional" : "commitment" });
    }
    const status = approved === false && approval.exec(text);
    if (status && !negated.test(text.slice(0, status.index))) {
      hints.push({ text, kind: "approval" });
    }
  }
  return hints;
}
