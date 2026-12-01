import { mkdirSync } from "node:fs";
import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  AtomCard,
  AtomStatus,
  Candidate,
  CandidateState,
  DiaryEntry,
  Episode,
  EntityPage,
  FactKind,
  JournalAction,
  JournalEntry,
  MemoryOrigin,
  RawEvent,
} from "../model/types.js";
import { tokenize } from "../util/text.js";
import type {
  AtomListOptions,
  AtomRepository,
  DiaryListOptions,
  DiaryMatch,
  DiaryRepository,
  EpisodeRepository,
  EventListOptions,
  EventRepository,
  JournalRepository,
  LexicalMatch,
  MemoryBackend,
  PageRepository,
} from "./repositories.js";
import { SqliteDatabase, type SqlRow, type SqlValue } from "./sqlite-db.js";
import { assertPersistable } from "./provenance.js";

// ---------------------------------------------------------------------------
// Column lists shared by insert / replay statements.
// ---------------------------------------------------------------------------

const EVENT_COLS =
  "(id, agentId, sessionKey, threadId, role, text, turnRef, createdAt)";
const EVENT_VALUES = "(?, ?, ?, ?, ?, ?, ?, ?)";
const CANDIDATE_COLS =
  "(id, agentId, text, kind, evidence, aliases, triggers, importance, origin, state, createdAt)";
const CANDIDATE_VALUES = "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
const ATOM_COLS =
  "(id, agentId, text, kind, origin, importance, aliases, triggers, projectKeys, status, supersedes, supersededBy, evidence, revision, createdAt, updatedAt)";
const ATOM_VALUES = "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
const EPISODE_COLS =
  "(id, agentId, title, summary, threadId, state, projectKeys, createdAt, updatedAt)";
const EPISODE_VALUES = "(?, ?, ?, ?, ?, ?, ?, ?, ?)";
const PAGE_COLS =
  "(id, agentId, key, title, summary, episodeId, atomIds, version, generatedAt)";
const PAGE_VALUES = "(?, ?, ?, ?, ?, ?, ?, ?, ?)";
const JOURNAL_COLS = "(id, agentId, action, subjectId, detail, createdAt)";
const JOURNAL_VALUES = "(?, ?, ?, ?, ?, ?)";
const DIARY_COLS =
  "(id, agentId, date, text, origin, source, evidence, createdAt, updatedAt)";
const DIARY_VALUES = "(?, ?, ?, ?, ?, ?, ?, ?, ?)";

// ---------------------------------------------------------------------------
// Row <-> domain conversion helpers.
// ---------------------------------------------------------------------------

function asString(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

function asNumber(value: unknown): number {
  return value === null || value === undefined ? 0 : Number(value);
}

function asOptionalString(value: unknown): string | undefined {
  return value === null || value === undefined ? undefined : String(value);
}

function asOptionalNumber(value: unknown): number | undefined {
  return value === null || value === undefined ? undefined : Number(value);
}

function nullable(value: string | number | undefined): string | number | null {
  return value === undefined ? null : value;
}

function encodeArray(values: string[]): string {
  return JSON.stringify(values);
}

function encodeOptionalArray(values: string[] | undefined): string | null {
  return values === undefined ? null : JSON.stringify(values);
}

function decodeArray(value: unknown): string[] {
  if (typeof value !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function decodeOptionalArray(value: unknown): string[] | undefined {
  return value === null || value === undefined ? undefined : decodeArray(value);
}

function toRawEvent(row: SqlRow): RawEvent {
  const event: RawEvent = {
    id: asString(row.id),
    agentId: asString(row.agentId),
    sessionKey: asString(row.sessionKey),
    role: asString(row.role) === "assistant" ? "assistant" : "user",
    text: asString(row.text),
    createdAt: asString(row.createdAt),
  };
  const threadId = asOptionalString(row.threadId);
  const turnRef = asOptionalString(row.turnRef);
  if (threadId !== undefined) event.threadId = threadId;
  if (turnRef !== undefined) event.turnRef = turnRef;
  return event;
}

function toCandidate(row: SqlRow): Candidate {
  const candidate: Candidate = {
    id: asString(row.id),
    agentId: asString(row.agentId),
    text: asString(row.text),
    kind: asString(row.kind) as FactKind,
    evidence: decodeArray(row.evidence),
    origin: asString(row.origin) as MemoryOrigin,
    state: asString(row.state) as CandidateState,
    createdAt: asString(row.createdAt),
  };
  const aliases = decodeOptionalArray(row.aliases);
  const triggers = decodeOptionalArray(row.triggers);
  const importance = asOptionalNumber(row.importance);
  if (aliases !== undefined) candidate.aliases = aliases;
  if (triggers !== undefined) candidate.triggers = triggers;
  if (importance !== undefined) candidate.importance = importance;
  return candidate;
}

function toAtom(row: SqlRow): AtomCard {
  const atom: AtomCard = {
    id: asString(row.id),
    agentId: asString(row.agentId),
    text: asString(row.text),
    kind: asString(row.kind) as FactKind,
    origin: asString(row.origin) as MemoryOrigin,
    importance: asNumber(row.importance),
    aliases: decodeArray(row.aliases),
    triggers: decodeArray(row.triggers),
    projectKeys: decodeArray(row.projectKeys),
    status: asString(row.status) as AtomStatus,
    evidence: decodeArray(row.evidence),
    revision: asString(row.revision),
    createdAt: asString(row.createdAt),
    updatedAt: asString(row.updatedAt),
  };
  const supersedes = asOptionalString(row.supersedes);
  const supersededBy = asOptionalString(row.supersededBy);
  if (supersedes !== undefined) atom.supersedes = supersedes;
  if (supersededBy !== undefined) atom.supersededBy = supersededBy;
  return atom;
}

function toEpisode(row: SqlRow): Episode {
  const episode: Episode = {
    id: asString(row.id),
    agentId: asString(row.agentId),
    title: asString(row.title),
    state: asString(row.state) as Episode["state"],
    projectKeys: decodeArray(row.projectKeys),
    createdAt: asString(row.createdAt),
    updatedAt: asString(row.updatedAt),
  };
  const summary = asOptionalString(row.summary);
  const threadId = asOptionalString(row.threadId);
  if (summary !== undefined) episode.summary = summary;
  if (threadId !== undefined) episode.threadId = threadId;
  return episode;
}

function toPage(row: SqlRow): EntityPage {
  const page: EntityPage = {
    id: asString(row.id),
    agentId: asString(row.agentId),
    key: asString(row.key),
    title: asString(row.title),
    atomIds: decodeArray(row.atomIds),
    version: asNumber(row.version),
    generatedAt: asString(row.generatedAt),
  };
  const summary = asOptionalString(row.summary);
  const episodeId = asOptionalString(row.episodeId);
  if (summary !== undefined) page.summary = summary;
  if (episodeId !== undefined) page.episodeId = episodeId;
  return page;
}

function toJournalEntry(row: SqlRow): JournalEntry {
  const entry: JournalEntry = {
    id: asString(row.id),
    agentId: asString(row.agentId),
    action: asString(row.action) as JournalAction,
    subjectId: asString(row.subjectId),
    createdAt: asString(row.createdAt),
  };
  const detail = asOptionalString(row.detail);
  if (detail !== undefined) entry.detail = detail;
  return entry;
}

function eventValues(event: RawEvent): SqlValue[] {
  return [
    event.id,
    event.agentId,
    event.sessionKey,
    nullable(event.threadId),
    event.role,
    event.text,
    nullable(event.turnRef),
    event.createdAt,
  ];
}

function candidateValues(candidate: Candidate): SqlValue[] {
  return [
    candidate.id,
    candidate.agentId,
    candidate.text,
    candidate.kind,
    encodeArray(candidate.evidence),
    encodeOptionalArray(candidate.aliases),
    encodeOptionalArray(candidate.triggers),
    nullable(candidate.importance),
    candidate.origin,
    candidate.state,
    candidate.createdAt,
  ];
}

function atomValues(atom: AtomCard): SqlValue[] {
  return [
    atom.id,
    atom.agentId,
    atom.text,
    atom.kind,
    atom.origin,
    atom.importance,
    encodeArray(atom.aliases),
    encodeArray(atom.triggers),
    encodeArray(atom.projectKeys),
    atom.status,
    nullable(atom.supersedes),
    nullable(atom.supersededBy),
    encodeArray(atom.evidence),
    atom.revision,
    atom.createdAt,
    atom.updatedAt,
  ];
}

function episodeValues(episode: Episode): SqlValue[] {
  return [
    episode.id,
    episode.agentId,
    episode.title,
    nullable(episode.summary),
    nullable(episode.threadId),
    episode.state,
    encodeArray(episode.projectKeys),
    episode.createdAt,
    episode.updatedAt,
  ];
}

function pageValues(page: EntityPage): SqlValue[] {
  return [
    page.id,
    page.agentId,
    page.key,
    page.title,
    nullable(page.summary),
    nullable(page.episodeId),
    encodeArray(page.atomIds),
    page.version,
    page.generatedAt,
  ];
}

function journalValues(entry: JournalEntry): SqlValue[] {
  return [
    entry.id,
    entry.agentId,
    entry.action,
    entry.subjectId,
    nullable(entry.detail),
    entry.createdAt,
  ];
}

function toDiaryEntry(row: SqlRow): DiaryEntry {
  return {
    id: asString(row.id),
    agentId: asString(row.agentId),
    date: asString(row.date),
    text: asString(row.text),
    origin: asString(row.origin) as MemoryOrigin,
    source: asString(row.source) as DiaryEntry["source"],
    evidence: decodeArray(row.evidence),
    createdAt: asString(row.createdAt),
    updatedAt: asString(row.updatedAt),
  };
}

function diaryValues(entry: DiaryEntry): SqlValue[] {
  return [
    entry.id,
    entry.agentId,
    entry.date,
    entry.text,
    entry.origin,
    entry.source,
    encodeArray(entry.evidence),
    entry.createdAt,
    entry.updatedAt,
  ];
}

/** Pre-tokenized search blob for the diary index: shared tokenizer over the text. */
function diarySearchBlob(entry: DiaryEntry): string {
  return tokenize(entry.text).join(" ");
}

/** Pre-tokenized search blob: shared tokenizer over text + aliases + triggers. */
function atomSearchBlob(atom: AtomCard): string {
  const source = `${atom.text} ${atom.aliases.join(" ")} ${atom.triggers.join(" ")}`;
  return tokenize(source).join(" ");
}

/** Validate a JSONL line before replaying it, tolerating malformed input. */
function parseMirrorEvent(value: unknown): RawEvent | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.id !== "string" ||
    typeof row.agentId !== "string" ||
    typeof row.sessionKey !== "string" ||
    typeof row.text !== "string" ||
    typeof row.createdAt !== "string" ||
    (row.role !== "user" && row.role !== "assistant")
  ) {
    return null;
  }
  const event: RawEvent = {
    id: row.id,
    agentId: row.agentId,
    sessionKey: row.sessionKey,
    role: row.role,
    text: row.text,
    createdAt: row.createdAt,
  };
  if (typeof row.threadId === "string") event.threadId = row.threadId;
  if (typeof row.turnRef === "string") event.turnRef = row.turnRef;
  return event;
}

// ---------------------------------------------------------------------------
// Repositories.
// ---------------------------------------------------------------------------

class SqliteEventRepository implements EventRepository {
  private readonly db: SqliteDatabase;
  private readonly mirrorPath: string;

  constructor(db: SqliteDatabase, mirrorPath: string) {
    this.db = db;
    this.mirrorPath = mirrorPath;
  }

  async append(event: RawEvent): Promise<void> {
    // Database first: the mirror must never claim an event the DB does not have.
    this.db.transaction(() => {
      this.db.run(
        `INSERT OR REPLACE INTO events ${EVENT_COLS} VALUES ${EVENT_VALUES}`,
        ...eventValues(event),
      );
    });
    await appendFile(this.mirrorPath, `${JSON.stringify(event)}\n`, "utf8");
  }

  async list(agentId: string, options: EventListOptions = {}): Promise<RawEvent[]> {
    const clauses = ["agentId = ?"];
    const params: SqlValue[] = [agentId];
    if (options.sessionKey) {
      clauses.push("sessionKey = ?");
      params.push(options.sessionKey);
    }
    if (options.threadId) {
      clauses.push("threadId = ?");
      params.push(options.threadId);
    }
    let sql = `SELECT * FROM events WHERE ${clauses.join(" AND ")} ORDER BY createdAt DESC`;
    if (options.limit) {
      sql += " LIMIT ?";
      params.push(options.limit);
    }
    return this.db.all(sql, ...params).map(toRawEvent);
  }

  async get(agentId: string, id: string): Promise<RawEvent | null> {
    const row = this.db.get("SELECT * FROM events WHERE agentId = ? AND id = ?", agentId, id);
    return row ? toRawEvent(row) : null;
  }

  async count(agentId: string): Promise<number> {
    const row = this.db.get("SELECT COUNT(*) AS total FROM events WHERE agentId = ?", agentId);
    return row ? asNumber(row.total) : 0;
  }
}

class SqliteAtomRepository implements AtomRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  async insertCandidate(candidate: Candidate): Promise<void> {
    // The provenance gate lives inside the repository, so no call site can
    // write tainted content by forgetting to check first.
    assertPersistable(candidate.origin);
    this.db.run(
      `INSERT OR REPLACE INTO candidates ${CANDIDATE_COLS} VALUES ${CANDIDATE_VALUES}`,
      ...candidateValues(candidate),
    );
  }

  async updateCandidateState(agentId: string, id: string, state: CandidateState): Promise<void> {
    this.db.run(
      "UPDATE candidates SET state = ? WHERE agentId = ? AND id = ?",
      state,
      agentId,
      id,
    );
  }

  async listCandidates(agentId: string, state?: CandidateState): Promise<Candidate[]> {
    if (state) {
      return this.db
        .all("SELECT * FROM candidates WHERE agentId = ? AND state = ?", agentId, state)
        .map(toCandidate);
    }
    return this.db.all("SELECT * FROM candidates WHERE agentId = ?", agentId).map(toCandidate);
  }

  async getCandidate(agentId: string, id: string): Promise<Candidate | null> {
    const row = this.db.get(
      "SELECT * FROM candidates WHERE agentId = ? AND id = ?",
      agentId,
      id,
    );
    return row ? toCandidate(row) : null;
  }

  async insertAtom(atom: AtomCard): Promise<void> {
    assertPersistable(atom.origin);
    this.db.transaction(() => this.writeAtom(atom));
  }

  async updateAtom(atom: AtomCard): Promise<void> {
    assertPersistable(atom.origin);
    this.db.transaction(() => this.writeAtom(atom));
  }

  private writeAtom(atom: AtomCard): void {
    this.db.run(
      `INSERT OR REPLACE INTO atoms ${ATOM_COLS} VALUES ${ATOM_VALUES}`,
      ...atomValues(atom),
    );
    // Only active atoms live in the lexical index. Deleting first makes both
    // insert and update idempotent and drops retired/superseded atoms.
    this.db.run(
      "DELETE FROM atoms_fts WHERE atom_id = ? AND agent_id = ?",
      atom.id,
      atom.agentId,
    );
    if (atom.status === "active") {
      this.db.run(
        "INSERT INTO atoms_fts (atom_id, agent_id, body) VALUES (?, ?, ?)",
        atom.id,
        atom.agentId,
        atomSearchBlob(atom),
      );
    }
  }

  async getAtom(agentId: string, id: string): Promise<AtomCard | null> {
    const row = this.db.get("SELECT * FROM atoms WHERE agentId = ? AND id = ?", agentId, id);
    return row ? toAtom(row) : null;
  }

  async listAtoms(agentId: string, options: AtomListOptions = {}): Promise<AtomCard[]> {
    const clauses = ["a.agentId = ?"];
    const params: SqlValue[] = [agentId];
    if (options.status) {
      clauses.push("a.status = ?");
      params.push(options.status);
    }
    if (options.kind) {
      clauses.push("a.kind = ?");
      params.push(options.kind);
    }
    if (options.origin) {
      clauses.push("a.origin = ?");
      params.push(options.origin);
    }
    if (options.projectKeys?.length) {
      const keys = options.projectKeys;
      const placeholders = keys.map(() => "?").join(", ");
      clauses.push(
        `EXISTS (SELECT 1 FROM json_each(a.projectKeys) je WHERE je.value IN (${placeholders}))`,
      );
      params.push(...keys);
    }
    let sql = `SELECT a.* FROM atoms a WHERE ${clauses.join(" AND ")} ORDER BY a.createdAt`;
    if (options.limit) {
      sql += " LIMIT ?";
      params.push(options.limit);
    }
    return this.db.all(sql, ...params).map(toAtom);
  }

  async matchAtoms(
    agentId: string,
    query: string,
    options: AtomListOptions & { limit?: number } = {},
  ): Promise<LexicalMatch[]> {
    const queryTokens = [...new Set(tokenize(query))];
    if (queryTokens.length === 0) return [];
    // Quote every token so no user input can be read as an FTS5 operator.
    const matchExpr = queryTokens
      .map((token) => `"${token.replace(/"/g, '""')}"`)
      .join(" OR ");

    const clauses = ["a.status = ?"];
    const params: SqlValue[] = [options.status ?? "active"];
    if (options.kind) {
      clauses.push("a.kind = ?");
      params.push(options.kind);
    }
    if (options.origin) {
      clauses.push("a.origin = ?");
      params.push(options.origin);
    }
    if (options.projectKeys?.length) {
      const keys = options.projectKeys;
      const placeholders = keys.map(() => "?").join(", ");
      clauses.push(
        `EXISTS (SELECT 1 FROM json_each(a.projectKeys) je WHERE je.value IN (${placeholders}))`,
      );
      params.push(...keys);
    }

    let sql = `
      SELECT f.atom_id AS atomId, f.score AS bm25
      FROM (
        SELECT atom_id, agent_id, bm25(atoms_fts) AS score
        FROM atoms_fts
        WHERE atoms_fts MATCH ? AND agent_id = ?
      ) f
      JOIN atoms a ON a.id = f.atom_id AND a.agentId = f.agent_id
      WHERE ${clauses.join(" AND ")}
      ORDER BY f.score
    `;
    const allParams: SqlValue[] = [matchExpr, agentId, ...params];
    if (options.limit) {
      sql += " LIMIT ?";
      allParams.push(options.limit);
    }
    return this.db
      .all(sql, ...allParams)
      .map((row) => ({ atomId: asString(row.atomId), bm25: asNumber(row.bm25) }));
  }

  async listIndexedAtomIds(agentId: string): Promise<string[]> {
    return this.db
      .all("SELECT DISTINCT atom_id FROM atoms_fts WHERE agent_id = ?", agentId)
      .map((row) => asString(row.atom_id));
  }
}

class SqliteEpisodeRepository implements EpisodeRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  async insert(episode: Episode): Promise<void> {
    this.db.run(
      `INSERT OR REPLACE INTO episodes ${EPISODE_COLS} VALUES ${EPISODE_VALUES}`,
      ...episodeValues(episode),
    );
  }

  async update(episode: Episode): Promise<void> {
    this.db.run(
      `INSERT OR REPLACE INTO episodes ${EPISODE_COLS} VALUES ${EPISODE_VALUES}`,
      ...episodeValues(episode),
    );
  }

  async get(agentId: string, id: string): Promise<Episode | null> {
    const row = this.db.get(
      "SELECT * FROM episodes WHERE agentId = ? AND id = ?",
      agentId,
      id,
    );
    return row ? toEpisode(row) : null;
  }

  async list(
    agentId: string,
    options: { state?: Episode["state"]; limit?: number } = {},
  ): Promise<Episode[]> {
    const clauses = ["agentId = ?"];
    const params: SqlValue[] = [agentId];
    if (options.state) {
      clauses.push("state = ?");
      params.push(options.state);
    }
    let sql = `SELECT * FROM episodes WHERE ${clauses.join(" AND ")} ORDER BY updatedAt DESC`;
    if (options.limit) {
      sql += " LIMIT ?";
      params.push(options.limit);
    }
    return this.db.all(sql, ...params).map(toEpisode);
  }

  async findActive(agentId: string, projectKeys?: string[]): Promise<Episode | null> {
    const open = await this.list(agentId, { state: "open" });
    if (projectKeys?.length) {
      const matching = open.find((episode) =>
        episode.projectKeys.some((key) => projectKeys.includes(key)),
      );
      if (matching) return matching;
    }
    return open[0] ?? null;
  }
}

class SqlitePageRepository implements PageRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  async upsert(page: EntityPage): Promise<EntityPage> {
    return this.db.transaction(() => {
      const existing = this.db.get(
        "SELECT * FROM pages WHERE agentId = ? AND key = ?",
        page.agentId,
        page.key,
      );
      const next: EntityPage = existing
        ? { ...page, id: asString(existing.id), version: asNumber(existing.version) + 1 }
        : page;
      this.db.run(
        `INSERT OR REPLACE INTO pages ${PAGE_COLS} VALUES ${PAGE_VALUES}`,
        ...pageValues(next),
      );
      return next;
    });
  }

  async getByKey(agentId: string, key: string): Promise<EntityPage | null> {
    const row = this.db.get("SELECT * FROM pages WHERE agentId = ? AND key = ?", agentId, key);
    return row ? toPage(row) : null;
  }

  async get(agentId: string, id: string): Promise<EntityPage | null> {
    const row = this.db.get("SELECT * FROM pages WHERE agentId = ? AND id = ?", agentId, id);
    return row ? toPage(row) : null;
  }

  async list(agentId: string, options: { episodeId?: string } = {}): Promise<EntityPage[]> {
    if (options.episodeId) {
      return this.db
        .all(
          "SELECT * FROM pages WHERE agentId = ? AND episodeId = ? ORDER BY key",
          agentId,
          options.episodeId,
        )
        .map(toPage);
    }
    return this.db
      .all("SELECT * FROM pages WHERE agentId = ? ORDER BY key", agentId)
      .map(toPage);
  }
}

class SqliteJournalRepository implements JournalRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  async append(entry: JournalEntry): Promise<void> {
    this.db.run(
      `INSERT OR REPLACE INTO journal ${JOURNAL_COLS} VALUES ${JOURNAL_VALUES}`,
      ...journalValues(entry),
    );
  }

  async list(
    agentId: string,
    options: { subjectId?: string; limit?: number } = {},
  ): Promise<JournalEntry[]> {
    const clauses = ["agentId = ?"];
    const params: SqlValue[] = [agentId];
    if (options.subjectId) {
      clauses.push("subjectId = ?");
      params.push(options.subjectId);
    }
    let sql = `SELECT * FROM journal WHERE ${clauses.join(" AND ")} ORDER BY createdAt DESC`;
    if (options.limit) {
      sql += " LIMIT ?";
      params.push(options.limit);
    }
    return this.db.all(sql, ...params).map(toJournalEntry);
  }
}

/**
 * L5 repository: the diary.
 *
 * The diary has its **own** lexical index (`diary_fts`), separate from the
 * fact index (`atoms_fts`). A diary entry is a story, not a fact; sharing one
 * index would let a fact search return a diary line and vice versa, silently
 * changing what the agent's semantic memory answers.
 *
 * Index maintenance follows the same discipline as the fact pipeline: the
 * row and its index row are written in one transaction, so the index can
 * never claim an entry the table does not have (or the other way round).
 */
class SqliteDiaryRepository implements DiaryRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  async insert(entry: DiaryEntry): Promise<void> {
    // The provenance gate lives inside the repository, so no call site can
    // write tainted content by forgetting to check first.
    assertPersistable(entry.origin);
    this.db.transaction(() => this.writeEntry(entry));
  }

  async update(entry: DiaryEntry): Promise<void> {
    assertPersistable(entry.origin);
    this.db.transaction(() => this.writeEntry(entry));
  }

  private writeEntry(entry: DiaryEntry): void {
    this.db.run(
      `INSERT OR REPLACE INTO diary_entries ${DIARY_COLS} VALUES ${DIARY_VALUES}`,
      ...diaryValues(entry),
    );
    // Delete first so both insert and update are idempotent: a diary entry
    // has no status field, so every entry is searchable.
    this.db.run(
      "DELETE FROM diary_fts WHERE entry_id = ? AND agent_id = ?",
      entry.id,
      entry.agentId,
    );
    this.db.run(
      "INSERT INTO diary_fts (entry_id, agent_id, body) VALUES (?, ?, ?)",
      entry.id,
      entry.agentId,
      diarySearchBlob(entry),
    );
  }

  async get(agentId: string, id: string): Promise<DiaryEntry | null> {
    const row = this.db.get(
      `SELECT * FROM diary_entries WHERE id = ? AND agentId = ?`,
      id,
      agentId,
    );
    return row ? toDiaryEntry(row) : null;
  }

  async list(agentId: string, options: DiaryListOptions = {}): Promise<DiaryEntry[]> {
    const clauses = ["agentId = ?"];
    const params: SqlValue[] = [agentId];
    if (options.dateFrom) {
      clauses.push("date >= ?");
      params.push(options.dateFrom);
    }
    if (options.dateTo) {
      clauses.push("date <= ?");
      params.push(options.dateTo);
    }
    if (options.origin) {
      clauses.push("origin = ?");
      params.push(options.origin);
    }
    // A diary is read backwards by default; within one date the entries follow
    // the same direction, so a single day read with `asc` is chronological.
    const direction = options.order === "asc" ? "ASC" : "DESC";
    let sql = `SELECT * FROM diary_entries WHERE ${clauses.join(" AND ")} ORDER BY date ${direction}, createdAt ${direction}`;
    if (options.limit) {
      sql += " LIMIT ?";
      params.push(options.limit);
    }
    return this.db.all(sql, ...params).map(toDiaryEntry);
  }

  async delete(agentId: string, id: string): Promise<boolean> {
    return this.db.transaction(() => {
      const result = this.db.run(
        `DELETE FROM diary_entries WHERE id = ? AND agentId = ?`,
        id,
        agentId,
      );
      // The index row goes with the table row, in the same transaction.
      this.db.run(
        "DELETE FROM diary_fts WHERE entry_id = ? AND agent_id = ?",
        id,
        agentId,
      );
      return result.changes > 0;
    });
  }

  async count(agentId: string): Promise<number> {
    const row = this.db.get(
      `SELECT COUNT(*) AS n FROM diary_entries WHERE agentId = ?`,
      agentId,
    );
    return asNumber(row?.n);
  }

  async matchDiary(
    agentId: string,
    query: string,
    options: { limit?: number; dateFrom?: string; dateTo?: string } = {},
  ): Promise<DiaryMatch[]> {
    const queryTokens = [...new Set(tokenize(query))];
    if (queryTokens.length === 0) return [];
    // Quote every token so no user input can be read as an FTS5 operator.
    const matchExpr = queryTokens
      .map((token) => `"${token.replace(/"/g, '""')}"`)
      .join(" OR ");

    const clauses: string[] = [];
    const params: SqlValue[] = [];
    if (options.dateFrom) {
      clauses.push("d.date >= ?");
      params.push(options.dateFrom);
    }
    if (options.dateTo) {
      clauses.push("d.date <= ?");
      params.push(options.dateTo);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";

    let sql = `
      SELECT f.entry_id AS entryId, f.score AS bm25
      FROM (
        SELECT entry_id, agent_id, bm25(diary_fts) AS score
        FROM diary_fts
        WHERE diary_fts MATCH ? AND agent_id = ?
      ) f
      JOIN diary_entries d ON d.id = f.entry_id AND d.agentId = f.agent_id
      ${where}
      ORDER BY f.score
    `;
    const allParams: SqlValue[] = [matchExpr, agentId, ...params];
    if (options.limit) {
      sql += " LIMIT ?";
      allParams.push(options.limit);
    }
    return this.db
      .all(sql, ...allParams)
      .map((row) => ({ entryId: asString(row.entryId), bm25: asNumber(row.bm25) }));
  }

  async listIndexedDiaryIds(agentId: string): Promise<string[]> {
    return this.db
      .all("SELECT DISTINCT entry_id FROM diary_fts WHERE agent_id = ?", agentId)
      .map((row) => asString(row.entry_id));
  }
}

// ---------------------------------------------------------------------------
// Backend.
// ---------------------------------------------------------------------------

/** SQLite-backed implementation of the complete `MemoryBackend` contract. */
export class SqliteBackend implements MemoryBackend {
  readonly events: EventRepository;
  readonly atoms: AtomRepository;
  readonly episodes: EpisodeRepository;
  readonly pages: PageRepository;
  readonly journal: JournalRepository;
  readonly diary: DiaryRepository;

  private readonly db: SqliteDatabase;
  private readonly mirrorPath: string;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.mirrorPath = join(dataDir, "events.jsonl");
    this.db = new SqliteDatabase(dataDir);
    this.events = new SqliteEventRepository(this.db, this.mirrorPath);
    this.atoms = new SqliteAtomRepository(this.db);
    this.episodes = new SqliteEpisodeRepository(this.db);
    this.pages = new SqlitePageRepository(this.db);
    this.journal = new SqliteJournalRepository(this.db);
    this.diary = new SqliteDiaryRepository(this.db);
  }

  async replayEventsFromMirror(): Promise<number> {
    let content: string;
    try {
      content = await readFile(this.mirrorPath, "utf8");
    } catch {
      return 0;
    }

    let replayed = 0;
    for (const line of content.split("\n")) {
      if (line.trim().length === 0) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      const event = parseMirrorEvent(parsed);
      if (!event) continue;
      const result = this.db.run(
        `INSERT OR IGNORE INTO events ${EVENT_COLS} VALUES ${EVENT_VALUES}`,
        ...eventValues(event),
      );
      if (result.changes > 0) replayed += 1;
    }
    return replayed;
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

/** Create a SQLite backend rooted at `dataDir`. */
export function createSqliteBackend(dataDir: string): SqliteBackend {
  return new SqliteBackend(dataDir);
}
