/**
 * M-5914: what an agent may not do because of what it is or where it runs, whatever its tool set. The MCP tools
 * (FleetManager.checkToolPermission) and `agend-agent` (agent-endpoint.ts) both ask here, first. A refusal that doesn't
 * depend on the way in belongs here, never in one of them.
 */
import { READ_ONLY_COMMUNICATION } from "./classic-cli-guard.js";
import { CLASSIC_RESTRICTED_TOOLS } from "./contact-auth-types.js";
import { subTopicToolRefusal } from "./sub-topic.js";
import { CANVAS_WORKER_EXPERIMENTAL_MESSAGE, isCanvasWorkerTool } from "./web-experimental.js";

/** A ClassicBot room's hold on an agent: its room is restricted, or (a room's sub-topic) no longer there. */
export type AgentRoomHold = "detached" | "restricted" | null;

/** Why this agent may not use this tool, or null. The tool set and the dashboard switches are asked after it. */
export function agentToolRefusal(config: { workspace_read_only?: boolean } | null | undefined, room: AgentRoomHold, tool: string): string | null {
  if (config?.workspace_read_only && !READ_ONLY_COMMUNICATION.some(name => name === tool)) return "read_only_unavailable";
  if (room === "detached") return "Room unavailable";
  if (room === "restricted" && !CLASSIC_RESTRICTED_TOOLS.includes(tool)) return "This Classic room is restricted. This tool is not in its room tool allowance.";
  if (isCanvasWorkerTool(tool)) return CANVAS_WORKER_EXPERIMENTAL_MESSAGE;   // #2799: removed
  return subTopicToolRefusal(config, tool);
}
