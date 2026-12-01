import { Type } from "typebox";

import type { JerryMemoryConfig } from "../config.js";
import { renderBodies, renderIndex } from "../recall/render.js";
import { searchAtoms } from "../recall/search.js";
import type { MemoryBackend } from "../store/repositories.js";
import { pathOf } from "../store/tree.js";
import { resolveToolScope, toolError, type ToolContextLike } from "./scope.js";

export type ReadToolDeps = {
  config: JerryMemoryConfig;
  getBackend: () => Promise<MemoryBackend>;
};

/**
 * Build the `memory_search` agent tool.
 *
 * The result is a **directory**, not a dump: path, triggers, importance, id.
 * The model picks the line it wants and asks for the body with `memory_get`.
 * Pushing five wrong memories into the prompt costs more than missing five,
 * so the cheap view is the default and the expensive view is opt-in.
 */
export function createSearchTool(deps: ReadToolDeps) {
  return (context: ToolContextLike) => ({
    name: "memory_search",
    label: "Memory search",
    description:
      "Search this agent's long-term memory. Returns a directory of matching facts with their paths and ids; use memory_get to read one in full.",
    parameters: Type.Object({
      query: Type.String({ description: "What to look for, in natural language." }),
      limit: Type.Optional(
        Type.Number({ description: "Maximum number of directory entries to return.", minimum: 1, maximum: 50 }),
      ),
      projectKeys: Type.Optional(
        Type.Array(Type.String(), { description: "Restrict the search to these project keys." }),
      ),
      expand: Type.Optional(
        Type.Array(Type.String(), {
          description: "Ids from the directory whose full text should be included in the result.",
        }),
      ),
    }),
    outputSchema: Type.Object(
      {
        hits: Type.Array(
          Type.Object({
            id: Type.String(),
            path: Type.Array(Type.String()),
            excerpt: Type.String(),
            score: Type.Number(),
            importance: Type.Number(),
          }),
        ),
        total: Type.Number(),
      },
      { additionalProperties: false },
    ),
    async execute(
      _id: string,
      params: { query: string; limit?: number; projectKeys?: string[]; expand?: string[] },
    ) {
      const scope = resolveToolScope(context);
      if ("error" in scope) {
        return toolError("memory_search", scope.error);
      }

      const query = params.query.trim();
      if (query.length === 0) {
        return toolError("memory_search", "query is empty");
      }

      const projectKeys = params.projectKeys ?? [...(context.activeProjectKeys ?? [])];
      const limit = Math.max(
        1,
        Math.min(params.limit ?? deps.config.maxResults, deps.config.maxResults),
      );

      const backend = await deps.getBackend();
      const outcome = await searchAtoms(backend, {
        agentId: scope.agentId,
        query,
        maxResults: limit,
        minScore: deps.config.minScore,
        projectKeys,
      });

      if (outcome.hits.length === 0) {
        return {
          content: [{ type: "text" as const, text: "No matching memories." }],
          details: { hits: [], total: 0 },
        };
      }

      const directory = renderIndex(outcome.hits);
      const wanted = new Set(params.expand ?? []);
      const expanded = outcome.hits.filter((hit) => wanted.has(hit.atom.id));
      const bodies = expanded.length > 0 ? renderBodies(expanded) : "";

      const text = bodies.length > 0 ? `${directory.text}\n\n${bodies}` : directory.text;
      return {
        content: [{ type: "text" as const, text }],
        details: {
          hits: outcome.hits.map((hit) => ({
            id: hit.atom.id,
            path: hit.path,
            excerpt: hit.atom.text,
            score: Number(hit.score.toFixed(4)),
            importance: hit.atom.importance,
          })),
          total: outcome.total,
        },
      };
    },
  });
}

/**
 * Build the `memory_get` agent tool.
 *
 * Fetches one fact in full, together with the path it hangs at, so the model
 * can tell which aspect of which thing it is looking at. A missing id is an
 * explicit failure, never an empty body.
 */
export function createGetTool(deps: ReadToolDeps) {
  return (context: ToolContextLike) => ({
    name: "memory_get",
    label: "Memory get",
    description:
      "Read one memory in full by id, together with the path it hangs at in the memory tree.",
    parameters: Type.Object({
      id: Type.String({ description: "The id of the memory to read." }),
    }),
    outputSchema: Type.Object(
      {
        id: Type.String(),
        text: Type.String(),
        path: Type.Array(Type.String()),
        kind: Type.String(),
        importance: Type.Number(),
      },
      { additionalProperties: false },
    ),
    async execute(_id: string, params: { id: string }) {
      const scope = resolveToolScope(context);
      if ("error" in scope) {
        return toolError("memory_get", scope.error);
      }

      const backend = await deps.getBackend();
      const atom = await backend.atoms.getAtom(scope.agentId, params.id);
      if (!atom) {
        return toolError("memory_get", `no memory with id ${params.id}`);
      }

      const path = await pathOf(backend, { agentId: scope.agentId }, atom.id);
      const effectivePath = path.length > 0 ? path : [atom.text];

      return {
        content: [{ type: "text" as const, text: atom.text }],
        details: {
          id: atom.id,
          text: atom.text,
          path: effectivePath,
          kind: atom.kind,
          importance: atom.importance,
        },
      };
    },
  });
}
