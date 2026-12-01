import type {
  AtomCard,
  Candidate,
  CandidateState,
  Episode,
  EntityPage,
  JournalEntry,
  MemoryOrigin,
  RawEvent,
} from "../model/types.js";

/**
 * Repository contracts for the SQLite-backed store.
 *
 * These interfaces are the seam between the storage layer and everything built
 * on top of it (pipeline, recall, provider, tools). They are deliberately
 * asynchronous even though the embedded SQL engine is synchronous: the host
 * contract is asynchronous, and keeping the boundary async means the storage
 * engine can later be swapped for a hosted one without touching callers.
 *
 * Hard invariants every implementation must uphold:
 * 1. **Agent isolation.** Every read and write is scoped by `agentId`. No
 *    query may ever return rows belonging to another agent.
 * 2. **No cross-agent leakage through search.** Lexical search filters by
 *    `agentId` inside the same statement, not after fetching.
 * 3. **Explicit absence.** A missing row is `null`, never an empty collection
 *    masquerading as a hit.
 * 4. **Auditability.** Every mutation that changes a fact's lifecycle is
 *    accompanied by a journal entry.
 */

/** Options accepted when listing events. */
export type EventListOptions = {
  sessionKey?: string;
  threadId?: string;
  /** Newest first. */
  limit?: number;
};

/** L0 repository: immutable raw evidence. */
export interface EventRepository {
  /**
   * Persist one raw event.
   *
   * The implementation writes to SQLite and appends to the human-readable
   * `events.jsonl` mirror in the same logical operation, so the mirror never
   * claims an event the database does not have.
   */
  append(event: RawEvent): Promise<void>;
  /** Events of one agent, newest first. */
  list(agentId: string, options?: EventListOptions): Promise<RawEvent[]>;
  /** One event by id, or `null` when it does not exist for this agent. */
  get(agentId: string, id: string): Promise<RawEvent | null>;
  /** Number of stored events for one agent. */
  count(agentId: string): Promise<number>;
}

/** Options for listing atoms. */
export type AtomListOptions = {
  /** Only atoms in this lifecycle state. */
  status?: AtomCard["status"];
  /** Only atoms carrying at least one of these project keys. */
  projectKeys?: string[];
  /** Only atoms of this semantic class. */
  kind?: AtomCard["kind"];
  /** Only atoms with this provenance tier. */
  origin?: MemoryOrigin;
  limit?: number;
};

/** A raw lexical match produced by the FTS index. */
export type LexicalMatch = {
  atomId: string;
  /** Raw BM25 score from SQLite. Lower is better; normalization happens upstream. */
  bm25: number;
};

/** L1/L2 repository: candidates and normalized facts. */
export interface AtomRepository {
  /** Store an extraction candidate awaiting promotion. */
  insertCandidate(candidate: Candidate): Promise<void>;
  /** Move a candidate to a new lifecycle state. */
  updateCandidateState(agentId: string, id: string, state: CandidateState): Promise<void>;
  /** Candidates of one agent, optionally filtered by state. */
  listCandidates(agentId: string, state?: CandidateState): Promise<Candidate[]>;
  /** One candidate by id, or `null`. */
  getCandidate(agentId: string, id: string): Promise<Candidate | null>;

  /** Insert a new atom. The lexical index is updated in the same transaction. */
  insertAtom(atom: AtomCard): Promise<void>;
  /** Overwrite an existing atom. The lexical index is updated in the same transaction. */
  updateAtom(atom: AtomCard): Promise<void>;
  /** One atom by id, or `null`. */
  getAtom(agentId: string, id: string): Promise<AtomCard | null>;
  /** Atoms of one agent matching the given filters. */
  listAtoms(agentId: string, options?: AtomListOptions): Promise<AtomCard[]>;
  /**
   * Lexical search over the FTS index.
   *
   * The implementation tokenizes the query with the shared tokenizer, so CJK
   * queries match through character bigrams. Filtering by `agentId` happens
   * inside the statement.
   *
   * Only atoms that are in the lexical index can match. In the SQLite backend
   * that means `status = "active"` — a superseded or retired atom has left
   * the index and must never be returned here, even though it stays
   * queryable through `getAtom`.
   */
  matchAtoms(agentId: string, query: string, options?: AtomListOptions): Promise<LexicalMatch[]>;
  /**
   * Atom ids currently in the lexical index for one agent.
   *
   * Used by the consistency check that proves the lexical index and the atom
   * table agree after writes. This lists the *indexed* atoms (active ones),
   * not every atom row.
   */
  listIndexedAtomIds(agentId: string): Promise<string[]>;
}

/** L2.5 repository: episodes — the tree roots. */
export interface EpisodeRepository {
  insert(episode: Episode): Promise<void>;
  update(episode: Episode): Promise<void>;
  /** One episode by id, or `null`. */
  get(agentId: string, id: string): Promise<Episode | null>;
  /** Episodes of one agent, newest first. */
  list(agentId: string, options?: { state?: Episode["state"]; limit?: number }): Promise<Episode[]>;
  /**
   * The episode a new fact should attach to: the most recently updated open
   * episode that shares a project key, when one exists.
   */
  findActive(agentId: string, projectKeys?: string[]): Promise<Episode | null>;
}

/** L3 repository: entity pages — the tree branches. */
export interface PageRepository {
  /** Insert or replace a page, bumping its version. */
  upsert(page: EntityPage): Promise<EntityPage>;
  /** One page by topic key, or `null`. */
  getByKey(agentId: string, key: string): Promise<EntityPage | null>;
  /** One page by id, or `null`. */
  get(agentId: string, id: string): Promise<EntityPage | null>;
  /** Pages of one agent, optionally scoped to one episode. */
  list(agentId: string, options?: { episodeId?: string }): Promise<EntityPage[]>;
}

/** L4 repository: the audit ledger. */
export interface JournalRepository {
  append(entry: JournalEntry): Promise<void>;
  /** Ledger entries of one agent, newest first. */
  list(agentId: string, options?: { subjectId?: string; limit?: number }): Promise<JournalEntry[]>;
}

/**
 * The complete store surface.
 *
 * A single object owns all repositories plus the lifecycle operations that
 * span them (transactional writes that must update the lexical index and the
 * ledger together).
 */
export interface MemoryBackend {
  readonly events: EventRepository;
  readonly atoms: AtomRepository;
  readonly episodes: EpisodeRepository;
  readonly pages: PageRepository;
  readonly journal: JournalRepository;

  /**
   * Rebuild the `events` table from the `events.jsonl` mirror.
   *
   * Used for crash recovery: the SQLite file can be deleted and reconstructed
   * from the readable log. Returns the number of replayed events.
   */
  replayEventsFromMirror(): Promise<number>;

  /** Release file handles. Safe to call more than once. */
  close(): Promise<void>;
}
