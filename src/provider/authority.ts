import type { MemoryCallerContext } from "./types.js";

export type ReadDecision = {
  allowed: boolean;
  reason: string;
};

/**
 * Decide whether the caller may read memory records of `agentId`.
 *
 * Rules mirror the host contract:
 * - an operator connection is an explicit administrative grant;
 * - a session caller needs a host-minted audience for the same agent;
 * - a host caller is a named operation and never carries a read grant.
 *
 * The audience is never reconstructed from session keys or record ids.
 */
export function authorizeRead(context: MemoryCallerContext, agentId: string): ReadDecision {
  const authority = context.authority;
  switch (authority.kind) {
    case "operator":
      return { allowed: true, reason: "operator authority" };
    case "session": {
      const audience = authority.audience;
      if (!audience) {
        return { allowed: false, reason: "session authority without a host-minted audience" };
      }
      if (audience.agentId !== agentId) {
        return { allowed: false, reason: `audience belongs to agent ${audience.agentId}` };
      }
      return { allowed: true, reason: `audience ${audience.kind}` };
    }
    case "host":
      return { allowed: false, reason: `host operation ${authority.operation} carries no read grant` };
    default:
      return { allowed: false, reason: "unknown caller authority" };
  }
}

/** Whether the caller is allowed to write memory for `agentId`. */
export function authorizeWrite(context: MemoryCallerContext, agentId: string): ReadDecision {
  const decision = authorizeRead(context, agentId);
  if (!decision.allowed) return decision;
  if (context.authority.kind === "session" && context.authority.audience?.kind !== "owner-private") {
    return {
      allowed: false,
      reason: "conversation audience may read memory but not write it",
    };
  }
  return decision;
}

/** Short label for logs. */
export function describeAudience(context: MemoryCallerContext): string {
  const authority = context.authority;
  if (authority.kind === "session") {
    const audience = authority.audience;
    return audience ? `session:${audience.kind}` : "session:no-audience";
  }
  return authority.kind;
}
