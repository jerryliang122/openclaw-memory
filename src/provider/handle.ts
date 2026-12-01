import type { JerryMemoryConfig } from "../config.js";
import { activeEnhancements } from "../enhance.js";
import { maybeConsolidate } from "../pipeline/consolidate.js";
import type { MemoryBackend } from "../store/repositories.js";
import { searchAtoms } from "../recall/search.js";
import { pathOf } from "../store/tree.js";
import { excerpt } from "../util/text.js";
import { authorizeRead, describeAudience } from "./authority.js";
import type { Logger } from "../util/logger.js";
import type {
  MemoryCallerContext,
  MemoryCandidateRequest,
  MemoryGetRequest,
  MemoryGetResult,
  MemoryHealth,
  MemoryProviderCapabilities,
  MemoryProviderHandle,
  MemorySearchPage,
  MemorySearchRequest,
} from "./types.js";

export const PROVIDER_ID = "jerry-memory";

export type ProviderHandleDeps = {
  agentId: string;
  backend: MemoryBackend;
  config: JerryMemoryConfig;
  context: MemoryCallerContext;
  logger: Logger;
};

/**
 * Capabilities advertised to the host.
 *
 * - `sources`: only the plugin's own corpus is searchable. Session
 *   transcripts stay with the host, so the plugin never returns transcript hits.
 * - `pagination`: the local store answers in one pass.
 * - `candidates`: project-scoped automatic recall is supported.
 * - `projectFilter`: atoms carry project keys and are filtered on request.
 */
export const CAPABILITIES: MemoryProviderCapabilities = {
  sources: ["memory"],
  pagination: false,
  candidates: ["project"],
  projectFilter: true,
};

/**
 * Build a caller-bound provider lease.
 *
 * The lease is bound to one agent and one caller authority; closing it releases
 * only this lease and never shuts down the shared backend.
 */
export function createProviderHandle(deps: ProviderHandleDeps): MemoryProviderHandle {
  const { agentId, backend, config, context, logger } = deps;

  const assertReadable = (): void => {
    const decision = authorizeRead(context, agentId);
    if (!decision.allowed) {
      throw new Error(`memory read denied for ${agentId}: ${decision.reason}`);
    }
  };

  const handle: MemoryProviderHandle = {
    capabilities: CAPABILITIES,

    async search(request: MemorySearchRequest): Promise<MemorySearchPage> {
      assertReadable();
      const requested = request.sources ?? ["memory"];
      if (!requested.includes("memory")) {
        return {
          hits: [],
          coverage: "complete",
          warning: `provider ${PROVIDER_ID} does not serve source "${requested.join(", ")}"`,
        };
      }

      const limit = Math.max(1, Math.min(request.maxResults ?? config.maxResults, config.maxResults));
      const minScore = Math.max(request.minScore ?? 0, config.minScore);
      const projectKeys = [...(request.activeProjectKeys ?? [])];

      const enhancements = activeEnhancements(config);
      const outcome = await searchAtoms(backend, {
        agentId,
        query: request.query,
        maxResults: limit,
        minScore,
        projectKeys,
        ...(enhancements.vector
          ? { semantic: { ...enhancements.vector, limit } }
          : {}),
      });

      // A recall is the other moment consolidation runs at. It is throttled,
      // and a failure here must never fail the search: the hits are already
      // in hand.
      await maybeConsolidate(backend, { agentId }).catch(() => null);

      logger.debug(
        `memory search agent=${agentId} caller=${describeAudience(context)} hits=${outcome.hits.length}`,
      );

      return {
        hits: outcome.hits.map((hit) => ({
          reference: {
            providerId: PROVIDER_ID,
            id: hit.atom.id,
            revision: hit.atom.revision,
          },
          excerpt: excerpt(hit.path.join(" › ")),
          score: Number(hit.score.toFixed(4)),
          source: "memory",
          citations: [
            {
              label: hit.path.join(" › "),
              reference: {
                providerId: PROVIDER_ID,
                id: hit.atom.id,
                revision: hit.atom.revision,
              },
            },
          ],
          // The host uses these to decide whether a hit may be injected
          // automatically. A fact that is not active must never be.
          automaticRecall: {
            eligible: hit.atom.status === "active",
            ...(hit.atom.projectKeys.length ? { projectKeys: hit.atom.projectKeys } : {}),
            ...(hit.atom.triggers.length ? { triggers: hit.atom.triggers.join(" ") } : {}),
            importance: hit.atom.importance,
          },
        })),
        coverage: "complete",
      };
    },

    async get(request: MemoryGetRequest): Promise<MemoryGetResult> {
      assertReadable();
      const { reference } = request;

      if (reference.providerId !== PROVIDER_ID) {
        return { status: "not_found" };
      }

      const atom = await backend.atoms.getAtom(agentId, reference.id);
      if (!atom) {
        // Explicit absence. An empty result would read as "there is nothing",
        // which is a different claim.
        return { status: "not_found" };
      }

      if (reference.revision && reference.revision !== atom.revision) {
        throw new Error(
          `memory revision mismatch for ${reference.id}: expected ${reference.revision}, store has ${atom.revision}`,
        );
      }

      const path = await pathOf(backend, { agentId }, atom.id);
      const text = path.length > 0 ? path.join(" › ") : atom.text;

      return {
        status: "ok",
        reference: {
          providerId: PROVIDER_ID,
          id: atom.id,
          revision: atom.revision,
        },
        text,
        citations: [
          {
            label: text,
            reference: {
              providerId: PROVIDER_ID,
              id: atom.id,
              revision: atom.revision,
            },
          },
        ],
      };
    },

    async health(): Promise<MemoryHealth> {
      try {
        const atoms = await backend.atoms.listAtoms(agentId, { status: "active" });
        return {
          status: "ready",
          details: {
            providerId: PROVIDER_ID,
            agentId,
            activeFacts: atoms.length,
            capabilities: CAPABILITIES.sources.join(","),
          },
        };
      } catch (error) {
        return {
          status: "degraded",
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },

    async candidates(request: MemoryCandidateRequest): Promise<MemorySearchPage> {
      assertReadable();
      if (request.kind !== "project") {
        return {
          hits: [],
          coverage: "complete",
          warning: `provider ${PROVIDER_ID} does not expose "${request.kind}" candidates`,
        };
      }

      const atoms = await backend.atoms.listAtoms(agentId, { status: "active" });
      const keys = new Set<string>();
      for (const atom of atoms) {
        for (const key of atom.projectKeys) keys.add(key);
      }

      const limit = request.limit ?? keys.size;
      const active = request.activeProjectKeys ?? [];
      const filtered = [...keys]
        .filter((key) => (active.length === 0 ? true : active.includes(key)))
        .sort()
        .slice(0, limit);

      return {
        hits: filtered.map((key) => ({
          reference: { providerId: PROVIDER_ID, id: `project:${key}` },
          excerpt: key,
          automaticRecall: { eligible: true, projectKeys: [key] },
        })),
        coverage: "complete",
      };
    },

    async refresh(): Promise<void> {
      logger.debug(`memory refresh agent=${agentId}`);
    },

    async close(): Promise<void> {
      logger.debug(`memory lease closed agent=${agentId}`);
    },
  };

  return handle;
}
