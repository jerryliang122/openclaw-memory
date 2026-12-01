import type { AtomCard, Episode } from "../model/types.js";
import { KIND_IMPORTANCE } from "./extract.js";
import type { MemoryBackend } from "../store/repositories.js";
import { regeneratePages } from "../store/tree.js";
import { createRecordId, createRevision, nowIso } from "../util/id.js";

/**
 * Consolidation — the tidying pass over what the agent already knows.
 *
 * The store is append-only by design: a fact is never mutated into a
 * different fact. But the *projection* and the *ordering* around it do need
 * maintenance, and this is where that happens:
 *
 * 1. **Pages are regenerated** from the active facts. The tree is a
 *    projection; rebuilding it must never lose a fact.
 * 2. **Stale tasks decay.** A task nobody touched for months should rank
 *    below one from yesterday — but we do not know whether it is done, so it
 *    is never deleted and never retired. Its importance is recomputed, not
 *    compounded.
 * 3. **Empty episodes are archived.** An episode whose facts are all gone is
 *    closed, not deleted.
 *
 * There is **no background timer**. Consolidation runs when the agent reads
 * or writes, which is the same trade-off upstream made: a personal assistant
 * on one machine does not need a resident dreaming process.
 */

/** Options for {@link consolidate}. */
export type ConsolidateOptions = {
  agentId: string;
  /** The reference time. Defaults to now. */
  now?: string;
  /** Days without a touch before a task's importance starts to decay. Defaults to 90. */
  staleTaskDays?: number;
  /** Half-life of the task decay, in days. Defaults to 30. */
  taskHalfLifeDays?: number;
  /** Days an episode may stay empty and open before it is archived. Defaults to 30. */
  archiveAfterDays?: number;
};

/** What one consolidation pass changed. */
export type ConsolidateResult = {
  /** Branch pages written. */
  pagesWritten: number;
  /** Tasks whose importance was recomputed. */
  tasksDecayed: number;
  /** Episodes moved to `archived`. */
  episodesArchived: number;
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DEFAULT_STALE_TASK_DAYS = 90;
const DEFAULT_TASK_HALF_LIFE_DAYS = 30;
const DEFAULT_ARCHIVE_AFTER_DAYS = 30;

/** The floor a decayed task's importance never falls below. */
const MIN_DECAYED_IMPORTANCE = 0.1;

function parseTime(iso: string | undefined): number | null {
  if (typeof iso !== "string") return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * The importance a task should carry given its age.
 *
 * The value is computed from the fact's age and kind alone — never from its
 * current importance. That is what makes the pass idempotent: running it
 * twice produces the same number instead of halving the importance twice.
 */
export function decayedTaskImportance(atom: AtomCard, nowMs: number, halfLifeDays: number): number {
  const base = KIND_IMPORTANCE[atom.kind];
  const createdMs = parseTime(atom.createdAt) ?? nowMs;
  const ageDays = Math.max(0, (nowMs - createdMs) / MS_PER_DAY);
  const factor = Math.pow(0.5, ageDays / Math.max(1, halfLifeDays));
  const value = base * factor;
  return Math.max(MIN_DECAYED_IMPORTANCE, Number(value.toFixed(2)));
}

/** Whether an episode still has any active fact hanging under it. */
async function episodeHasActiveFacts(
  backend: MemoryBackend,
  episode: Episode,
  activeAtomIds: Set<string>,
): Promise<boolean> {
  const pages = await backend.pages.list(episode.agentId, { episodeId: episode.id });
  for (const page of pages) {
    if (page.atomIds.some((id) => activeAtomIds.has(id))) {
      return true;
    }
  }

  // Facts may also belong to the episode through its project keys without a
  // page claiming them yet.
  if (episode.projectKeys.length > 0) {
    const atoms = await backend.atoms.listAtoms(episode.agentId, { status: "active" });
    const hasKeyed = atoms.some((atom) =>
      atom.projectKeys.some((key) => episode.projectKeys.includes(key)),
    );
    if (hasKeyed) {
      return true;
    }
  }

  return false;
}

/**
 * Run one consolidation pass.
 *
 * The pass is idempotent: two runs with the same reference time leave the
 * store in the same state and report the same counts.
 */
export async function consolidate(
  backend: MemoryBackend,
  options: ConsolidateOptions,
): Promise<ConsolidateResult> {
  const now = options.now ?? nowIso();
  const nowMs = parseTime(now) ?? Date.now();
  const staleTaskDays = options.staleTaskDays ?? DEFAULT_STALE_TASK_DAYS;
  const halfLifeDays = options.taskHalfLifeDays ?? DEFAULT_TASK_HALF_LIFE_DAYS;
  const archiveAfterDays = options.archiveAfterDays ?? DEFAULT_ARCHIVE_AFTER_DAYS;

  const result: ConsolidateResult = {
    pagesWritten: 0,
    tasksDecayed: 0,
    episodesArchived: 0,
  };

  // 1. The projection is rebuilt from the facts.
  result.pagesWritten = await regeneratePages(backend, options.agentId);

  // 2. Stale tasks lose importance, but they are never deleted: whether a
  //    task is done is not something the store can know.
  const activeAtoms = await backend.atoms.listAtoms(options.agentId, { status: "active" });
  for (const atom of activeAtoms) {
    if (atom.kind !== "Task") continue;
    const updatedMs = parseTime(atom.updatedAt) ?? nowMs;
    const ageDays = (nowMs - updatedMs) / MS_PER_DAY;
    if (ageDays < staleTaskDays) continue;

    const importance = decayedTaskImportance(atom, nowMs, halfLifeDays);
    if (Math.abs(importance - atom.importance) < 1e-9) continue;

    await backend.atoms.updateAtom({
      ...atom,
      importance,
      // The fact itself did not change, so the revision does not either: a
      // stale read of this fact is still valid.
      revision: atom.revision,
    });
    result.tasksDecayed += 1;
  }

  // 3. Episodes whose facts are gone are archived. Archiving is not deletion:
  //    the episode and its history stay queryable.
  const activeAtomIds = new Set(activeAtoms.map((atom) => atom.id));
  const episodes = await backend.episodes.list(options.agentId, { state: "open" });
  for (const episode of episodes) {
    if (await episodeHasActiveFacts(backend, episode, activeAtomIds)) continue;

    const updatedMs = parseTime(episode.updatedAt) ?? nowMs;
    const ageDays = (nowMs - updatedMs) / MS_PER_DAY;
    if (ageDays < archiveAfterDays) continue;

    await backend.episodes.update({ ...episode, state: "archived" });
    result.episodesArchived += 1;
  }

  // 4. The pass is auditable.
  await backend.journal.append({
    id: createRecordId(),
    agentId: options.agentId,
    action: "page_regen",
    subjectId: options.agentId,
    detail:
      `consolidated agent ${options.agentId}: ${result.pagesWritten} pages, ` +
      `${result.tasksDecayed} tasks decayed, ${result.episodesArchived} episodes archived`,
    createdAt: now,
  });

  return result;
}

/**
 * The throttle for the "consolidate on read/write" trigger.
 *
 * Without it, every recall would rewrite the projection. The window is short
 * enough that a busy session still consolidates regularly, and long enough
 * that a burst of calls does not.
 */
const THROTTLE_WINDOW_MS = 5 * 60 * 1000;

const lastRun = new Map<string, number>();

/**
 * Consolidate only if this agent has not been consolidated recently.
 *
 * Returns the result, or `null` when the pass was skipped.
 */
export async function maybeConsolidate(
  backend: MemoryBackend,
  options: ConsolidateOptions & { throttleMs?: number },
): Promise<ConsolidateResult | null> {
  const window = options.throttleMs ?? THROTTLE_WINDOW_MS;
  const previous = lastRun.get(options.agentId);
  if (previous !== undefined && Date.now() - previous < window) {
    return null;
  }
  lastRun.set(options.agentId, Date.now());
  return consolidate(backend, options);
}

/** Forget the throttle state. Used by the tests. */
export function resetConsolidationThrottle(): void {
  lastRun.clear();
}
