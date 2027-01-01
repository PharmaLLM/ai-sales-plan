import { z } from "zod";

export const automationKinds = ["customer_reply", "test_result", "source_changed"] as const;
export type AutomationKind = typeof automationKinds[number];

export const automationLabels = {
  customer_reply: "客户答复",
  test_result: "新试验结果",
  source_changed: "依据变化",
} satisfies Record<AutomationKind, string>;

export const automationInstructions = {
  customer_reply: "核对新登记的客户答复。说明哪些关键问题已得到回应、哪些事实仍待核实，以及路线判断需要怎样调整。",
  test_result: "核对新登记的原始试验结果及对照条件。区分达标、失败、不可比和缺测，说明哪些路线和后续行动需要人工重评。",
  source_changed: "有已用依据发生变化。仅根据仍有效且已授权的资料，准备缺证清单、证据补齐建议和需人工复核的事项；不要用已撤回资料支持任何判断。",
} satisfies Record<AutomationKind, string>;

const common = {
  expectedEdition: z.number().int().positive(),
  expectedPolicyId: z.uuid().nullable(),
};

export const automationPolicyInput = z.discriminatedUnion("enabled", [
  z.object({ ...common, enabled: z.literal(false) }).strict(),
  z.object({
    ...common,
    enabled: z.literal(true),
    consent: z.literal(true),
    kinds: z.array(z.enum(automationKinds)).min(1).max(3).refine(v => new Set(v).size === v.length),
    sourceIds: z.array(z.uuid()).min(1).max(8).refine(v => new Set(v).size === v.length),
    expiresAt: z.iso.datetime(),
    requestLimit: z.number().int().min(1).max(100),
  }).strict(),
]);

export type AutomationAction = {
  id: number;
  kind: AutomationKind;
  createdAt: string;
  recordId?: string;
  affected: string[];
  chapters: { index: number; title: string }[];
  runId?: string;
  runStatus?: string;
  skippedReason?: string;
};

export type AutomationState = {
  edition: number;
  canConfigure: boolean;
  policy?: {
    id: string;
    enabled: boolean;
    kinds: AutomationKind[];
    sourceIds: string[];
    model: string;
    expiresAt: string;
    requestLimit: number;
    requests: number;
    state: "active" | "paused" | "expired" | "budget" | "model-changed";
  };
  model: string;
  modelReady: boolean;
  actions: AutomationAction[];
};
