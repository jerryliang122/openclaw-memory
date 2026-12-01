import { Type } from "typebox";

import type { JerryMemoryConfig } from "../config.js";
import type { MemoryBackend } from "../store/repositories.js";
import { buildTree } from "../store/tree.js";
import type { TreeEntry } from "../store/tree-types.js";
import { resolveToolScope, toolError, type ToolContextLike } from "./scope.js";

export type TreeToolDeps = {
  config: JerryMemoryConfig;
  getBackend: () => Promise<MemoryBackend>;
};

/**
 * Render one subtree as indented text.
 *
 * The tree is a navigation aid, so the rendering mirrors the shape: a root
 * line, its branches indented under it, and its facts indented under the
 * branch. A fact's text is shown with its id, because the id is what the
 * model needs to ask for the body or to forget it.
 */
function renderEntries(entries: TreeEntry[], depth: number): string[] {
  const lines: string[] = [];
  for (const entry of entries) {
    const indent = "  ".repeat(depth);
    if (entry.node.kind === "leaf") {
      lines.push(`${indent}- ${entry.node.title} (id: ${entry.node.id})`);
      continue;
    }
    lines.push(`${indent}${entry.node.kind === "root" ? "#" : "##"} ${entry.node.title}`);
    lines.push(...renderEntries(entry.children, depth + 1));
  }
  return lines;
}

/** Count the facts (leaves) in a subtree. */
function countLeaves(entries: TreeEntry[]): number {
  let total = 0;
  for (const entry of entries) {
    if (entry.node.kind === "leaf") {
      total += 1;
    }
    total += countLeaves(entry.children);
  }
  return total;
}

/**
 * Build the `memory_tree` agent tool.
 *
 * The tree answers "what do I already know about this?" when the model cannot
 * form a good search query. It shows structure, not prose.
 */
export function createTreeTool(deps: TreeToolDeps) {
  return (context: ToolContextLike) => ({
    name: "memory_tree",
    label: "Memory tree",
    description:
      "Browse this agent's long-term memory as a tree of episodes, aspects, and facts. Use it when you know the topic but not the words to search for.",
    parameters: Type.Object({
      episodeId: Type.Optional(
        Type.String({ description: "Restrict the tree to one episode (one root)." }),
      ),
      projectKeys: Type.Optional(
        Type.Array(Type.String(), { description: "Restrict the tree to these project keys." }),
      ),
      includeInactive: Type.Optional(
        Type.Boolean({ description: "Include facts that were superseded or retired. Off by default." }),
      ),
      limit: Type.Optional(
        Type.Number({ description: "Maximum number of facts to show.", minimum: 1, maximum: 500 }),
      ),
    }),
    outputSchema: Type.Object(
      {
        roots: Type.Array(
          Type.Object({
            id: Type.String(),
            title: Type.String(),
            path: Type.Array(Type.String()),
          }),
        ),
        factCount: Type.Number(),
      },
      { additionalProperties: false },
    ),
    async execute(
      _id: string,
      params: { episodeId?: string; projectKeys?: string[]; includeInactive?: boolean; limit?: number },
    ) {
      const scope = resolveToolScope(context);
      if ("error" in scope) {
        return toolError("memory_tree", scope.error);
      }

      const projectKeys = params.projectKeys ?? [...(context.activeProjectKeys ?? [])];
      const limit = params.limit ?? deps.config.maxResults * 5;

      const backend = await deps.getBackend();
      const entries = await buildTree(backend, {
        agentId: scope.agentId,
        ...(params.episodeId ? { episodeId: params.episodeId } : {}),
        ...(projectKeys.length > 0 ? { projectKeys } : {}),
        includeInactive: params.includeInactive ?? false,
        limit,
      });

      if (entries.length === 0) {
        return {
          content: [{ type: "text" as const, text: "No memories are stored for this agent yet." }],
          details: { roots: [], factCount: 0 },
        };
      }

      const lines = renderEntries(entries, 0);
      return {
        content: [{ type: "text" as const, text: lines.join("\n") }],
        details: {
          roots: entries.map((entry) => ({
            id: entry.node.id,
            title: entry.node.title,
            path: entry.node.path,
          })),
          factCount: countLeaves(entries),
        },
      };
    },
  });
}

/**
 * Build the `memory_journal` agent tool.
 *
 * The journal is the audit ledger: what was promoted, merged, superseded,
 * retired, or rejected, and when. It exists so a human can answer "why does
 * the memory say this?" — it is read-only.
 */
export function createJournalTool(deps: TreeToolDeps) {
  return (context: ToolContextLike) => ({
    name: "memory_journal",
    label: "Memory journal",
    description:
      "Read the audit trail of this agent's memory: which facts were promoted, merged, superseded, retired, or rejected, and when.",
    parameters: Type.Object({
      subjectId: Type.Optional(
        Type.String({ description: "Restrict the ledger to one subject (an atom or candidate id)." }),
      ),
      limit: Type.Optional(
        Type.Number({ description: "Maximum number of ledger entries to return.", minimum: 1, maximum: 200 }),
      ),
    }),
    outputSchema: Type.Object(
      {
        entries: Type.Array(
          Type.Object({
            id: Type.String(),
            action: Type.String(),
            subjectId: Type.String(),
            detail: Type.Optional(Type.String()),
            createdAt: Type.String(),
          }),
        ),
      },
      { additionalProperties: false },
    ),
    async execute(_id: string, params: { subjectId?: string; limit?: number }) {
      const scope = resolveToolScope(context);
      if ("error" in scope) {
        return toolError("memory_journal", scope.error);
      }

      const backend = await deps.getBackend();
      const entries = await backend.journal.list(scope.agentId, {
        ...(params.subjectId ? { subjectId: params.subjectId } : {}),
        limit: params.limit ?? 50,
      });

      if (entries.length === 0) {
        return {
          content: [{ type: "text" as const, text: "The memory journal is empty." }],
          details: { entries: [] },
        };
      }

      const lines = entries.map(
        (entry) => `- ${entry.createdAt} ${entry.action} ${entry.subjectId}${entry.detail ? `: ${entry.detail}` : ""}`,
      );
      return {
        content: [{ type: "text" as const, text: lines.join("\n") }],
        details: {
          entries: entries.map((entry) => ({
            id: entry.id,
            action: entry.action,
            subjectId: entry.subjectId,
            ...(entry.detail ? { detail: entry.detail } : {}),
            createdAt: entry.createdAt,
          })),
        },
      };
    },
  });
}
