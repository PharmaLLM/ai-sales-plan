import { z } from "zod";

export const handoffTaskSchema = z.object({
  expectedEdition: z.number().int().positive(),
  label: z.string().trim().min(1).max(200),
  description: z.string().trim().min(4).max(4000),
  assigneeId: z.uuid(),
  dueOn: z.iso.date(),
});

export const workspaceHandoffSchema = handoffTaskSchema.extend({
  kind: z.enum(["workspace-question", "workspace-validation"]),
  index: z.number().int().min(0).max(23),
}).strict();
export const chapterHandoffSchema = handoffTaskSchema.extend({index:z.number().int().min(0).max(19)}).strict();

export type TaskHandoff = z.infer<typeof handoffTaskSchema>;
export type HandoffOrigin =
  | { kind:"previous-task"; id:string }
  | { kind: "project-question"; id: string }
  | { kind: "workspace-question" | "workspace-validation" | "chapter-gap"; id: string; index: number };
