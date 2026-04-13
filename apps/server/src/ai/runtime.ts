export interface AgentRuntime {
  runEffect: <T>(name: string, fn: () => Promise<T> | T) => Promise<T>;
}
