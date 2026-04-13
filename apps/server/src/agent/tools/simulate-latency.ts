// TODO: Remove when using real tool implementations
//const MIN_MS = 3000;
//const MAX_MS = 10_000;

export function simulateLatency(): Promise<void> {
  // const ms = Math.floor(Math.random() * (MAX_MS - MIN_MS + 1)) + MIN_MS;
  return new Promise((resolve) => setTimeout(resolve, 0));
}
