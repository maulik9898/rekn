import { toolDefinition } from "@tanstack/ai";
import { z } from "zod";

const FileEntrySchema = z.object({
  name: z.string(),
  type: z.enum(["file", "directory"]),
  size: z.number().optional(),
  isSymlink: z.boolean().optional(),
  symlinkTarget: z.string().optional(),
});

const CommandResultSchema = z.object({
  success: z.boolean(),
  exitCode: z.number(),
  stdout: z.string(),
  stderr: z.string(),
  executionTimeMs: z.number(),
  timedOut: z.boolean().optional(),
  killed: z.boolean().optional(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
});

export const ReadFileInputSchema = z.object({
  path: z.string().describe("Workspace path to read."),
});

export const ReadFileOutputSchema = z.object({
  content: z.string(),
});

export const readFileDef = toolDefinition({
  name: "readFile" as const,
  description: "Read a UTF-8 text file from the sandbox workspace.",
  inputSchema: ReadFileInputSchema,
  outputSchema: ReadFileOutputSchema,
});

export const WriteFileInputSchema = z.object({
  path: z.string().describe("Workspace path to write."),
  content: z.string().describe("UTF-8 contents."),
  recursive: z
    .boolean()
    .optional()
    .describe("Create parent directories if they don't exist."),
  overwrite: z
    .boolean()
    .optional()
    .describe("Overwrite existing file (default: true)."),
});

export const WriteFileOutputSchema = z.object({
  ok: z.literal(true),
});

export const writeFileDef = toolDefinition({
  name: "writeFile" as const,
  description: "Write (overwrite) a UTF-8 text file in the sandbox workspace.",
  inputSchema: WriteFileInputSchema,
  outputSchema: WriteFileOutputSchema,
});

export const ReaddirInputSchema = z.object({
  path: z.string().describe("Directory path. Use '.' for workspace root."),
  recursive: z.boolean().optional(),
  maxDepth: z.number().int().positive().optional(),
});

export const ReaddirOutputSchema = z.object({
  entries: z.array(FileEntrySchema),
});

export const readdirDef = toolDefinition({
  name: "readdir" as const,
  description: "List directory contents in the sandbox workspace.",
  inputSchema: ReaddirInputSchema,
  outputSchema: ReaddirOutputSchema,
});

export const MkdirInputSchema = z.object({
  path: z.string(),
  recursive: z.boolean().optional().describe("Create parents if missing."),
});

export const MkdirOutputSchema = z.object({
  ok: z.literal(true),
});

export const mkdirDef = toolDefinition({
  name: "mkdir" as const,
  description: "Create a directory in the sandbox workspace.",
  inputSchema: MkdirInputSchema,
  outputSchema: MkdirOutputSchema,
});

export const DeleteFileInputSchema = z.object({
  path: z.string(),
  force: z.boolean().optional().describe("Ignore missing files."),
});

export const DeleteFileOutputSchema = z.object({
  ok: z.literal(true),
});

export const deleteFileDef = toolDefinition({
  name: "deleteFile" as const,
  description: "Delete a file in the sandbox workspace.",
  inputSchema: DeleteFileInputSchema,
  outputSchema: DeleteFileOutputSchema,
});

export const ExecInputSchema = z.object({
  command: z
    .string()
    .describe(
      "Shell command. Runs via `sh -c` so pipes, redirects, globs, `&&`, and inline env (`FOO=bar cmd`) work."
    ),
  cwd: z.string().optional(),
  timeoutMs: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Kill the command after this many milliseconds."),
});

export const ExecOutputSchema = CommandResultSchema;

export const execDef = toolDefinition({
  name: "exec" as const,
  description:
    "Execute a one-shot shell command in the sandbox and wait for it to finish.",
  inputSchema: ExecInputSchema,
  outputSchema: ExecOutputSchema,
});
