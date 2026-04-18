import {
  type BackoffOptions,
  type SSEResilienceOptions,
  stream,
} from "@durable-streams/client";

/**
 * Local wrapper around `@durable-streams/tanstack-ai-transport`'s
 * `durableStreamConnection`. Mirrors that export except it forwards
 * `sseResilience` and `backoffOptions` into `stream()` so silent proxy/TCP
 * hangups trigger automatic reconnection and long-poll fallback.
 *
 * Upstream v0.0.2 hardcodes `live: 'sse'` without resilience, so a dropped
 * SSE connection hangs the subscription indefinitely while the server keeps
 * writing to the durable stream.
 */

// biome-ignore lint/suspicious/noExplicitAny: mirrors upstream TanStackChunk contract
type TanStackChunk = any;

export interface OffsetStore {
  get(): string | undefined;
  set(offset: string): void;
}

export interface DurableStreamConnectionOptions {
  backoffOptions?: BackoffOptions;
  emitSnapshotOnSubscribe?: boolean;
  fetchClient?: typeof fetch;
  headers?: HeadersInit;
  initialOffset?: string;
  /**
   * Persistent offset memo. When provided, `subscribe()` seeds `state.offset`
   * from `get()` on the very first batch and pushes every batch's offset via
   * `set()`. This lets a caller cache where it left off so remounting (e.g.
   * navigating away and back) resumes from the tail instead of replaying the
   * entire historical event log.
   */
  offsetStore?: OffsetStore;
  readUrl?: string;
  sendUrl: string;
  /**
   * When true, silently drain historical chunks on the very first subscribe
   * (no cached or explicit `initialOffset`) until the stream reports
   * `upToDate`. Intended for callers that already have authoritative history
   * via another channel (e.g. a K/V snapshot) and only want live tail events.
   * Reconnects resume from the stored offset and never skip anything.
   */
  skipReplay?: boolean;
  sseResilience?: SSEResilienceOptions;
}

export interface DurableStreamConnection {
  /**
   * Attach an external abort signal. Composes with the signal passed to
   * `subscribe()` — either signal aborting tears down the in-flight stream.
   */
  attachSignal: (signal: AbortSignal) => void;
  send: (
    messages: unknown[],
    data?: unknown,
    abortSignal?: AbortSignal
  ) => Promise<void>;
  subscribe: (abortSignal?: AbortSignal) => AsyncIterable<TanStackChunk>;
}

const ABSOLUTE_URL_RE = /^[a-zA-Z][a-zA-Z\d+\-.]*:/;

function mergeHeaders(headers?: HeadersInit): Record<string, string> {
  if (!headers) {
    return {};
  }
  if (headers instanceof Headers) {
    return Object.fromEntries(headers.entries());
  }
  if (Array.isArray(headers)) {
    return Object.fromEntries(headers);
  }
  return { ...(headers as Record<string, string>) };
}

function resolveUrl(streamUrl: string, baseUrl: string): string {
  if (ABSOLUTE_URL_RE.test(streamUrl)) {
    return streamUrl;
  }
  const candidates: string[] = [];
  if (typeof window !== "undefined") {
    candidates.push(window.location.href);
  }
  candidates.push(baseUrl);
  for (const base of candidates) {
    if (!base) {
      continue;
    }
    try {
      return new URL(streamUrl, base).toString();
    } catch {
      // try next candidate
    }
  }
  return streamUrl;
}

async function parseJsonSafely(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    return;
  }
  try {
    return await response.json();
  } catch {
    return;
  }
}

interface JsonBatch {
  items: TanStackChunk[];
  offset: string;
  upToDate: boolean;
}

type StreamResponse = Awaited<ReturnType<typeof stream>>;

async function* readJsonBatchesFromStream(
  streamResponse: StreamResponse,
  abortSignal?: AbortSignal
): AsyncGenerator<JsonBatch> {
  const queue: JsonBatch[] = [];
  const waiters: Array<() => void> = [];
  let done = false;
  let error: unknown;

  const resolveDone = () => {
    done = true;
    while (waiters.length > 0) {
      waiters.shift()?.();
    }
  };

  const unsubscribe = streamResponse.subscribeJson((batch) => {
    queue.push({
      items: batch.items as TanStackChunk[],
      offset: batch.offset,
      upToDate: batch.upToDate,
    });
    waiters.shift()?.();
  });

  streamResponse.closed.then(resolveDone).catch((err: unknown) => {
    error = err;
    resolveDone();
  });

  try {
    while (!abortSignal?.aborted) {
      const batch = queue.shift();
      if (batch) {
        yield batch;
        continue;
      }
      if (done) {
        break;
      }
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
      });
    }
  } finally {
    unsubscribe();
  }

  if (error !== undefined && !abortSignal?.aborted) {
    throw error;
  }
}

interface MessagePart {
  content?: string;
  text?: string;
  type?: string;
}

interface SnapshotMessage {
  id?: string;
  parts?: MessagePart[];
  role?: string;
}

function textContentFromMessage(message: SnapshotMessage): string {
  if (!Array.isArray(message.parts)) {
    return "";
  }
  return message.parts
    .filter((part) => part?.type === "text")
    .map((part) => {
      if (typeof part?.content === "string") {
        return part.content;
      }
      if (typeof part?.text === "string") {
        return part.text;
      }
      return "";
    })
    .join("");
}

function findLastTextPartIndex(parts: MessagePart[]): number {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    if (parts[index]?.type === "text") {
      return index;
    }
  }
  return -1;
}

function upsertMessage(
  messages: SnapshotMessage[],
  messageId: string,
  role: string
): { messages: SnapshotMessage[]; index: number } {
  const existingIndex = messages.findIndex((m) => m?.id === messageId);
  if (existingIndex >= 0) {
    return { messages, index: existingIndex };
  }
  const next = [
    ...messages,
    {
      id: messageId,
      role: role === "tool" ? "assistant" : role,
      parts: [] as MessagePart[],
    },
  ];
  return { messages: next, index: next.length - 1 };
}

function handleSnapshot(chunk: TanStackChunk): SnapshotMessage[] {
  const snapshot = chunk.messages as SnapshotMessage[] | undefined;
  if (!Array.isArray(snapshot)) {
    return [];
  }
  return snapshot.map((message) => ({
    ...message,
    parts: Array.isArray(message?.parts) ? [...message.parts] : [],
  }));
}

function handleTextStart(
  messages: SnapshotMessage[],
  chunk: TanStackChunk
): SnapshotMessage[] {
  const messageId = chunk.messageId;
  const role = chunk.role;
  if (typeof messageId !== "string" || typeof role !== "string") {
    return messages;
  }
  return upsertMessage(messages, messageId, role).messages;
}

function handleTextContent(
  messages: SnapshotMessage[],
  chunk: TanStackChunk
): SnapshotMessage[] {
  const messageId = chunk.messageId;
  if (typeof messageId !== "string") {
    return messages;
  }
  const { messages: withMessage, index } = upsertMessage(
    messages,
    messageId,
    "assistant"
  );
  const message = withMessage[index];
  const parts: MessagePart[] = Array.isArray(message.parts)
    ? [...message.parts]
    : [];
  const previousText = textContentFromMessage(message);
  const delta =
    typeof chunk.delta === "string"
      ? chunk.delta
      : typeof chunk.content === "string"
        ? chunk.content
        : "";
  const nextText = previousText + delta;
  const textPartIndex = findLastTextPartIndex(parts);
  if (textPartIndex >= 0) {
    parts[textPartIndex] = { ...parts[textPartIndex], content: nextText };
  } else {
    parts.push({ type: "text", content: nextText });
  }
  const next = [...withMessage];
  next[index] = { ...message, parts };
  return next;
}

function applyChunksToMessages(
  currentMessages: SnapshotMessage[],
  chunks: TanStackChunk[]
): SnapshotMessage[] {
  let messages = currentMessages;
  for (const chunk of chunks) {
    if (!chunk || typeof chunk.type !== "string") {
      continue;
    }
    if (chunk.type === "MESSAGES_SNAPSHOT") {
      messages = handleSnapshot(chunk);
      continue;
    }
    if (chunk.type === "TEXT_MESSAGE_START") {
      messages = handleTextStart(messages, chunk);
      continue;
    }
    if (chunk.type === "TEXT_MESSAGE_CONTENT") {
      messages = handleTextContent(messages, chunk);
    }
  }
  return messages;
}

function composeSignals(
  signals: (AbortSignal | undefined)[]
): AbortSignal | undefined {
  const valid = signals.filter((s): s is AbortSignal => s !== undefined);
  if (valid.length === 0) {
    return;
  }
  if (valid.length === 1) {
    return valid[0];
  }
  return AbortSignal.any(valid);
}

interface SubscribeState {
  offset: string | undefined;
  streamUrl: string;
}

type SubscribePhase = "drain" | "snapshot" | "live";

function initialPhase(
  options: DurableStreamConnectionOptions,
  isInitialSubscribe: boolean
): SubscribePhase {
  if (!isInitialSubscribe) {
    return "live";
  }
  if (options.skipReplay === true) {
    return "drain";
  }
  if (options.emitSnapshotOnSubscribe !== false) {
    return "snapshot";
  }
  return "live";
}

interface BatchResult {
  chunks: TanStackChunk[];
  phase: SubscribePhase;
  snapshotMessages: SnapshotMessage[];
}

function processBatch(
  phase: SubscribePhase,
  snapshotMessages: SnapshotMessage[],
  batch: JsonBatch
): BatchResult {
  if (phase === "drain") {
    return {
      chunks: [],
      phase: batch.upToDate ? "live" : "drain",
      snapshotMessages,
    };
  }
  if (phase === "snapshot") {
    const nextSnapshot = applyChunksToMessages(snapshotMessages, batch.items);
    if (!batch.upToDate) {
      return { chunks: [], phase: "snapshot", snapshotMessages: nextSnapshot };
    }
    return {
      chunks: [{ type: "MESSAGES_SNAPSHOT", messages: nextSnapshot }],
      phase: "live",
      snapshotMessages: nextSnapshot,
    };
  }
  return { chunks: batch.items, phase: "live", snapshotMessages };
}

async function* subscribeStream({
  abortSignal,
  options,
  state,
}: {
  abortSignal: AbortSignal | undefined;
  options: DurableStreamConnectionOptions;
  state: SubscribeState;
}): AsyncGenerator<TanStackChunk> {
  const streamResponse = await stream({
    url: state.streamUrl,
    live: "sse",
    json: true,
    offset: state.offset,
    headers: mergeHeaders(options.headers),
    signal: abortSignal,
    sseResilience: options.sseResilience,
    backoffOptions: options.backoffOptions,
  });

  let phase = initialPhase(options, state.offset === undefined);
  let snapshotMessages: SnapshotMessage[] = [];

  for await (const batch of readJsonBatchesFromStream(
    streamResponse,
    abortSignal
  )) {
    state.offset = batch.offset;
    options.offsetStore?.set(batch.offset);
    if (abortSignal?.aborted) {
      return;
    }
    const result = processBatch(phase, snapshotMessages, batch);
    phase = result.phase;
    snapshotMessages = result.snapshotMessages;
    for (const chunk of result.chunks) {
      if (abortSignal?.aborted) {
        return;
      }
      yield chunk;
    }
  }
}

export function durableStreamConnection(
  options: DurableStreamConnectionOptions
): DurableStreamConnection {
  const sendUrl = options.sendUrl;
  const state = {
    streamUrl: options.readUrl
      ? resolveUrl(options.readUrl, sendUrl)
      : resolveUrl(sendUrl, sendUrl),
    offset: options.initialOffset ?? options.offsetStore?.get(),
  };
  let externalSignal: AbortSignal | undefined;

  return {
    attachSignal(signal) {
      externalSignal = signal;
    },

    subscribe(abortSignal) {
      const combined = composeSignals([abortSignal, externalSignal]);
      return subscribeStream({
        abortSignal: combined,
        options,
        state,
      });
    },

    async send(messages, data, abortSignal) {
      const combined = composeSignals([abortSignal, externalSignal]);
      const fetchClient = options.fetchClient ?? fetch;
      const response = await fetchClient(sendUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...mergeHeaders(options.headers),
        },
        body: JSON.stringify({ messages, data }),
        signal: combined,
      });
      if (!response.ok) {
        const body = await parseJsonSafely(response);
        if (body && typeof body === "object" && "error" in body) {
          throw new Error(String((body as { error: unknown }).error));
        }
        throw new Error(
          `HTTP error! status: ${response.status} ${response.statusText}`
        );
      }
    },
  };
}
