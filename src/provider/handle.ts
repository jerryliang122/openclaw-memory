import type { JerryMemoryConfig } from "../config.js";
import type { MemoryStore } from "../store/types.js";
import { excerpt, scoreText } from "../util/text.js";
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
  store: MemoryStore;
  config: JerryMemoryConfig;
  context: MemoryCallerContext;
  logger: Logger;
};

/**
 * Capabilities advertised to the host.
 *
 * - `sources`: only the plugin's own record corpus is searchable. Session
 *   transcripts stay with the host, so the plugin never returns transcript hits.
 * - `pagination`: the local store answers in one pass.
 * - `candidates`: project-scoped automatic recall is supported.
 * - `projectFilter`: records carry project keys and are filtered on request.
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
 * only this lease and never shuts down a shared store.
 */
export function createProviderHandle(deps: ProviderHandleDeps): MemoryProviderHandle {
  const { agentId, store, config, context, logger } = deps;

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
      const projectKeys = request.activeProjectKeys ?? [];
      const records = await store.list(agentId);

      const scored = records
        .filter((record) => {
          if (projectKeys.length === 0) return true;
          const recordKeys = record.projectKeys ?? [];
          return projectKeys.some((key) => recordKeys.includes(key));
        })
        .map((record) => ({
          record,
          score: scoreText(request.query, record.text, record.title),
        }))
        .filter((entry) => entry.score >= minScore)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);

      logger.debug(
        `memory search agent=${agentId} caller=${describeAudience(context)} hits=${scored.length}`,
      );

      return {
        hits: scored.map((entry) => ({
          reference: {
            providerId: PROVIDER_ID,
            id: entry.record.id,
            revision: entry.record.revision,
          },
          excerpt: excerpt(entry.record.title ? `${entry.record.title}\n${entry.record.text}` : entry.record.text),
          score: Number(entry.score.toFixed(4)),
          source: entry.record.source,
          citations: [
            {
              label: entry.record.title ?? entry.record.id,
              reference: {
                providerId: PROVIDER_ID,
                id: entry.record.id,
                revision: entry.record.revision,
              },
            },
          ],
        })),
        coverage: "complete",
      };
    },

    async get(request: MemoryGetRequest): Promise<MemoryGetResult> {
      assertReadable();
      const { reference } = request;
      if (reference.providerId !== PROVIDER_ID) {
        throw new Error(`reference belongs to provider "${reference.providerId}"`);
      }
      const record = await store.get(agentId, reference.id);
      if (!record) return { status: "not_found" };
      if (reference.revision && reference.revision !== record.revision) {
        throw new Error(`reference revision "${reference.revision}" is stale for record ${reference.id}`);
      }
      const from = request.from ?? 0;
      const lines = request.lines;
      const allLines = record.text.split("\n");
      const slice = lines === undefined ? allLines.slice(from) : allLines.slice(from, from + lines);
      const text = slice.join("\n");
      const truncated = lines !== undefined && from + lines < allLines.length;
      return {
        status: "ok",
        reference: {
          providerId: PROVIDER_ID,
          id: record.id,
          revision: record.revision,
        },
        text,
        truncated,
        from,
        lines: slice.length,
        ...(truncated ? { nextFrom: from + slice.length } : {}),
      };
    },

    async health(): Promise<MemoryHealth> {
      try {
        const records = await store.list(agentId);
        return {
          status: "ready",
          details: {
            providerId: PROVIDER_ID,
            agentId,
            records: records.length,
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
      const keys = await store.listProjectKeys(agentId);
      const limit = request.limit ?? keys.length;
      return {
        hits: keys.slice(0, limit).map((key) => ({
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
