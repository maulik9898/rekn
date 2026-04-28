import type {
  ObjectContext,
  ObjectSharedContext,
  TypedState,
} from "@restatedev/restate-sdk";
import type { Ingress } from "@restatedev/restate-sdk-clients";
import type { AgentSession } from "./services/agent-session";
import type { SandboxService } from "./services/sandbox";

export const AGENT_SESSION = { name: "AgentSession" } as const;
export const SANDBOX = { name: "Sandbox" } as const;

// Caller's own VO state is irrelevant here — `objectClient<D>` / `objectSendClient<D>`
// produce a client for a DIFFERENT service. Parameterizing each helper over the
// caller's state `S` lets the caller's concrete `ObjectContext<AgentSessionState>` /
// `ObjectContext<SandboxState>` flow through without losing type information.
type AnyCtx<S extends TypedState> = ObjectContext<S> | ObjectSharedContext<S>;

export const agentSession = {
  client: <S extends TypedState>(ctx: AnyCtx<S>, key: string) =>
    ctx.objectClient<AgentSession>(AGENT_SESSION, key),
  sendClient: <S extends TypedState>(ctx: ObjectContext<S>, key: string) =>
    ctx.objectSendClient<AgentSession>(AGENT_SESSION, key),
  ingress: (restate: Ingress, key: string) =>
    restate.objectClient<AgentSession>(AGENT_SESSION, key),
  ingressSend: (restate: Ingress, key: string) =>
    restate.objectSendClient<AgentSession>(AGENT_SESSION, key),
};

export const sandbox = {
  client: <S extends TypedState>(ctx: AnyCtx<S>, key: string) =>
    ctx.objectClient<SandboxService>(SANDBOX, key),
  sendClient: <S extends TypedState>(ctx: ObjectContext<S>, key: string) =>
    ctx.objectSendClient<SandboxService>(SANDBOX, key),
  ingress: (restate: Ingress, key: string) =>
    restate.objectClient<SandboxService>(SANDBOX, key),
  ingressSend: (restate: Ingress, key: string) =>
    restate.objectSendClient<SandboxService>(SANDBOX, key),
};
