import type { ServerTool } from "@tanstack/ai";
import { createReminderServer } from "./create-reminder.server";
import { getTimeServer } from "./get-time.server";
import { getWeatherServer } from "./get-weather.server";
import { rollDiceServer } from "./roll-dice.server";
import { searchContactsServer } from "./search-contacts.server";
import { unitConvertServer } from "./unit-convert.server";

export const serverTools = [
  createReminderServer,
  getTimeServer,
  getWeatherServer,
  rollDiceServer,
  searchContactsServer,
  unitConvertServer,
] as const satisfies readonly ServerTool[];

export type ServerToolName = (typeof serverTools)[number]["name"];

export const codeModeToolNames = [
  "getTime",
  // "getWeather",
  // "rollDice",
  // "unitConvert",
  // "createReminder",
  // "searchContacts",
] as const satisfies readonly ServerToolName[];

export type CodeModeToolName = (typeof codeModeToolNames)[number];
