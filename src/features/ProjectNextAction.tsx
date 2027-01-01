import type { ReactNode } from "react";
import type { ProjectView } from "../ProjectPanel";

export const pcbaStages = [
  { id: "diagnosis", label: "应用诊断与选型", effect: "形成待核对的路线取舍、反证和关键追问。" },
  { id: "validation", label: "针对性验证", effect: "准备与现用方案对照的验证计划及验收口径。" },
  { id: "reassessment", label: "路线与成本重评", effect: "对照原始试验与同等合格产出成本，核对是否推进。" },
  { id: "proposal", label: "对客审阅稿", effect: "准备可预览的客户审阅稿，不会自动送审或对外发送。" },
] as const;

export type PcbaStage = typeof pcbaStages[number]["id"];
export type ProjectNextActionKind = "review" | "waiting" | "delivery" | "returned" | "inspect" |
  "submission" | "requirements" | "application" | "experiments" | "composer" | "pcba-result" | PcbaStage;

type NextActionInput = {
  status: string;
  hasPendingReview: boolean;
  myReview: boolean;
  editable?: boolean;
  returned: boolean;
  readyToSubmit: boolean;
  requirementsSaved: boolean;
  hasRoutes: boolean;
  hasTrialBlocker: boolean;
  modelReady: boolean;
  pcba?: { stage: PcbaStage; evidence: string; hasCustomerEvidence: boolean; hasPreview: boolean; canPrepare: boolean; candidate?: boolean };
};

export function projectNextAction(input: NextActionInput): {
  stage: string;
  action: ProjectNextActionKind;
  rationale: string;
  effect: string;
} {
  if (input.myReview)
    return { stage: "轮到我审核", action: "review", rationale: "此轮已分配给你的节点可以办理。", effect: "打开本轮固定快照和本人审核节点，不影响正在编制的内容。" };
  if (input.hasPendingReview || input.status === "IN_REVIEW")
    return { stage: "审核中", action: "waiting", rationale: "等待当前审核节点处理。", effect: "查看审核进度，不会改动已锁定的送审版本。" };
  if (input.status === "APPROVED")
    return { stage: "已批准 · 交付", action: "delivery", rationale: "此版本已完成正式审核。", effect: "查阅已批准成果及当前账号可访问的交付记录。" };
  if (input.editable === false)
    return { stage: "当前版本仅供查阅", action: "inspect", rationale: "此账号或方案状态不能编制该版本。", effect: "仍可核对可访问的需求、正文与依据。" };
  if (input.returned && input.editable)
    return { stage: "修改并复核", action: "returned", rationale: "上一轮已退回或驳回，先回应审核意见。", effect: "定位相关章节或送审区，不会提交新的审核。" };
  if (input.readyToSubmit && input.editable)
    return { stage: "送审准备", action: "submission", rationale: "当前已保存版本未发现送审阻断项。", effect: "继续核对分工与文稿；只有在送审区确认后才会提交。" };
  if (input.pcba) {
    const { stage, evidence, hasCustomerEvidence, hasPreview, canPrepare, candidate } = input.pcba;
    const label = pcbaStages.find(s => s.id === stage)!.label;
    if (hasPreview)
      return { stage: `PCBA · ${label}`, action: "proposal", rationale: evidence, effect: pcbaStages[3].effect };
    if (candidate)
      return { stage: `PCBA · ${label}`, action: "pcba-result", rationale: evidence, effect: "打开本轮候选和引用，供人工核对；不会自动保存或启动新任务。" };
    if (canPrepare && input.modelReady && input.editable && hasCustomerEvidence)
      return { stage: `PCBA · ${label}`, action: stage, rationale: evidence, effect: "先准备任务，可复核资料并确认本次发送范围。" };
    return {
      stage: `PCBA · ${label}`,
      action: stage === "diagnosis" ? "application" : stage === "proposal" ? "inspect" : "experiments",
      rationale: `${evidence} ${!input.modelReady ? "可先人工推进。" : !hasCustomerEvidence ? "尚无已发布且许可模型使用的客户资料。" : ""}`.trim(),
      effect: "查阅已保存内容，按现有权限人工核对；不会调用模型。",
    };
  }
  if (!input.requirementsSaved)
    return { stage: "确认客户需求", action: input.modelReady && input.editable ? "composer" : "requirements",
      rationale: "还没有已保存的客户需求，产品和方案判断需要明确的目标与工况。", effect: "整理客户目标、现场条件和待确认信息，不会自动采用或送审。" };
  if (input.hasTrialBlocker)
    return { stage: "样品与试验", action: "experiments", rationale: "路线仍有验证项待核对。", effect: "查看现有计划、记录和结论，区分已验证与待验证条件。" };
  return input.hasRoutes
    ? { stage: "完善方案与送审准备", action: "inspect", rationale: "已有路线记录，接下来核对已保存的正文及其技术依据。", effect: "检查文稿与当前修订，送审阻断仍单独列出。" }
    : { stage: "核对应用与路线", action: "application", rationale: "需求已保存，尚未看到可用的路线记录。", effect: "核对候选方案以及支持、反对和待验证的条件。" };
}

export type PrecheckBlocker = { view: ProjectView; recordId: string; message: string };
export type SubmissionCheck = { issues: string[]; blockers?: PrecheckBlocker[]; targets?: Record<string, { anchor: string }> };

export function submissionPrecheckItems(check: SubmissionCheck) {
  const unused = [...check.blockers ?? []];
  const items = check.issues.map(message => {
    const index = unused.findIndex(blocker => blocker.message === message);
    const blocker = index < 0 ? undefined : unused.splice(index, 1)[0];
    return { message, blocker, anchor: blocker ? undefined : check.targets?.[message]?.anchor };
  });
  return [...items, ...unused.map(blocker => ({ message: blocker.message, blocker, anchor: undefined }))];
}

export function ProjectNextAction({ next, action, evidence, firstBlocker, stages, onOpenPrecheck }: {
  next: ReturnType<typeof projectNextAction>; action: ReactNode; evidence: ReactNode;
  firstBlocker: boolean; stages?: ReactNode; onOpenPrecheck: () => void;
}) {
  return <section className="proposal-overview p0-next-action" aria-label="方案首页">
    <div className="p0-next-heading">
      <div><small>当前阶段 · 下一步</small><h2>{next.stage}</h2></div>
      {action}
    </div>
    <dl className="p0-next-context">
      <div><dt>为什么</dt><dd>{next.rationale}</dd></div>
      <div><dt>依据</dt><dd>{evidence}</dd></div>
      <div><dt>做完会怎样</dt><dd>{next.effect}</dd></div>
    </dl>
    {stages}
    {firstBlocker && <a className="p0-precheck-link" href="#submission-precheck" onClick={e => {
      e.preventDefault();
      onOpenPrecheck();
      const precheck = document.getElementById("submission-precheck");
      precheck?.scrollIntoView({ block: "start" });
      precheck?.focus({ preventScroll: true });
    }}>查看首个阻断项与送审预检 ↓</a>}
  </section>;
}
