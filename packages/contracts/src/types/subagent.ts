import { z } from "zod";
import { AgentSessionIdSchema } from "../schemas/agent-session";

export const SUBAGENT_RESULT_PART_TYPE = "subagent-result" as const;

export const SubagentResultMetaSchema = z.object({
  agentId: AgentSessionIdSchema,
  task: z.string().max(2000),
});

export type SubagentResultMeta = z.infer<typeof SubagentResultMetaSchema>;

export const SubagentResultPartSchema = SubagentResultMetaSchema.extend({
  type: z.literal(SUBAGENT_RESULT_PART_TYPE),
  result: z.string(),
});

export type SubagentResultPart = z.infer<typeof SubagentResultPartSchema>;
