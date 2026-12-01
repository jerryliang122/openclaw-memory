import type { JerryMemoryConfig } from "./config.js";
import type { Disambiguator } from "./pipeline/disambiguate.js";
import type { Extractor } from "./pipeline/extractors.js";
import type { EmbedText, VectorIndex } from "./recall/vector.js";

/**
 * The registration surface for the optional M6 enhancements.
 *
 * The plugin never reaches for a model on its own. A host integration — or a
 * future build of this plugin — registers an implementation here, and the
 * configuration decides whether it may be used.
 *
 * Two gates, both required:
 *
 * - the **switch** in the plugin config says the operator allows it;
 * - an **implementation** has actually been registered.
 *
 * A switch with nothing behind it changes nothing. That is deliberate: the
 * default configuration behaves exactly like the plugin before M6 existed.
 */

/** The implementations the host may supply. */
export type Enhancements = {
  /** Replaces the rule-based extractor. */
  extractor?: Extractor;
  /** Resolves review items the rule-based pipeline refuses to guess about. */
  disambiguator?: Disambiguator;
  /** Adds semantic recall on top of lexical recall. */
  vector?: { embed: EmbedText; index: VectorIndex };
};

let registered: Enhancements = {};

/**
 * Register the enhancement implementations.
 *
 * Passing `null` clears them, which is what a test or a host restart wants.
 */
export function configureEnhancements(next: Enhancements | null): void {
  registered = next ?? {};
}

/** The registered implementations, whatever the configuration says. */
export function registeredEnhancements(): Enhancements {
  return registered;
}

/**
 * The implementations that are both registered **and** allowed by the config.
 *
 * This is the only function the rest of the plugin should call: it is the one
 * place where "on" and "available" have to agree.
 */
export function activeEnhancements(config: JerryMemoryConfig): Enhancements {
  const active: Enhancements = {};
  if (config.llmExtraction === true && registered.extractor) {
    active.extractor = registered.extractor;
  }
  if (config.entityDisambiguation === true && registered.disambiguator) {
    active.disambiguator = registered.disambiguator;
  }
  if (config.vectorSearch === true && registered.vector) {
    active.vector = registered.vector;
  }
  return active;
}
