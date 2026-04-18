export const TURN_STATUS_EVENT = "turn:status" as const;

export type TurnStatus = "started" | "finished";

export interface TurnStatusEvent {
  status: TurnStatus;
}
