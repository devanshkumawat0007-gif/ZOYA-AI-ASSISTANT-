export type AssistState = "disconnected" | "connecting" | "idle" | "listening" | "speaking";

export interface ActionLog {
  id: string;
  timestamp: string;
  type: "tool_call" | "system" | "interruption";
  message: string;
  meta?: any;
}
