import { toolDefinition } from "@tanstack/ai";
import { z } from "zod";

export const SearchContactsInputSchema = z.object({
  query: z.string().describe("Name or keyword to search for"),
});

const ContactSchema = z.object({
  name: z.string(),
  email: z.string(),
  phone: z.string(),
});

export const SearchContactsOutputSchema = z.object({
  contacts: z.array(ContactSchema),
});

export type SearchContactsInput = z.infer<typeof SearchContactsInputSchema>;
export type SearchContactsOutput = z.infer<typeof SearchContactsOutputSchema>;

export const searchContactsDef = toolDefinition({
  name: "searchContacts" as const,
  description: "Search contacts by name or keyword.",
  inputSchema: SearchContactsInputSchema,
  outputSchema: SearchContactsOutputSchema,
});
