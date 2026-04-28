import { z } from "zod";

/**
 * Per-sandbox configuration. Set once when a sandbox is created; immutable
 * afterwards. Discriminated on `provider` so each variant carries only the
 * fields that provider actually needs.
 *
 * - `local`: `workspaceRoot` defines the host directory the sandbox works in.
 *   Required because there is no safe default: two sessions with the same
 *   default path would stomp each other's files.
 * - `e2b`: `template` optional (server default = "base"). Workspace path
 *   inside the E2B VM is fixed server-side and not exposed.
 */
export const SandboxConfigSchema = z.discriminatedUnion("provider", [
  z.object({
    provider: z.literal("local"),
    workspaceRoot: z.string().min(1),
  }),
  z.object({
    provider: z.literal("e2b"),
    template: z.string().min(1).optional(),
  }),
]);

export type SandboxConfig = z.infer<typeof SandboxConfigSchema>;
