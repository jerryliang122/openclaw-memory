import type { DiaryEntry } from "../model/types.js";
import type { DiaryMatch } from "../store/repositories.js";
import { localDate } from "../util/id.js";
import { scoreText } from "../util/text.js";

/**
 * 事实召回用线性加权（ADR-003），是为了**不让老事实失忆**——乘积会让任一因子归零，
 * 11 个月前的事实就永远召不回来了。
 * 日记**刻意相反**：它就是要会淡出，所以用 30 天半衰期的**乘性**遗忘曲线。
 * 另外，显式按日期范围浏览（`memory_diary_read` 的 dateFrom/dateTo）**完全不受这条曲线影响**
 * ——点名要某天，那天就得拿得到。曲线只管语义检索。
 *
 * In English: fact recall (score.ts) is a weighted *sum*, precisely so an old
 * fact never decays to zero. The diary is deliberately the opposite: a
 * *product* with a 30-day half-life, because a diary is supposed to fade.
 * Explicit date-range browsing is never scored by this curve — the curve only
 * governs semantic search.
 *
 * There is deliberately no `minScore` cutoff here. An explicitly searched-for
 * entry stays in the result set even when it is very old: forgetting shows up
 * in the ordering (and in the default limit), never in "not found".
 */

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DEFAULT_HALF_LIFE_DAYS = 30;

/** Tuning knobs for {@link scoreDiaryEntries}. */
export type DiaryScoreOptions = {
  /** 半衰期（天）。默认 30。 */
  halfLifeDays?: number;
  /** 参考日期 `YYYY-MM-DD`。默认本机今天。 */
  today?: string;
  /**
   * The query the entries were matched against.
   *
   * Required: the relevance factor is computed from it, and it has to be an
   * **absolute** measure for the multiplication with the decay to mean
   * anything. See {@link scoreDiaryEntries}.
   */
  query: string;
};

/** One scored diary entry, with the two factors kept apart on purpose. */
export type ScoredDiaryEntry = {
  entry: DiaryEntry;
  /** The final score, higher is better. */
  score: number;
  /** Absolute relevance: the share of the query's tokens the entry contains. */
  relevance: number;
  /** 遗忘曲线的衰减因子，0..1。 */
  recency: number;
  /** Raw BM25 from the index; breaks ties between equally scored entries. */
  bm25: number;
};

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
 * Parse a `YYYY-MM-DD` local date into a UTC-anchored millisecond value.
 *
 * Both the reference date and the entry date go through the same UTC anchor,
 * so their difference is an exact whole number of days across month, year and
 * leap-day boundaries, with no timezone or DST drift.
 */
function parseDateMs(date: string | undefined): number | null {
  if (typeof date !== "string") {
    return null;
  }
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!parts?.[1] || !parts[2] || !parts[3]) {
    return null;
  }
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const ms = Date.UTC(year, month - 1, day);
  // Date.UTC rolls impossible dates (e.g. 2026-02-31) forward; reject them.
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return ms;
}

/**
 * Scores diary lexical matches against their entries, following the
 * multiplicative forgetting curve:
 *
 * ```
 * score = relevance * 0.5 ^ (ageDays / halfLifeDays)
 * ```
 *
 * `ageDays` comes from the entry's `date` — the diary's semantic time is a
 * calendar day, not its `createdAt` timestamp. A future date has negative
 * age and is clamped to 0, i.e. a recency factor of 1.
 *
 * Matches whose entry cannot be resolved through `entries` are dropped
 * silently, the same way `scoreAtoms` drops unresolved atoms. There is no
 * `minScore` threshold: old hits are returned, just ordered last.
 *
 * **Why relevance is absolute, not set-relative.**
 *
 * The fact scorer normalizes BM25 across the result set, so the worst match
 * in the set scores 0 and the best scores 1. That is fine for a weighted
 * *sum*. It is wrong for a *product*: a set-relative relevance would pin the
 * weakest text match at 0 forever, and the forgetting curve — whose whole
 * job is to let a fresh, weaker match climb over a stale, exact one — could
 * never move it. The curve would be decorative for exactly the entries it
 * exists to rescue.
 *
 * So the diary uses an **absolute** relevance: the share of the query's
 * distinct tokens that appear in the entry's text (`scoreText`). It is the
 * same measure the in-memory backend uses to decide what matches, so both
 * backends score an entry identically. BM25 keeps its real job — deciding
 * *which* entries are candidates, through the index — and breaks ties here.
 */
export function scoreDiaryEntries(
  matches: DiaryMatch[],
  entries: Map<string, DiaryEntry>,
  options: DiaryScoreOptions,
): ScoredDiaryEntry[] {
  if (matches.length === 0) {
    return [];
  }

  // Keep the best (lowest/most negative) BM25 per entry in case the index
  // hands back one entry more than once.
  const bestByEntry = new Map<string, number>();
  for (const match of matches) {
    if (!entries.has(match.entryId)) {
      continue;
    }
    const previous = bestByEntry.get(match.entryId);
    if (previous === undefined || match.bm25 < previous) {
      bestByEntry.set(match.entryId, match.bm25);
    }
  }
  if (bestByEntry.size === 0) {
    return [];
  }

  // Reuse the fact scorer's normalization so both indexes speak the same
  // "best match is 1, worst is 0" scale.
  const todayMs = parseDateMs(options.today) ?? parseDateMs(localDate());
  const halfLifeDays = options.halfLifeDays ?? DEFAULT_HALF_LIFE_DAYS;
  const decayEnabled = Number.isFinite(halfLifeDays) && halfLifeDays > 0;

  const scored: ScoredDiaryEntry[] = [];
  for (const [entryId, bm25] of bestByEntry) {
    const entry = entries.get(entryId);
    if (!entry) {
      continue;
    }

    // Absolute relevance: the share of the query's tokens the entry contains.
    const relevance = clamp01(scoreText(options.query, entry.text));
    const entryMs = parseDateMs(entry.date);
    const ageDays =
      todayMs !== null && entryMs !== null
        ? Math.max(0, (todayMs - entryMs) / MS_PER_DAY)
        : 0;
    const recency = decayEnabled
      ? clamp01(Math.pow(0.5, ageDays / halfLifeDays))
      : 1;

    scored.push({
      entry,
      relevance,
      recency,
      score: relevance * recency,
      bm25,
    });
  }

  // Same score: the better text match wins, and the id breaks the rest, so
  // the order is stable across runs and across backends.
  scored.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    if (a.bm25 !== b.bm25) {
      return a.bm25 - b.bm25;
    }
    return a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0;
  });
  return scored;
}
