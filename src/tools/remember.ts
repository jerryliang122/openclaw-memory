import { Type } from "typebox";

import type { JerryMemoryConfig } from "../config.js";
import type { MemoryStore } from "../store/types.js";
import { createRecordId, createRevision, nowIso } from "../util/id.js";
import { canWrite, resolveToolScope, type ToolContextLike } from "./recall.js";

export type RememberToolDeps = {
  config: JerryMemoryConfig;
  store: MemoryStore;
};

/** Build the `memory_remember` agent tool. */
export function createRememberTool(deps: RememberToolDeps) {
  return (context: ToolContextLike) => ({
    name: "memory_remember",
    label: "Memory remember",
    description:
      "Store a durable fact, preference, or decision in this agent's long-term memory so later conversations can recall it.",
    parameters: Type.Object({
      text: Type.String({ description: "The fact to remember, written so it makes sense out of context." }),
      title: Type.Optional(Type.String({ description: "Short label for the memory." })),
      tags: Type.Optional(Type.Array(Type.String(), { description: "Labels for later filtering." })),
      projectKeys: Type.Optional(
        Type.Array(Type.String(), { description: "Project keys this memory belongs to." }),
      ),
    }),
    outputSchema: Type.Object(
      {
        id: Type.String(),
        stored: Type.Boolean(),
      },
      { additionalProperties: false },
    ),
    async execute(
      _id: string,
      params: { text: string; title?: string; tags?: string[]; projectKeys?: string[] },
    ) {
      const scope = resolveToolScope(context);
      if ("error" in scope) {
        return {
          content: [{ type: "text" as const, text: `memory_remember unavailable: ${scope.error}` }],
          details: { error: scope.error },
        };
      }
      if (!canWrite(context, scope.agentId)) {
        return {
          content: [
            {
              type: "text" as const,
              text: "memory_remember needs an owner-private memory audience; this turn may only read memory.",
            },
          ],
          details: { error: "write not authorized" },
        };
      }

      const text = params.text.trim();
      if (text.length === 0) {
        return {
          content: [{ type: "text" as const, text: "memory_remember needs a non-empty text." }],
          details: { error: "empty text" },
        };
      }
      if (text.length > deps.config.maxRecordChars) {
        return {
          content: [
            {
              type: "text" as const,
              text: `memory_remember text is ${text.length} characters, above the ${deps.config.maxRecordChars} limit.`,
            },
          ],
          details: { error: "text too long" },
        };
      }

      const timestamp = nowIso();
      const record = await deps.store.put({
        id: createRecordId(),
        agentId: scope.agentId,
        text,
        ...(params.title ? { title: params.title } : {}),
        ...(params.tags?.length ? { tags: params.tags } : {}),
        ...(params.projectKeys?.length ? { projectKeys: params.projectKeys } : {}),
        source: "tool",
        createdAt: timestamp,
        updatedAt: timestamp,
        revision: createRevision(),
      });

      return {
        content: [{ type: "text" as const, text: `Stored memory ${record.id}.` }],
        details: { id: record.id, stored: true },
      };
    },
  });
}
