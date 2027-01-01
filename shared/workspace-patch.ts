import type { Citation } from "./evidence.js";

export const maxWorkspaceParagraphEdits = 100;
export const workspaceParagraphReviewNote = "本章采用的 AI 段落未经逐段核验；既有引用及依据不证明新文字，仍须专业审核。";

export type WorkspaceParagraphSelection = { sectionIndex: number; editIndex: number };
export type WorkspaceParagraphSplice = { start: number; end: number; before: string; after: string };
export type WorkspacePatchPreview = {
  edition: number;
  revision: number;
  chapters: {
    sectionIndex: number;
    title: string;
    edits: (WorkspaceParagraphSplice & { editIndex: number; conflict?: string })[];
  }[];
};

type Anchor = { start: number; end: number; index: number };

// Proposals are plain text. A non-blank line is a possible anchor, and each
// splice may span multiple lines. All offsets are exact UTF-16 offsets; no
// normalization of paragraph separators, whitespace, or line endings.
function uniqueParagraphs(text: string) {
  const paragraphs = new Map<string, Anchor | null>();
  let index = 0;
  for (const { 0: line, index: start } of text.matchAll(/[^\r\n]+/g)) {
    if (!line.trim()) continue;
    paragraphs.set(line, paragraphs.has(line) ? null : { start, end: start + line.length, index });
    index++;
  }
  return paragraphs;
}

export function deriveWorkspaceParagraphEdits(base: string, candidate: string): WorkspaceParagraphSplice[] {
  if (base === candidate) return [];
  const baseParagraphs = uniqueParagraphs(base);
  const candidateParagraphs = uniqueParagraphs(candidate);
  const matches = [...baseParagraphs].flatMap(([line, before]) => {
    const after = candidateParagraphs.get(line);
    return before && after ? [{ before, after }] : [];
  });

  // A repeated or reordered paragraph cannot identify a position. Group the
  // entire ambiguous region into one splice bounded by unambiguous anchors.
  const suffixMin = new Array<number>(matches.length + 1);
  suffixMin[matches.length] = Infinity;
  for (let i = matches.length - 1; i >= 0; i--)
    suffixMin[i] = Math.min(suffixMin[i + 1], matches[i].after.index);

  const edits: WorkspaceParagraphSplice[] = [];
  let baseStart = 0, candidateStart = 0, maxPrior = -1;
  function gap(baseEnd: number, candidateEnd: number) {
    let before = base.slice(baseStart, baseEnd), after = candidate.slice(candidateStart, candidateEnd);
    if (before === after) return;
    // Exclude unchanged boundary whitespace so two adjacent paragraph
    // replacements don't spuriously conflict over their shared separator.
    let prefix = 0, suffix = 0;
    const limit = Math.min(before.length, after.length);
    while (prefix < limit && before[prefix] === after[prefix] && /\s/u.test(before[prefix])) prefix++;
    while (suffix < limit - prefix && before.at(-suffix - 1) === after.at(-suffix - 1)
      && /\s/u.test(before.at(-suffix - 1)!)) suffix++;
    before = before.slice(prefix, before.length - suffix);
    after = after.slice(prefix, after.length - suffix);
    edits.push({ start: baseStart + prefix, end: baseEnd - suffix, before, after });
  }
  for (const [i, { before, after }] of matches.entries()) {
    if (maxPrior < after.index && after.index < suffixMin[i + 1]) {
      gap(before.start, after.start);
      baseStart = before.end;
      candidateStart = after.end;
    }
    maxPrior = Math.max(maxPrior, after.index);
  }
  gap(base.length, candidate.length);
  return edits;
}

function overlaps(a: WorkspaceParagraphSplice, b: WorkspaceParagraphSplice) {
  if (a.start === a.end || b.start === b.end) return a.start <= b.end && b.start <= a.end;
  return a.start < b.end && b.start < a.end;
}

export function rebaseWorkspaceParagraphEdits(base: string, candidate: string, current: string) {
  const edits = deriveWorkspaceParagraphEdits(base, candidate);
  const whenHumanEdited = deriveWorkspaceParagraphEdits(base, current);
  let humanIndex = 0, offset = 0;
  return edits.map(edit => {
    while (humanIndex < whenHumanEdited.length && whenHumanEdited[humanIndex].end <= edit.start
      && !overlaps(edit, whenHumanEdited[humanIndex])) {
      const human = whenHumanEdited[humanIndex++];
      offset += human.after.length - human.before.length;
    }
    if (humanIndex < whenHumanEdited.length && overlaps(edit, whenHumanEdited[humanIndex])) return { edit, rebased: null };
    const start = edit.start + offset, end = edit.end + offset;
    return { edit, rebased: current.slice(start, end) === edit.before ? { ...edit, start, end } : null };
  });
}

export function applyWorkspaceParagraphEdits(current: string, edits: readonly WorkspaceParagraphSplice[]): string | null {
  let end = 0;
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  const pieces: string[] = [];
  for (const [i, edit] of sorted.entries()) {
    if (!Number.isInteger(edit.start) || !Number.isInteger(edit.end) || edit.start < end || edit.end < edit.start
      || edit.end > current.length || (i > 0 && overlaps(sorted[i - 1], edit))
      || current.slice(edit.start, edit.end) !== edit.before) return null;
    pieces.push(current.slice(end, edit.start), edit.after);
    end = edit.end;
  }
  pieces.push(current.slice(end));
  const content = pieces.join("");
  return content.length <= 50000 ? content : null;
}

type PatchSection = { title: string; content: string; enabled?: boolean; required?: boolean; evidence?: string; citations?: Citation[] };

// A paragraph apply does not assign model-supplied chapter-level citations or
// dependency records to a new passage. Keep every current reference untouched.
export function workspaceSectionWithParagraphs<S extends PatchSection>(section: S, content: string): S | null {
  const note = section.evidence ?? "";
  const evidence = note.split("\n").includes(workspaceParagraphReviewNote)
    ? note : [note, workspaceParagraphReviewNote].filter(Boolean).join("\n");
  return evidence.length <= 20000 ? { ...section, content, evidence } : null;
}

type PatchBody = {
  sections: PatchSection[];
  requirements?: string;
  confirmedRequirements?: unknown;
  matchingRequirements?: unknown;
  productSpecs?: unknown;
  sectionBases?: unknown;
  projectDependencies?: unknown;
};

export function workspaceParagraphBasis(body: PatchBody) {
  const { sections, ...metadata } = body;
  return {
    ...metadata,
    requirements: metadata.requirements ?? "",
    confirmedRequirements: metadata.confirmedRequirements ?? [],
    matchingRequirements: metadata.matchingRequirements ?? [],
    productSpecs: metadata.productSpecs ?? {},
    sectionBases: metadata.sectionBases ?? {},
    projectDependencies: metadata.projectDependencies ?? [],
    sections: sections.map(({ content: _content, ...section }) => ({
      ...section, enabled: section.enabled ?? true, required: section.required ?? true,
      evidence: section.evidence ?? "", citations: section.citations ?? [],
    })),
  };
}
