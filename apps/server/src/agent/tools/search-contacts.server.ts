import { searchContactsDef } from "@rekn/contracts/tools";

import { simulateLatency } from "./simulate-latency";

const DUMMY_CONTACTS = [
  { name: "Alice Johnson", email: "alice@example.com", phone: "+1-555-0101" },
  { name: "Bob Smith", email: "bob@example.com", phone: "+1-555-0102" },
  { name: "Charlie Park", email: "charlie@example.com", phone: "+1-555-0103" },
  { name: "Diana Lee", email: "diana@example.com", phone: "+1-555-0104" },
  { name: "Ethan Brown", email: "ethan@example.com", phone: "+1-555-0105" },
];

export const searchContactsServer = searchContactsDef.server(async (args) => {
  await simulateLatency();
  const q = args.query.toLowerCase();
  const contacts = DUMMY_CONTACTS.filter(
    (c) => c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q)
  );
  return { contacts };
});
