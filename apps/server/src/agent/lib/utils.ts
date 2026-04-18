export function extractText(message?: {
  parts?: { type: string; content?: unknown }[];
}): string {
  if (!message?.parts) {
    return "(no output)";
  }
  const textPart = message.parts.find((p) => p.type === "text");
  if (
    textPart &&
    "content" in textPart &&
    typeof textPart.content === "string"
  ) {
    return textPart.content;
  }
  return "(no output)";
}
