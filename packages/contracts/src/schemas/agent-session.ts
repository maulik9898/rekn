import type { UIMessage } from "ai";
import { z } from "zod";

export const AgentSessionIdSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-zA-Z0-9_-]+$/);

export const WeatherToolInputSchema = z.object({
  city: z.string(),
});

export const WeatherToolOutputSchema = z.object({
  city: z.string(),
  condition: z.string(),
  temperatureCelsius: z.number(),
});

export type WeatherToolInput = z.infer<typeof WeatherToolInputSchema>;
export type WeatherToolOutput = z.infer<typeof WeatherToolOutputSchema>;

export type WeatherAgentUIMessage = UIMessage<
  unknown,
  Record<string, never>,
  {
    getWeather: {
      input: WeatherToolInput;
      output: WeatherToolOutput;
    };
  }
>;

export const SendAgentSessionMessageInputSchema = z.object({
  sessionId: AgentSessionIdSchema,
  messageId: z.string().min(1).optional(),
  actorId: z.string().min(1).max(120).optional(),
  content: z.string().trim().min(1).max(8000),
});

export const SendAgentSessionMessageResponseSchema = z.object({
  accepted: z.literal(true),
  sessionId: AgentSessionIdSchema,
});

export const AgentSessionChunkRoleSchema = z.enum([
  "user",
  "assistant",
  "system",
]);

export const AgentSessionChunkValueSchema = z.object({
  messageId: z.string().min(1),
  actorId: z.string().min(1),
  role: AgentSessionChunkRoleSchema,
  chunk: z.string(),
  seq: z.number().int().nonnegative(),
  createdAt: z.string(),
});

export const AgentSessionStreamEventSchema = z.object({
  type: z.literal("chunk"),
  key: z.string().min(1),
  value: AgentSessionChunkValueSchema,
  headers: z.object({
    operation: z.literal("insert"),
    txid: z.string().optional(),
  }),
});

export type SendAgentSessionMessageInput = z.infer<
  typeof SendAgentSessionMessageInputSchema
>;
export type SendAgentSessionMessageResponse = z.infer<
  typeof SendAgentSessionMessageResponseSchema
>;
export type AgentSessionChunkValue = z.infer<
  typeof AgentSessionChunkValueSchema
>;
export type AgentSessionStreamEvent = z.infer<
  typeof AgentSessionStreamEventSchema
>;

export type AgentSessionStoredChunk =
  | {
      type: "whole-message";
      message: WeatherAgentUIMessage;
    }
  | {
      type: "text-delta";
      textDelta: string;
    }
  | {
      type: "tool-call";
      toolCallId: string;
      toolName: string;
      args: Record<string, unknown>;
    }
  | {
      type: "tool-result";
      toolCallId: string;
      toolName: string;
      output: Record<string, unknown>;
    }
  | {
      type: "status";
      status: "streaming" | "complete";
    };
