import type { JerryMemoryConfig } from "../config.js";
import type { MemoryStore } from "../store/types.js";
import { createProviderHandle } from "./handle.js";
import type { Logger } from "../util/logger.js";
import type { MemoryProviderOpenResult, MemoryProviderRuntime } from "./types.js";

export type ProviderRuntimeDeps = {
  config: JerryMemoryConfig;
  store: MemoryStore;
  logger: Logger;
};

/**
 * Build the provider-neutral memory runtime.
 *
 * The host opens one lease per caller and per agent. The lease is cheap: the
 * store is shared and opened lazily by the store itself, so a `status`-purpose
 * open never starts background work.
 */
export function createProviderRuntime(deps: ProviderRuntimeDeps): MemoryProviderRuntime {
  const { store, logger } = deps;

  return {
    async open(params): Promise<MemoryProviderOpenResult> {
      const { agentId, context, purpose } = params;
      try {
        const provider = createProviderHandle({
          agentId,
          store,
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
      await store.close();
    },
  };
}
