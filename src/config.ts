/**
 * Plugin configuration. `PLUGIN_CONFIG_SCHEMA` is the single declaration of
 * the config JSON Schema; the manifest must match it (see `manifest.test.ts`).
 * This module also normalizes values and applies defaults so runtime code
 * never deals with `unknown`.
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
  /**
   * M6: use a model-backed extractor instead of the rule-based one.
   *
   * Off by default. Even when on, it only takes effect if the host has
   * actually supplied an extractor — the switch is a permission, not a
   * provider.
   */
  llmExtraction?: boolean;
  /**
   * M6: let a model resolve ambiguous review items instead of holding them.
   *
   * Off by default. The rule-based pipeline refuses to guess; this switch
   * allows a model to be asked, and only when one has been supplied.
   */
  entityDisambiguation?: boolean;
  /**
   * M6: allow semantic (vector) recall in addition to lexical recall.
   *
   * Off by default: it needs an embedding function, and upstream marks
   * vector search experimental for the same reason.
   */
  vectorSearch?: boolean;
};

/**
 * The JSON Schema for `api.pluginConfig`. Keep this in lockstep with the
 * manifest's `configSchema`: `src/manifest.test.ts` asserts they agree.
 *
 * Plain JSON Schema (not a TypeBox schema) — `src/index.ts` passes it through
 * `buildJsonPluginConfigSchema` unchanged.
 */
export const PLUGIN_CONFIG_SCHEMA = {
  type: "object" as const,
  additionalProperties: false as const,
  properties: {
    dataDir: {
      type: "string",
      description: "Directory that holds the memory store. Relative paths resolve against the plugin root.",
    },
    maxResults: {
      type: "integer",
      minimum: 1,
      maximum: 100,
      description: "Maximum number of hits returned by a single recall.",
    },
    minScore: {
      type: "number",
      minimum: 0,
      maximum: 1,
      description: "Minimum relevance score a hit must reach to be returned.",
    },
    autoRecall: {
      type: "boolean",
      description: "Let the host pull candidate memories into a turn automatically.",
    },
    autoCapture: {
      type: "boolean",
      description: "Let the host ask the agent to persist durable context before compaction.",
    },
    maxRecordChars: {
      type: "integer",
      minimum: 256,
      maximum: 65536,
      description: "Maximum length of a single stored memory record.",
    },
    llmExtraction: {
      type: "boolean",
      description: "M6: allow a model-backed extractor. Off by default; only takes effect when the host supplies one.",
    },
    entityDisambiguation: {
      type: "boolean",
      description: "M6: allow a model to resolve ambiguous review items. Off by default; only takes effect when the host supplies one.",
    },
    vectorSearch: {
      type: "boolean",
      description: "M6: allow semantic recall in addition to lexical recall. Off by default; only takes effect when the host supplies an embedding function.",
    },
  },
};

export const DEFAULT_CONFIG: JerryMemoryConfig = {
  dataDir: "./data",
  maxResults: 8,
  minScore: 0.05,
  autoRecall: true,
  autoCapture: true,
  maxRecordChars: 8_000,
  // The M6 enhancements are opt-in. A switch that is on but has no
  // implementation behind it changes nothing, which is exactly the intended
  // behaviour: the plugin never reaches for a model on its own.
  llmExtraction: false,
  entityDisambiguation: false,
  vectorSearch: false,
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
    llmExtraction: readBoolean(source, "llmExtraction") ?? DEFAULT_CONFIG.llmExtraction,
    entityDisambiguation:
      readBoolean(source, "entityDisambiguation") ?? DEFAULT_CONFIG.entityDisambiguation,
    vectorSearch: readBoolean(source, "vectorSearch") ?? DEFAULT_CONFIG.vectorSearch,
  };
}
