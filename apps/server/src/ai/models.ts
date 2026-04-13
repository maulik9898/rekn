import { anthropic } from "@ai-sdk/anthropic";
import type * as restate from "@restatedev/restate-sdk";
import { durableCalls } from "@restatedev/vercel-ai-middleware";
import { type LanguageModel, wrapLanguageModel } from "ai";

export function createRestateLanguageModel(
  ctx: restate.Context
): LanguageModel {
  return wrapLanguageModel({
    model: anthropic("claude-sonnet-4-5"),
    middleware: durableCalls(ctx),
  });
}
