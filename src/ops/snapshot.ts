import type {
  AtomCard,
  DiaryEntry,
  Episode,
  EntityPage,
  JournalEntry,
  RawEvent,
} from "../model/types.js";
import type { MemoryBackend } from "../store/repositories.js";
import { ProvenanceRejectionError } from "../store/provenance.js";
import { nowIso } from "../util/id.js";

/**
 * Export and import of a whole agent's memory.
 *
 * A snapshot is a plain JSON document with a version number. It is the unit
 * of backup, of migration between hosts, and of the "export then import is
 * equivalent" acceptance criterion for the production milestone.
 *
 * Two properties matter and both are enforced here:
 *
 * 1. **Import is idempotent.** Every record keeps its id, and the store
 *    writes with replace semantics, so importing the same snapshot twice
 *    leaves the store in the same state.
 * 2. **Import never launders untrusted content.** An atom or diary entry whose
 *    origin is `untrusted` is refused by the storage boundary; the import
 *    reports it as skipped instead of routing around the gate.
 *
 * The diary is a parallel surface to the fact tree, so it is its own segment:
 * entries are never folded into atoms or journal, and never projected onto the
 * tree. Snapshots written before the diary existed simply have no `diary`
 * segment; `parseSnapshot` treats that as an empty diary.
 */

/** The version of the snapshot format written by this build. */
export const SNAPSHOT_VERSION = 1;

/** A whole agent's memory, in one document. */
export type MemorySnapshot = {
  version: number;
  exportedAt: string;
  agentId: string;
  atoms: AtomCard[];
  episodes: Episode[];
  pages: EntityPage[];
  journal: JournalEntry[];
  events: RawEvent[];
  /** Parallel to the fact tree; absent in snapshots from before the diary. */
  diary: DiaryEntry[];
};

/** What an import actually wrote. */
export type ImportResult = {
  atoms: number;
  episodes: number;
  pages: number;
  journal: number;
  events: number;
  diary: number;
  /** Records refused by the provenance gate. */
  skipped: number;
};

/** Read one agent's whole memory into a snapshot. */
export async function exportSnapshot(
  backend: MemoryBackend,
  agentId: string,
): Promise<MemorySnapshot> {
  const [atoms, episodes, pages, journal, events, diary] = await Promise.all([
    backend.atoms.listAtoms(agentId),
    backend.episodes.list(agentId),
    backend.pages.list(agentId),
    backend.journal.list(agentId),
    backend.events.list(agentId),
    backend.diary.list(agentId),
  ]);

  return {
    version: SNAPSHOT_VERSION,
    exportedAt: nowIso(),
    agentId,
    atoms,
    episodes,
    pages,
    journal,
    events,
    diary,
  };
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Validate a parsed document as a snapshot.
 *
 * The check is structural, not deep: every record must be an object with the
 * id fields the store needs. A malformed snapshot is rejected before a single
 * row is written, so a bad file cannot leave the store half-imported.
 */
export function parseSnapshot(raw: unknown): MemorySnapshot {
  const record = asRecord(raw);
  if (!record) {
    throw new Error("snapshot is not an object");
  }
  const version = typeof record.version === "number" ? record.version : 0;
  if (version !== SNAPSHOT_VERSION) {
    throw new Error(`unsupported snapshot version ${version}, expected ${SNAPSHOT_VERSION}`);
  }
  const agentId = typeof record.agentId === "string" ? record.agentId : "";
  if (agentId.length === 0) {
    throw new Error("snapshot has no agentId");
  }

  const atoms = asArray(record.atoms);
  const episodes = asArray(record.episodes);
  const pages = asArray(record.pages);
  const journal = asArray(record.journal);
  const events = asArray(record.events);
  // Older version-1 snapshots predate the diary surface. A missing (or
  // non-array) `diary` segment is an empty diary, not a malformed document.
  const diary = asArray(record.diary);

  for (const [name, list] of [
    ["atoms", atoms],
    ["episodes", episodes],
    ["pages", pages],
    ["journal", journal],
    ["events", events],
    ["diary", diary],
  ] as const) {
    for (const item of list) {
      const entry = asRecord(item);
      if (!entry || typeof entry.id !== "string") {
        throw new Error(`snapshot ${name} contains a record without an id`);
      }
    }
  }

  return {
    version,
    exportedAt: typeof record.exportedAt === "string" ? record.exportedAt : nowIso(),
    agentId,
    atoms: atoms as AtomCard[],
    episodes: episodes as Episode[],
    pages: pages as EntityPage[],
    journal: journal as JournalEntry[],
    events: events as RawEvent[],
    diary: diary as DiaryEntry[],
  };
}

/**
 * Write a snapshot into the store.
 *
 * @param options.agentId import into a different agent than the one that
 *   produced the snapshot; the snapshot's own agent id is used by default
 */
export async function importSnapshot(
  backend: MemoryBackend,
  snapshot: MemorySnapshot,
  options?: { agentId?: string },
): Promise<ImportResult> {
  const agentId = options?.agentId ?? snapshot.agentId;
  const result: ImportResult = {
    atoms: 0,
    episodes: 0,
    pages: 0,
    journal: 0,
    events: 0,
    diary: 0,
    skipped: 0,
  };

  // Facts first: pages reference atoms, so a page must never land before
  // the facts it points at.
  for (const atom of snapshot.atoms) {
    const target: AtomCard = { ...atom, agentId };
    try {
      await backend.atoms.updateAtom(target);
      result.atoms += 1;
    } catch {
      // The provenance gate refuses untrusted content here. It is not an
      // error to skip it — it is the gate doing its job.
      result.skipped += 1;
    }
  }

  for (const episode of snapshot.episodes) {
    await backend.episodes.insert({ ...episode, agentId });
    result.episodes += 1;
  }

  for (const page of snapshot.pages) {
    await backend.pages.upsert({ ...page, agentId });
    result.pages += 1;
  }

  for (const entry of snapshot.journal) {
    await backend.journal.append({ ...entry, agentId });
    result.journal += 1;
  }

  for (const event of snapshot.events) {
    await backend.events.append({ ...event, agentId });
    result.events += 1;
  }

  // Diary entries are written last and as themselves: they are a story, not a
  // fact, and must never be routed through atoms or the promotion pipeline.
  // The repository applies the provenance gate per entry. A refusal is
  // reported through `skipped` so a single tainted record cannot leave a
  // restore half-finished without a trace; any other failure is a real error
  // and propagates instead of being silently counted as a skip.
  for (const entry of snapshot.diary) {
    const target: DiaryEntry = { ...entry, agentId };
    try {
      await backend.diary.insert(target);
      result.diary += 1;
    } catch (error) {
      if (!(error instanceof ProvenanceRejectionError)) throw error;
      result.skipped += 1;
    }
  }

  return result;
}
