import type { JerryMemoryConfig } from "../config.js";
import type { MemoryService } from "../service.js";
import { createProviderHandle } from "./handle.js";
import type { Logger } from "../util/logger.js";
import type { MemoryProviderOpenResult, MemoryProviderRuntime } from "./types.js";

export type ProviderRuntimeDeps = {
  config: JerryMemoryConfig;
  service: MemoryService;
  logger: Logger;
};

/**
 * Build the provider-neutral memory runtime.
 *
 * The host opens one lease per caller and per agent. A lease is cheap: it
 * binds the shared backend to one agent id and one caller authority, and
 * closing it releases only that lease — never the shared store.
 *
 * The `status` purpose is special: the host asks for readiness on behalf of an
 * operator who may not read memory content. Opening a lease therefore never
 * fails for an unauthenticated caller; the *operations* are what deny.
 */
export function createProviderRuntime(deps: ProviderRuntimeDeps): MemoryProviderRuntime {
  const { service, logger } = deps;

  return {
    async open(params): Promise<MemoryProviderOpenResult> {
      const { agentId, context, purpose } = params;
      try {
        const backend = await service.backend();
        const provider = createProviderHandle({
          agentId,
          backend,
          config: deps.config,
          context,
          logger,
        });
        logger.debug(`memory provider opened agent=${agentId} purpose=${purpose ?? "default"}`);
        return { provider };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.error(`memory provider failed to open agent=${agentId}: ${message}`);
        return { provider: null, error: message };
      }
    },

    async closeMemorySearchManager(): Promise<void> {
      // The store is shared across leases; closing one lease must not shut it down.
    },

    async closeAllMemorySearchManagers(): Promise<void> {
      await service.close();
    },
  };
}
