function readNumberField(value: unknown, field: string): number | undefined {
  const record = value as Record<string, unknown>;
  if (
    typeof value === "object" &&
    value !== null &&
    field in value &&
    typeof record[field] === "number"
  ) {
    return record[field];
  }
}

function readStringField(value: unknown, field: string): string | undefined {
  const record = value as Record<string, unknown>;
  if (
    typeof value === "object" &&
    value !== null &&
    field in value &&
    typeof record[field] === "string"
  ) {
    return record[field];
  }
}

function errorStatus(error: unknown): number | undefined {
  return (
    readNumberField(error, "status") ??
    readNumberField(error, "code") ??
    readNumberField(error, "statusCode")
  );
}

function errorText(error: unknown): string {
  const parts = [
    readStringField(error, "name"),
    readStringField(error, "message"),
    readStringField(error, "responseText"),
    readStringField(error, "body"),
  ];
  const cause =
    typeof error === "object" && error !== null && "cause" in error
      ? errorText(error.cause)
      : undefined;

  if (cause) {
    parts.push(cause);
  }

  if (typeof error === "string") {
    parts.push(error);
  }

  return parts.filter(Boolean).join(" ");
}

export function isRestateIdlePullTimeout(error: unknown): boolean {
  const text = errorText(error);
  return (
    (errorStatus(error) === 408 && text.includes("Timeout occurred")) ||
    text.includes("[408] Timeout occurred")
  );
}
