import { Type } from "typebox";

import type { JerryMemoryConfig } from "../config.js";
import type { MemoryStore } from "../store/types.js";
import { excerpt, scoreText } from "../util/text.js";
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

export type ToolDeps = {
  config: JerryMemoryConfig;
  store: MemoryStore;
};

/**
 * Resolve the agent scope for a tool call.
 *
 * The host mints the audience; the plugin never infers ownership from session
 * keys or ids. A turn without an audience has no memory grant.
 */
export function resolveToolScope(context: ToolContextLike): { agentId: string } | { error: string } {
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

/** Whether the caller may write memory for the resolved scope. */
export function canWrite(context: ToolContextLike, agentId: string): boolean {
  const audience = context.memoryAudience;
  return audience?.kind === "owner-private" && audience.agentId === agentId;
}

/** Build the `memory_recall` agent tool. */
export function createRecallTool(deps: ToolDeps) {
  return (context: ToolContextLike) => ({
    name: "memory_recall",
    label: "Memory recall",
    description:
      "Search this agent's long-term memory for facts, preferences, and earlier decisions that are relevant to the current request.",
    parameters: Type.Object({
      query: Type.String({ description: "What to look for, in natural language." }),
      limit: Type.Optional(
        Type.Number({ description: "Maximum number of memories to return.", minimum: 1, maximum: 50 }),
      ),
      projectKeys: Type.Optional(
        Type.Array(Type.String(), { description: "Restrict the search to these project keys." }),
      ),
    }),
    outputSchema: Type.Object(
      {
        memories: Type.Array(
          Type.Object({
            id: Type.String(),
            title: Type.Optional(Type.String()),
            excerpt: Type.String(),
            score: Type.Number(),
            projectKeys: Type.Optional(Type.Array(Type.String())),
          }),
        ),
      },
      { additionalProperties: false },
    ),
    async execute(_id: string, params: { query: string; limit?: number; projectKeys?: string[] }) {
      const scope = resolveToolScope(context);
      if ("error" in scope) {
        return {
          content: [{ type: "text" as const, text: `memory_recall unavailable: ${scope.error}` }],
          details: { error: scope.error },
        };
      }

      const limit = Math.max(1, Math.min(params.limit ?? deps.config.maxResults, deps.config.maxResults));
      const projectKeys = params.projectKeys ?? [...(context.activeProjectKeys ?? [])];
      const records = await deps.store.list(scope.agentId);

      const hits = records
        .filter((record) => {
          if (projectKeys.length === 0) return true;
          const keys = record.projectKeys ?? [];
          return projectKeys.some((key) => keys.includes(key));
        })
        .map((record) => ({ record, score: scoreText(params.query, record.text, record.title) }))
        .filter((entry) => entry.score >= deps.config.minScore)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);

      return {
        content: [
          {
            type: "text" as const,
            text:
              hits.length === 0
                ? "No matching memories."
                : hits
                    .map(
                      (entry) =>
                        `- ${entry.record.title ?? entry.record.id} (score ${entry.score.toFixed(2)}): ${excerpt(
                          entry.record.text,
                          240,
                        )}`,
                    )
                    .join("\n"),
          },
        ],
        details: {
          memories: hits.map((entry) => ({
            id: entry.record.id,
            ...(entry.record.title ? { title: entry.record.title } : {}),
            excerpt: excerpt(entry.record.text, 240),
            score: Number(entry.score.toFixed(4)),
            ...(entry.record.projectKeys?.length ? { projectKeys: entry.record.projectKeys } : {}),
          })),
        },
      };
    },
  });
}
