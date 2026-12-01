import type { AtomCard } from "../model/types.js";
import type { LexicalMatch } from "../store/repositories.js";

/**
 * Scoring layer of the recall pipeline.
 *
 * The final score is `relevance x recencyDecay x importance`:
 * - `relevance` comes from the raw BM25 values of the lexical matches,
 *   normalized onto 0..1 relative to the result set (see `normalizeBm25`).
 * - `recencyDecay` is an exponential decay over the atom's age.
 * - `importance` is the atom's own 0..1 field.
 *
 * Multiplication (not addition) is deliberate: a fact that is irrelevant,
 * stale, or unimportant on any single axis is pushed down hard, and each
 * component stays inspectable for debugging and for tests.
 */

/** Tuning knobs for {@link scoreAtoms}. */
export type ScoreOptions = {
  /** Half-life of the recency decay, in days. Defaults to 30. */
  halfLifeDays?: number;
  /** The reference time. Defaults to now. */
  now?: string;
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
      score: relevance * recency * importance,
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
