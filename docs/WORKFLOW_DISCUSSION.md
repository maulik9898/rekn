# Workflow Discussion

> Status: research mode. This is a discussion note, not an implementation commitment.
> Last updated: 2026-04-26.

## Goal

Rekn needs a user-editable workflow model that can express agentic flows such as:

```txt
Planner -> Reviewer -> if denied -> Planner
                    \-> if approved -> Done
```

The model should start simple but allow new primitives later: conditionals, loops, parallel branches, waits, approvals, sandbox actions, and subflows.

The important constraint is that Rekn already has a durable runtime direction:

- Restate owns durable execution, timers, external waits, retries, and recovery.
- `AgentSession` owns agent turn execution, tools, subagents, session state, and streaming.
- The workflow layer should be a thin interpreter, not a second workflow engine.

## Candidate DSL

The best fit found so far is Serverless Workflow as a workflow document format or design reference.

Useful references:

- Serverless Workflow docs: https://serverlessworkflow.io/
- Task overview: https://www.mintlify.com/serverlessworkflow/specification/reference/tasks/overview
- TypeScript SDK: https://github.com/serverlessworkflow/sdk-typescript
- Restate external events: https://docs.restate.dev/develop/ts/external-events

The Serverless Workflow TypeScript SDK can help with document-level concerns:

- parse JSON/YAML workflow definitions
- validate workflow documents
- build definitions through TypeScript classes/builders
- serialize JSON/YAML
- generate directed graphs / flat graphs
- generate Mermaid flowcharts

It should not replace Restate as the execution runtime.

Preferred split:

```txt
Serverless Workflow JSON/YAML
        |
        v
SDK parse/validate/graph helpers
        |
        v
Rekn compiler + Zod custom validation
        |
        v
Rekn execution IR
        |
        v
Restate Workflow interpreter
```

## Runtime Shape

No extra workflow service should be introduced for v1.

Runtime should be:

```txt
Postgres workflow definition
        |
        v
Restate WorkflowRun.run(...)
        |
        v
load + validate definition
        |
        v
execute compiled Rekn IR
        |
        v
AgentSession / Sandbox / approvals / waits
```

Pseudo-code:

```ts
export const workflowRun = restate.workflow({
  name: "WorkflowRun",
  handlers: {
    run: async (ctx, input) => {
      const definition = await ctx.run("load-definition", () =>
        loadWorkflowDefinition(input.workflowId)
      );

      const compiled = compileWorkflow(definition);

      return executeWorkflow(ctx, compiled, input);
    },
  },
});
```

The executor is a dispatch loop:

```ts
async function executeWorkflow(ctx, definition, input) {
  let nodeId = definition.entrypoint;
  const state = {
    context: { input },
    visits: {},
    sessions: {},
    loopCounts: {},
  };

  while (nodeId) {
    const node = definition.nodes[nodeId];
    const result = await executors[node.type](ctx, node, state);

    if (result.output !== undefined) {
      state.context[node.id] = result.output;
      await ctx.set("context", state.context);
    }

    nodeId = result.next;
  }

  return state.context;
}
```

## Custom Rekn Primitives

Use Serverless Workflow's existing `call` task as the extension point for Rekn-specific work.

Do not invent new top-level DSL task types unless needed. Prefer namespaced calls:

```yaml
call: rekn.agent
call: rekn.tool
call: rekn.sandbox.exec
call: rekn.approval
```

Example agent task:

```yaml
do:
  - planner:
      call: rekn.agent
      with:
        agentId: planner
        prompt: Create or revise the plan.
        session:
          mode: reusePerNode
        input:
          goal: ${ .input.goal }
          previousPlan: ${ .planner.plan }
          reviewerFeedback: ${ .reviewer.feedback }
      output:
        schema:
          type: object
          properties:
            plan:
              type: string
          required:
            - plan
      then: reviewer
```

The Serverless Workflow SDK validates that this is a legal workflow task shape. Rekn must additionally validate that `rekn.agent` has the config Rekn expects.

## Zod Safety

Zod should be the source of truth for Rekn-specific primitive configs.

Example:

```ts
const AgentSessionPolicySchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("freshPerVisit") }),
  z.object({ mode: z.literal("reusePerNode") }),
  z.object({
    mode: z.literal("reuseFixed"),
    sessionId: z.string().min(1),
  }),
]);

const ReknAgentCallSchema = z.object({
  call: z.literal("rekn.agent"),
  with: z.object({
    agentId: z.string().min(1),
    prompt: z.string().min(1),
    session: AgentSessionPolicySchema.default({ mode: "freshPerVisit" }),
    input: z.record(z.string(), z.unknown()).optional(),
  }),
  output: z
    .object({
      schema: z.record(z.string(), z.unknown()),
    })
    .optional(),
  then: z.string().optional(),
});
```

Validation layers:

```txt
TypeScript SDK types
  catches mistakes while coding

Serverless Workflow SDK validation
  catches invalid workflow documents

Zod custom schemas
  catches invalid Rekn node configs

JSON Schema / AJV
  validates dynamic UI form data

Restate executor
  executes only compiled, validated IR
```

## Dynamic Forms

Node config forms can be generated from Zod.

Flow:

```txt
Zod node config schema
        |
        v
z.toJSONSchema(schema, { io: "input" })
        |
        v
react-jsonschema-form
        |
        v
submitted node config
        |
        v
Zod parse before save/compile/execute
```

Example:

```tsx
const nodeDef = nodeRegistry[selectedNode.type];
const jsonSchema = z.toJSONSchema(nodeDef.configSchema, { io: "input" });

return (
  <Form
    schema={jsonSchema}
    uiSchema={nodeDef.uiSchema}
    validator={validator}
    formData={selectedNode.data.config}
    onChange={(event) => updateNodeConfig(selectedNode.id, event.formData)}
  />
);
```

Use custom widgets for Rekn-specific fields:

- `agentId` -> agent picker
- `session.mode` -> segmented control
- `prompt` -> textarea
- expression fields -> expression editor with context path autocomplete

Keep node schemas JSON-compatible: objects, strings, numbers, booleans, enums, arrays, and discriminated unions. Avoid Zod transforms/custom runtime validators for form-rendered config.

## Graph Model

We need two graph representations.

UI graph:

```ts
type WorkflowCanvas = {
  nodes: ReactFlowNode[];
  edges: ReactFlowEdge[];
};
```

This stores positions, handles, selected state, visual metadata, and editor state.

Execution graph:

```ts
type WorkflowDefinition = {
  version: 1;
  entrypoint: string;
  nodes: Record<string, WorkflowNode>;
};
```

This is normalized, deterministic, and independent of visual layout.

Compile path:

```txt
React Flow canvas
        |
        v
validate graph shape
        |
        v
compile to workflow document or Rekn IR
        |
        v
execute with Restate
```

The compiler should check:

- exactly one entrypoint
- no dangling edges
- all referenced node IDs exist
- condition nodes have required branches
- loops have a max-iteration guard
- parallel branches have clear join semantics
- no unreachable nodes unless explicitly allowed
- no unguarded cycles

Serverless Workflow SDK graph helpers may help with preview and validation, but Rekn should compile to its own execution IR for deterministic runtime semantics.

## Data Passing

Data should pass through workflow context, not through edge payloads.

Initial context:

```json
{
  "input": {
    "goal": "Create a launch plan"
  }
}
```

After planner:

```json
{
  "input": {
    "goal": "Create a launch plan"
  },
  "planner": {
    "plan": "Step 1..."
  }
}
```

Reviewer task reads from context:

```yaml
input:
  plan: ${ .planner.plan }
```

After reviewer:

```json
{
  "planner": {
    "plan": "Step 1..."
  },
  "reviewer": {
    "decision": "denied",
    "feedback": "Add rollback steps"
  }
}
```

Planner loop reads feedback:

```yaml
input:
  reviewerFeedback: ${ .reviewer.feedback }
```

Execution pattern:

```ts
async function executeNode(ctx, node, state) {
  const input = renderInput(node.input, state.context);
  const rawOutput = await runNode(ctx, node, input);
  const output = validateOutput(node.outputSchema, rawOutput);

  state.context[node.id] = output;
  await ctx.set("context", state.context);

  return node.next;
}
```

## Planner / Reviewer Loop

Example workflow:

```yaml
document:
  dsl: "1.0.3"
  namespace: rekn
  name: planner-reviewer
  version: "1.0.0"

do:
  - planner:
      call: rekn.agent
      with:
        agentId: planner
        prompt: Create or revise the plan.
        session:
          mode: reusePerNode
        input:
          goal: ${ .input.goal }
          previousPlan: ${ .planner.plan }
          reviewerFeedback: ${ .reviewer.feedback }
      output:
        schema:
          type: object
          properties:
            plan:
              type: string
          required:
            - plan
      then: reviewer

  - reviewer:
      call: rekn.agent
      with:
        agentId: reviewer
        prompt: Review the plan. Return approved or denied with feedback.
        session:
          mode: freshPerVisit
        input:
          plan: ${ .planner.plan }
      output:
        schema:
          type: object
          properties:
            decision:
              type: string
              enum:
                - approved
                - denied
            feedback:
              type: string
          required:
            - decision
      then: gate

  - gate:
      switch:
        - approved:
            when: ${ .reviewer.decision == "approved" }
            then: done
        - denied:
            then: loopGuard

  - loopGuard:
      call: rekn.loopGuard
      with:
        key: planner-reviewer
        maxIterations: 3
      then: planner

  - done:
      set:
        status: approved
```

`loopGuard` can be a Rekn custom primitive, or the compiler can lower loop metadata into an internal node. Either way, the runtime must persist loop counts in workflow state.

## Agent Session Policy

A workflow run and an agent session are different concepts.

```txt
workflow run = owns graph execution and context
agent session = owns one agent conversation/thread
```

Each agent node should choose a session policy:

```ts
type AgentSessionPolicy =
  | { mode: "freshPerVisit" }
  | { mode: "reusePerNode" }
  | { mode: "reuseFixed"; sessionId: string };
```

Session ID derivation:

```ts
function sessionIdForAgentNode({ runId, nodeId, visit, policy }) {
  if (policy.mode === "freshPerVisit") {
    return safeId(`wf_${runId}_${nodeId}_${visit}`);
  }

  if (policy.mode === "reusePerNode") {
    return safeId(`wf_${runId}_${nodeId}`);
  }

  return policy.sessionId;
}
```

Recommended default for planner/reviewer:

- Planner: `reusePerNode`, so it keeps conversation memory across revisions.
- Reviewer: `freshPerVisit`, so each review can be independent.

Workflow context still passes explicit data, so the flow remains inspectable even if sessions are reused.

## Primitive Registry

Rekn primitives should be registered in one place.

```ts
interface WorkflowPrimitive<TConfig> {
  type: string;
  label: string;
  configSchema: z.ZodType<TConfig>;
  uiSchema?: unknown;
  compile: (task: unknown) => CompiledNode<TConfig>;
  execute: (
    ctx: WorkflowRunCtx,
    node: CompiledNode<TConfig>,
    state: WorkflowRunState
  ) => Promise<{ output?: unknown; next: string | null }>;
}
```

Example registry:

```ts
const primitives = {
  "rekn.agent": agentPrimitive,
  "rekn.loopGuard": loopGuardPrimitive,
  "rekn.sandbox.exec": sandboxExecPrimitive,
  "rekn.approval": approvalPrimitive,
  "rekn.wait": waitPrimitive,
};
```

Adding a new primitive means:

1. Add Zod config schema.
2. Add optional form UI schema/widgets.
3. Add compiler from workflow task to Rekn IR.
4. Add executor.
5. Add graph rendering metadata.
6. Add tests for validation and execution.

## Restate Mapping

Agent node:

```ts
const result = await agentSession.client(ctx, sessionId).message({
  kind: "user",
  sessionId,
  actorId: node.config.agentId,
  sandboxId: state.sandboxId,
  content: renderedPrompt,
});
```

Wait node:

```ts
await ctx.sleep(node.config.duration);
```

Parallel node:

```ts
const results = await RestatePromise.all(
  node.branches.map((branch) => executeSubgraph(ctx, branch.start, state))
);
```

Approval node:

- In Restate Workflow: use workflow durable promise / external event style.
- In `AgentSession` tool: use awakeable/external event style.

Keep these as separate product primitives even if they share lower-level machinery.

## Open Questions

- Should the persisted authoring format be direct Serverless Workflow YAML/JSON, or a smaller Rekn-native JSON shape with Serverless Workflow import/export later?
- Should loop guards be explicit `rekn.loopGuard` call tasks or compiler metadata on back edges?
- Should conditions use Serverless Workflow expressions directly, JSON Logic, or a constrained UI-authored condition model?
- How much of Serverless Workflow's `input` / `output` / `export` semantics should Rekn implement in v1?
- Should `parallel` be represented as Serverless Workflow `fork`, or as a Rekn primitive with narrower join semantics?
- How should run history store multiple visits to the same node: latest output under `context[nodeId]` plus visit history under `$visits`, or all outputs as arrays?

## Recommended V1

Start with a Rekn-native execution IR, and optionally accept Serverless Workflow-shaped documents at the boundary.

Minimum useful primitives:

- `rekn.agent`
- `switch` / condition
- `rekn.loopGuard`
- `wait`
- `end` / terminal result

Soon after:

- `fork` / parallel
- `rekn.approval`
- `rekn.sandbox.exec`

Use:

- Restate for durable execution.
- Serverless Workflow SDK for parsing/validation/graph helpers where it fits.
- Zod for Rekn primitive configs.
- JSON Schema + dynamic form renderer for node config UI.
- React Flow for visual editing.
