import type { Citation } from "./evidence.js";

type Section = {
  title: string;
  content: string;
  evidence?: string;
  enabled?: boolean;
  required?: boolean;
  citations?: Citation[];
};

export type ReviewSnapshot = {
  edition: number;
  revision: number;
  body: {
    requirements: string;
    confirmedRequirements?: Citation[];
    productIds?: string[];
    productSpecs?: Record<string, string>;
    sections: Section[];
  };
  publicTerms?: string;
  confirmedConclusions?: { id: string; label: string; scope: string; interpretation: string; verification?: string }[];
};

type TextChange = { label: string; before: string; after: string };
export type ProposalChange = {
  id: string;
  label: string;
  fields: TextChange[];
  added: Citation[];
  removed: Citation[];
};

function textChanges(fields: [string, string | undefined, string | undefined][]): TextChange[] {
  return fields.flatMap(([label, before = "", after = ""]) => before === after ? [] : [{ label, before, after }]);
}

function citationDifference(before: Citation[] = [], after: Citation[] = []) {
  const key = ({ versionId, start, quote }: Citation) => JSON.stringify([versionId, start, quote]);
  const old = new Map(before.map(citation => [key(citation), citation]));
  const next = new Map(after.map(citation => [key(citation), citation]));
  return {
    added: [...next].filter(([id]) => !old.has(id)).map(([, citation]) => citation),
    removed: [...old].filter(([id]) => !next.has(id)).map(([, citation]) => citation),
  };
}

function sectionStatus(section?: Section) {
  if (!section) return "";
  if (section.enabled === false) return "停用";
  return section.required === false ? "可选" : "必填";
}

function fixedProducts(snapshot: ReviewSnapshot, names: Readonly<Record<string, string>>) {
  const { productIds = [], productSpecs = {} } = snapshot.body;
  return [...productIds].sort().map(id => {
    const spec = productSpecs[id];
    return `${names[id] || id.slice(0, 8)} · ${spec ? "参数档案 " + spec : "未固定参数档案"}`;
  }).join("\n");
}

export function proposalChanges(before: ReviewSnapshot, after: ReviewSnapshot, productNames: Readonly<Record<string, string>> = {}): ProposalChange[] {
  const changes: ProposalChange[] = [{
    id: "requirements",
    label: "客户需求",
    fields: textChanges([["需求正文", before.body.requirements, after.body.requirements]]),
    ...citationDifference(before.body.confirmedRequirements, after.body.confirmedRequirements),
  }, {
    id: "products",
    label: "关联产品与参数",
    fields: textChanges([["固定档案", fixedProducts(before, productNames), fixedProducts(after, productNames)]]),
    added: [], removed: [],
  }];
  const oldSections = before.body.sections, sections = after.body.sections;
  for (let index = 0; index < Math.max(oldSections.length, sections.length); index++) {
    const old = oldSections[index], next = sections[index];
    changes.push({
      id: `section-${index}`,
      label: next?.title || old.title,
      fields: textChanges([
        ["章节名称", old?.title, next?.title],
        ["章节状态", sectionStatus(old), sectionStatus(next)],
        ["正文", old?.content, next?.content],
        ["依据说明", old?.evidence, next?.evidence],
      ]),
      ...citationDifference(old?.citations, next?.citations),
    });
  }
  changes.push({
    id: "public-terms",
    label: "对客商务条件",
    fields: textChanges([["对客条款", before.publicTerms, after.publicTerms]]),
    added: [], removed: [],
  });
  const oldConclusions = new Map(before.confirmedConclusions?.map(item => [item.id, item]));
  const newConclusions = new Map(after.confirmedConclusions?.map(item => [item.id, item]));
  for (const id of new Set([...oldConclusions.keys(), ...newConclusions.keys()])) {
    const old = oldConclusions.get(id), next = newConclusions.get(id);
    changes.push({
      id: `conclusion-${id}`,
      label: next?.label || old!.label,
      fields: textChanges([["结论名称", old?.label, next?.label], ["结论", old?.interpretation, next?.interpretation], ["适用范围", old?.scope, next?.scope], ["验证次数与原始记录",old?.verification,next?.verification]]),
      added: [], removed: [],
    });
  }
  return changes.filter(change => change.fields.length || change.added.length || change.removed.length);
}
