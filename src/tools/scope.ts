import type { MemoryAudience } from "../provider/types.js";

/**
 * Minimal view of the tool context fields this plugin relies on. The host
 * passes a richer context; declaring only what is used keeps the plugin
 * compilable across the supported host range.
 */
export type ToolContextLike = {
  agentId?: string;
  sessionKey?: string;
  activeProjectKeys?: readonly string[];
  memoryAudience?: MemoryAudience;
  sandboxed?: boolean;
};

/** The resolved scope of one tool call. */
export type ToolScope = {
  agentId: string;
};

/**
 * Resolve the agent scope for a tool call.
 *
 * The host mints the audience; the plugin never infers ownership from session
 * keys or ids. A turn without an audience has no memory grant, so the tool
 * fails closed rather than guessing.
 */
export function resolveToolScope(context: ToolContextLike): ToolScope | { error: string } {
  const agentId = context.agentId;
  if (!agentId) return { error: "tool context does not expose an agent id" };
  const audience = context.memoryAudience;
  if (!audience) {
    return { error: "this turn has no host-minted memory audience" };
  }
  if (audience.agentId !== agentId) {
    return { error: `memory audience belongs to agent ${audience.agentId}` };
  }
  return { agentId };
}

/**
 * Whether the caller may write memory for the resolved scope.
 *
 * Only an `owner-private` audience may write. A `conversation` audience may
 * read the same agent's memory but must not mutate it.
 */
export function canWrite(context: ToolContextLike, agentId: string): boolean {
  const audience = context.memoryAudience;
  return audience?.kind === "owner-private" && audience.agentId === agentId;
}

/**
 * Standard failure result for a tool that cannot run.
 *
 * Every denial goes through this one shape so the agent sees a uniform,
 * non-throwing failure instead of a stack trace.
 */
export function toolError(toolName: string, error: string): {
  content: [{ type: "text"; text: string }];
  details: { error: string };
} {
  return {
    content: [{ type: "text" as const, text: `${toolName} unavailable: ${error}` }],
    details: { error },
  };
}
