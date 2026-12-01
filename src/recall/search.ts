import type { AtomCard } from "../model/types.js";
import type { MemoryBackend } from "../store/repositories.js";
import { pathOf } from "../store/tree.js";
import { scoreAtoms, type ScoreMatch } from "./score.js";
import { vectorCandidates, type EmbedText, type VectorIndex } from "./vector.js";

/**
 * The recall pipeline: lexical matches -> scored atoms -> hits with a tree path.
 *
 * Search is deliberately split in three stages (match, score, decorate) so each
 * one can be reasoned about and tested on its own. Agent isolation and project
 * scoping are *not* re-implemented here: `matchAtoms` already enforces them
 * inside the store, and only active atoms are in the lexical index.
 */

/** Options for {@link searchAtoms}. */
export type SearchOptions = {
  agentId: string;
  query: string;
  /** Maximum number of hits returned. Defaults to 8. */
  maxResults?: number;
  /** Hits scoring below this are dropped. Defaults to 0, i.e. no cut. */
  minScore?: number;
  /** When set, only atoms carrying at least one of these keys may match. */
  projectKeys?: string[];
  /** The reference time for the recency decay. Defaults to now. */
  now?: string;
  /** Half-life of the recency decay, in days. Defaults to 30. */
  halfLifeDays?: number;
  /**
   * Semantic recall, when the host supplies an embedding function and index.
   *
   * Absent by default: the plugin is lexical-only until an operator turns
   * vector search on *and* an implementation is registered.
   */
  semantic?: { embed: EmbedText; index: VectorIndex; limit: number };
};

/** One recall hit: the fact, its score, and where it hangs in the tree. */
export type SearchHit = {
  atom: AtomCard;
  score: number;
  /** The tree path of the fact, e.g. ["订餐厅", "忌口", "jerry 不吃辣"]. */
  path: string[];
};

/** The result of a search. */
export type SearchOutcome = {
  /** The hits, best first, capped at `maxResults`. */
  hits: SearchHit[];
  /** How many hits qualified, before the `maxResults` cut. */
  total: number;
};

const DEFAULT_MAX_RESULTS = 8;

/**
 * Search the agent's memories.
 *
 * The path of a hit is resolved lazily and only for the hits that are actually
 * returned, so a large result set does not pay for paths nobody will read.
 */
export async function searchAtoms(
  backend: MemoryBackend,
  options: SearchOptions,
): Promise<SearchOutcome> {
  const lexical = await backend.atoms.matchAtoms(options.agentId, options.query, {
    projectKeys: options.projectKeys,
  });

  // Semantic hits join the lexical ones. Their relevance comes from their
  // rank in the vector result, using the same shape upstream uses for an FTS
  // rank: the best candidate scores 1, the next 0.5, and it decays from there.
  const semanticIds = options.semantic
    ? await vectorCandidates(options.query, options.semantic)
    : [];
  const semanticOnly = semanticIds.filter((id) => !lexical.some((match) => match.atomId === id));

  const matches: ScoreMatch[] = [
    ...lexical,
    ...semanticOnly.map((atomId, rank) => ({
      atomId,
      bm25: 0,
      relevance: 1 / (1 + rank),
    })),
  ];

  if (matches.length === 0) {
    return { hits: [], total: 0 };
  }

  const atoms = new Map<string, AtomCard>();
  for (const match of matches) {
    if (atoms.has(match.atomId)) continue;
    const atom = await backend.atoms.getAtom(options.agentId, match.atomId);
    if (atom) {
      atoms.set(atom.id, atom);
    }
  }

  const scored = scoreAtoms(matches, atoms, {
    halfLifeDays: options.halfLifeDays,
    now: options.now,
  });

  const minScore = options.minScore ?? 0;
  const qualified = scored.filter((hit) => hit.score >= minScore);

  const maxResults = options.maxResults ?? DEFAULT_MAX_RESULTS;
  const picked = maxResults >= 0 ? qualified.slice(0, maxResults) : [];

  const hits: SearchHit[] = [];
  for (const hit of picked) {
    const path = await pathOf(backend, { agentId: options.agentId }, hit.atom.id);
    // A fact the tree cannot place is still a fact: fall back to its own text
    // rather than handing the model a hit with no location.
    hits.push({
      atom: hit.atom,
      score: hit.score,
      path: path.length > 0 ? path : [hit.atom.text],
    });
  }

  return { hits, total: qualified.length };
}
