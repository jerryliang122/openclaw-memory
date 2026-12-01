/**
 * Resolved plugin configuration. The manifest `configSchema` is the source of
 * truth for validation; this module only normalizes values and applies
 * defaults so runtime code never deals with `unknown`.
 */
export type JerryMemoryConfig = {
  /** Absolute path to the directory holding the memory store. */
  dataDir: string;
  /** Upper bound for hits returned by one search. */
  maxResults: number;
  /** Minimum relevance score a hit must reach. */
  minScore: number;
  /** Allow the host to pull candidate memories into a turn. */
  autoRecall: boolean;
  /** Allow the host to flush durable context before compaction. */
  autoCapture: boolean;
  /** Maximum size of a single stored record. */
  maxRecordChars: number;
};

export const DEFAULT_CONFIG: JerryMemoryConfig = {
  dataDir: "./data",
  maxResults: 8,
  minScore: 0.05,
  autoRecall: true,
  autoCapture: true,
  maxRecordChars: 8_000,
};

function readString(raw: Record<string, unknown>, key: string): string | undefined {
  const value = raw[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readNumber(raw: Record<string, unknown>, key: string): number | undefined {
  const value = raw[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readBoolean(raw: Record<string, unknown>, key: string): boolean | undefined {
  const value = raw[key];
  return typeof value === "boolean" ? value : undefined;
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function clampFloat(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  return Math.min(max, Math.max(min, value));
}

/**
 * Normalize the raw `api.pluginConfig` payload.
 *
 * @param raw raw plugin config as provided by the host
 * @param resolvePath resolver that turns a plugin-relative path into an absolute one
 */
export function resolveConfig(
  raw: Record<string, unknown> | undefined,
  resolvePath: (input: string) => string,
): JerryMemoryConfig {
  const source = raw ?? {};
  const configuredDir = readString(source, "dataDir") ?? DEFAULT_CONFIG.dataDir;
  return {
    dataDir: resolvePath(configuredDir),
    maxResults: clampInt(readNumber(source, "maxResults"), DEFAULT_CONFIG.maxResults, 1, 100),
    minScore: clampFloat(readNumber(source, "minScore"), DEFAULT_CONFIG.minScore, 0, 1),
    autoRecall: readBoolean(source, "autoRecall") ?? DEFAULT_CONFIG.autoRecall,
    autoCapture: readBoolean(source, "autoCapture") ?? DEFAULT_CONFIG.autoCapture,
    maxRecordChars: clampInt(
      readNumber(source, "maxRecordChars"),
      DEFAULT_CONFIG.maxRecordChars,
      256,
      65_536,
    ),
  };
}
