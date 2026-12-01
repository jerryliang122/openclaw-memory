import type { AtomCard } from "../model/types.js";
import type { LexicalMatch } from "../store/repositories.js";

/**
 * Scoring layer of the recall pipeline.
 *
 * The final score is a **weighted sum** of three factors, each on 0..1:
 *
 * ```
 * score = w_relevance * relevance
 *       + w_importance * importance
 *       + w_recency * recency
 * ```
 *
 * - `relevance` comes from the raw BM25 values of the lexical matches,
 *   normalized onto 0..1 relative to the result set (see `normalizeBm25`).
 * - `recency` is an exponential decay over the atom's age.
 * - `importance` is the atom's own 0..1 field.
 *
 * The sum — not a product — is the point. A product lets any single factor
 * annihilate the score: with a 30-day half-life, a fact from eleven months
 * ago scores `0.0004`, falls under any sane `minScore`, and is simply never
 * recalled. A long-term memory that forgets old facts because they are old
 * is not a long-term memory.
 *
 * This mirrors upstream octop-memory's reranker
 * (`octop_memory/pipeline/recall/rerank.py`), which sums five factors with
 * weights `(0.40, 0.20, 0.15, 0.15, 0.10)`. We have no `confidence` field on
 * `AtomCard`, and every hit we score is an atom (upstream's `layer_prior` is
 * therefore the constant 1.0 and drops out of a sum), so the three applicable
 * upstream factors are re-normalized to sum to 1. See ADR-003.
 */

/** The weights of the three scoring factors. They must sum to 1. */
export type ScoreWeights = {
  relevance: number;
  importance: number;
  recency: number;
};

/**
 * Default weights.
 *
 * Upstream's three applicable factors, re-normalized to sum to 1:
 * bm25 `0.40/0.75`, importance `0.20/0.75`, recency `0.15/0.75`.
 */
export const DEFAULT_SCORE_WEIGHTS: ScoreWeights = Object.freeze({
  relevance: 0.53,
  importance: 0.27,
  recency: 0.2,
});

/** Tuning knobs for {@link scoreAtoms}. */
export type ScoreOptions = {
  /** Half-life of the recency decay, in days. Defaults to 30. */
  halfLifeDays?: number;
  /** The reference time. Defaults to now. */
  now?: string;
  /** Override the factor weights. Defaults to {@link DEFAULT_SCORE_WEIGHTS}. */
  weights?: ScoreWeights;
};

/** One scored atom, with its components kept apart on purpose. */
export type ScoredAtom = {
  atom: AtomCard;
  /** The final score, higher is better. */
  score: number;
  /** The three components, kept for debugging and for the tests. */
  relevance: number;
  recency: number;
  importance: number;
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DEFAULT_HALF_LIFE_DAYS = 30;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  if (value < 0) {
    return 0;
  }
  if (value > 1) {
    return 1;
  }
  return value;
}

/**
 * Normalizes raw SQLite BM25 values onto 0..1, best match first.
 *
 * SQLite's `bm25()` is negative and *more negative means a better match*. The
 * mapping is linear across the current result set:
 *
 * ```text
 * relevance = (max - bm25) / (max - min)   when max > min
 * relevance = 1                            when max === min
 * ```
 *
 * where `min` is the best (most negative) and `max` the worst (closest to zero)
 * value of the set. So the best match gets 1, the worst gets 0, and a set of
 * one match — or of equally-scored matches — gets 1 for every member.
 */
function normalizeBm25(sortedValues: number[]): (bm25: number) => number {
  const min = sortedValues[0] ?? 0;
  const max = sortedValues[sortedValues.length - 1] ?? 0;
  const span = max - min;
  if (!(span > 0)) {
    return () => 1;
  }
  return (bm25: number) => clamp01((max - bm25) / span);
}

function parseTime(iso: string | undefined): number | null {
  if (typeof iso !== "string") {
    return null;
  }
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Scores the lexical matches against their atoms.
 *
 * Matches whose atom cannot be resolved through `atoms` are dropped silently —
 * the index and the atom table can disagree for one statement's duration, and a
 * hit we cannot render is not a hit.
 */
export function scoreAtoms(
  matches: LexicalMatch[],
  atoms: Map<string, AtomCard>,
  options?: ScoreOptions,
): ScoredAtom[] {
  if (matches.length === 0) {
    return [];
  }

  // Keep the best (lowest/most negative) BM25 per atom in case an atom appears
  // more than once in the match list.
  const bestByAtom = new Map<string, number>();
  for (const match of matches) {
    if (!atoms.has(match.atomId)) {
      continue;
    }
    const previous = bestByAtom.get(match.atomId);
    if (previous === undefined || match.bm25 < previous) {
      bestByAtom.set(match.atomId, match.bm25);
    }
  }
  if (bestByAtom.size === 0) {
    return [];
  }

  const values = [...bestByAtom.values()].sort((a, b) => a - b);
  const relevanceOf = normalizeBm25(values);

  const nowMs = parseTime(options?.now) ?? Date.now();
  const halfLifeDays = options?.halfLifeDays ?? DEFAULT_HALF_LIFE_DAYS;
  const decayEnabled = Number.isFinite(halfLifeDays) && halfLifeDays > 0;
  const weights = options?.weights ?? DEFAULT_SCORE_WEIGHTS;

  const scored: ScoredAtom[] = [];
  for (const [atomId, bm25] of bestByAtom) {
    const atom = atoms.get(atomId);
    if (!atom) {
      continue;
    }

    const relevance = relevanceOf(bm25);

    const updatedMs = parseTime(atom.updatedAt) ?? nowMs;
    const ageDays = Math.max(0, (nowMs - updatedMs) / MS_PER_DAY);
    const recency = decayEnabled
      ? clamp01(Math.pow(0.5, ageDays / halfLifeDays))
      : 1;

    const importance = clamp01(atom.importance);
    scored.push({
      atom,
      relevance,
      recency,
      importance,
      score:
        weights.relevance * relevance +
        weights.importance * importance +
        weights.recency * recency,
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return a.atom.id < b.atom.id ? -1 : a.atom.id > b.atom.id ? 1 : 0;
  });
  return scored;
}
