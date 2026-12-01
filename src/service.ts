import type { JerryMemoryConfig } from "./config.js";
import type { MemoryBackend } from "./store/repositories.js";
import { createSqliteBackend } from "./store/sqlite-backend.js";
import type { Logger } from "./util/logger.js";

/**
 * The shared memory service.
 *
 * The plugin has exactly one store per data directory. Every consumer — the
 * provider runtime, the agent tools, the gateway status method — goes through
 * this facade, so there is one place that knows when the database file is
 * opened and when it is closed.
 *
 * The backend is opened lazily: a host that only inspects the plugin
 * configuration never creates a database file.
 */
export type MemoryService = {
  /**
   * The shared backend, opened on first call.
   *
   * Concurrent callers share one open: the in-flight promise is reused, so two
   * leases racing on the first call cannot open the file twice.
   */
  backend(): Promise<MemoryBackend>;
  /** Whether the backend has already been opened. */
  readonly opened: boolean;
  /** Close the backend if it was opened. Safe to call more than once. */
  close(): Promise<void>;
};

/**
 * Build the memory service for one plugin instance.
 *
 * @param config resolved plugin configuration
 * @param logger plugin logger
 * @param createBackend backend factory; overridable in tests
 */
export function createMemoryService(
  config: JerryMemoryConfig,
  logger: Logger,
  createBackend: (dataDir: string) => MemoryBackend = createSqliteBackend,
): MemoryService {
  let pending: Promise<MemoryBackend> | null = null;
  let instance: MemoryBackend | null = null;

  const open = (): Promise<MemoryBackend> => {
    if (!pending) {
      pending = (async () => {
        const backend = createBackend(config.dataDir);
        instance = backend;
        logger.info(`memory store opened (dataDir=${config.dataDir})`);
        return backend;
      })().catch((error: unknown) => {
        // A failed open must not poison every later call.
        pending = null;
        throw error;
      });
    }
    return pending;
  };

  return {
    backend: open,
    get opened(): boolean {
      return instance !== null;
    },
    async close(): Promise<void> {
      const backend = instance;
      pending = null;
      instance = null;
      if (backend) {
        await backend.close();
        logger.info("memory store closed");
      }
    },
  };
}
