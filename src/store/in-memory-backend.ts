import type {
  AtomCard,
  Candidate,
  CandidateState,
  DiaryEntry,
  Episode,
  EntityPage,
  JournalEntry,
  RawEvent,
} from "../model/types.js";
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
import { assertPersistable } from "./provenance.js";
import { scoreText } from "../util/text.js";

/**
 * In-memory backend used by unit tests and by the parallel development of
 * layers above the store.
 *
 * It implements exactly the same contract as the SQLite backend, so a test
 * written against this one keeps its meaning once the storage engine lands.
 * The one deliberate difference: lexical matching here is done in JavaScript
 * with the shared tokenizer instead of through FTS5. Both must agree on which
 * atoms match a query.
 */
export class InMemoryBackend implements MemoryBackend {
  readonly events: EventRepository;
  readonly atoms: AtomRepository;
  readonly episodes: EpisodeRepository;
  readonly pages: PageRepository;
  readonly journal: JournalRepository;
  readonly diary: DiaryRepository;

  private readonly eventRows = new Map<string, RawEvent>();
  private readonly candidateRows = new Map<string, Candidate>();
  private readonly atomRows = new Map<string, AtomCard>();
  private readonly episodeRows = new Map<string, Episode>();
  private readonly pageRows = new Map<string, EntityPage>();
  private readonly journalRows = new Map<string, JournalEntry>();
  private readonly diaryRows = new Map<string, DiaryEntry>();
  private closed = false;

  constructor() {
    this.events = new InMemoryEventRepository(this.eventRows);
    this.atoms = new InMemoryAtomRepository(this.candidateRows, this.atomRows);
    this.episodes = new InMemoryEpisodeRepository(this.episodeRows);
    this.pages = new InMemoryPageRepository(this.pageRows);
    this.journal = new InMemoryJournalRepository(this.journalRows);
    this.diary = new InMemoryDiaryRepository(this.diaryRows);
  }

  async replayEventsFromMirror(): Promise<number> {
    return 0;
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  /** Whether `close()` has been called. */
  get isClosed(): boolean {
    return this.closed;
  }
}

class InMemoryEventRepository implements EventRepository {
  constructor(private readonly rows: Map<string, RawEvent>) {}

  async append(event: RawEvent): Promise<void> {
    this.rows.set(event.id, event);
  }

  async list(agentId: string, options: EventListOptions = {}): Promise<RawEvent[]> {
    let result = [...this.rows.values()].filter((event) => event.agentId === agentId);
    if (options.sessionKey) {
      result = result.filter((event) => event.sessionKey === options.sessionKey);
    }
    if (options.threadId) {
      result = result.filter((event) => event.threadId === options.threadId);
    }
    result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return options.limit ? result.slice(0, options.limit) : result;
  }

  async get(agentId: string, id: string): Promise<RawEvent | null> {
    const event = this.rows.get(id);
    return event && event.agentId === agentId ? event : null;
  }

  async count(agentId: string): Promise<number> {
    let total = 0;
    for (const event of this.rows.values()) {
      if (event.agentId === agentId) total += 1;
    }
    return total;
  }
}

class InMemoryAtomRepository implements AtomRepository {
  constructor(
    private readonly candidates: Map<string, Candidate>,
    private readonly atoms: Map<string, AtomCard>,
  ) {}

  async insertCandidate(candidate: Candidate): Promise<void> {
    // The provenance gate lives inside the repository, so no call site can
    // write tainted content by forgetting to check first.
    assertPersistable(candidate.origin);
    this.candidates.set(candidate.id, candidate);
  }

  async updateCandidateState(agentId: string, id: string, state: CandidateState): Promise<void> {
    const candidate = this.candidates.get(id);
    if (!candidate || candidate.agentId !== agentId) return;
    this.candidates.set(id, { ...candidate, state });
  }

  async listCandidates(agentId: string, state?: CandidateState): Promise<Candidate[]> {
    return [...this.candidates.values()].filter(
      (candidate) => candidate.agentId === agentId && (state === undefined || candidate.state === state),
    );
  }

  async getCandidate(agentId: string, id: string): Promise<Candidate | null> {
    const candidate = this.candidates.get(id);
    return candidate && candidate.agentId === agentId ? candidate : null;
  }

  async insertAtom(atom: AtomCard): Promise<void> {
    assertPersistable(atom.origin);
    this.atoms.set(atom.id, atom);
  }

  async updateAtom(atom: AtomCard): Promise<void> {
    assertPersistable(atom.origin);
    this.atoms.set(atom.id, atom);
  }

  async getAtom(agentId: string, id: string): Promise<AtomCard | null> {
    const atom = this.atoms.get(id);
    return atom && atom.agentId === agentId ? atom : null;
  }

  async listAtoms(agentId: string, options: AtomListOptions = {}): Promise<AtomCard[]> {
    let result = [...this.atoms.values()].filter((atom) => atom.agentId === agentId);
    if (options.status) result = result.filter((atom) => atom.status === options.status);
    if (options.kind) result = result.filter((atom) => atom.kind === options.kind);
    if (options.origin) result = result.filter((atom) => atom.origin === options.origin);
    if (options.projectKeys?.length) {
      result = result.filter((atom) => options.projectKeys!.some((key) => atom.projectKeys.includes(key)));
    }
    result.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return options.limit ? result.slice(0, options.limit) : result;
  }

  async matchAtoms(
    agentId: string,
    query: string,
    options: AtomListOptions & { limit?: number } = {},
  ): Promise<LexicalMatch[]> {
    // Only atoms that are in the lexical index may match, exactly like the
    // SQLite backend where superseded/retired atoms are removed from
    // `atoms_fts`. Superseded values must leave recall.
    const candidates = await this.listAtoms(agentId, { ...options, status: options.status ?? "active" });
    const matches: LexicalMatch[] = [];
    for (const atom of candidates) {
      const haystack = [atom.text, ...atom.aliases, ...atom.triggers].join(" ");
      const score = scoreText(query, haystack);
      if (score > 0) {
        // Mirror SQLite's BM25 sign convention: more negative is a better match.
        matches.push({ atomId: atom.id, bm25: -(score * 1000) });
      }
    }
    matches.sort((a, b) => a.bm25 - b.bm25);
    return options.limit ? matches.slice(0, options.limit) : matches;
  }

  async listIndexedAtomIds(agentId: string): Promise<string[]> {
    // The lexical index holds exactly the active atoms, so this must agree
    // with the SQLite backend's `atoms_fts` contents.
    return (await this.listAtoms(agentId, { status: "active" })).map((atom) => atom.id);
  }
}

class InMemoryEpisodeRepository implements EpisodeRepository {
  constructor(private readonly rows: Map<string, Episode>) {}

  async insert(episode: Episode): Promise<void> {
    this.rows.set(episode.id, episode);
  }

  async update(episode: Episode): Promise<void> {
    this.rows.set(episode.id, episode);
  }

  async get(agentId: string, id: string): Promise<Episode | null> {
    const episode = this.rows.get(id);
    return episode && episode.agentId === agentId ? episode : null;
  }

  async list(agentId: string, options: { state?: Episode["state"]; limit?: number } = {}): Promise<Episode[]> {
    let result = [...this.rows.values()].filter((episode) => episode.agentId === agentId);
    if (options.state) result = result.filter((episode) => episode.state === options.state);
    result.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return options.limit ? result.slice(0, options.limit) : result;
  }

  async findActive(agentId: string, projectKeys?: string[]): Promise<Episode | null> {
    const open = await this.list(agentId, { state: "open" });
    if (projectKeys?.length) {
      const matching = open.find((episode) => episode.projectKeys.some((key) => projectKeys.includes(key)));
      if (matching) return matching;
    }
    return open[0] ?? null;
  }
}

class InMemoryPageRepository implements PageRepository {
  constructor(private readonly rows: Map<string, EntityPage>) {}

  async upsert(page: EntityPage): Promise<EntityPage> {
    const existing = await this.getByKey(page.agentId, page.key);
    const next: EntityPage = existing
      ? { ...page, id: existing.id, version: existing.version + 1 }
      : page;
    this.rows.set(next.id, next);
    return next;
  }

  async getByKey(agentId: string, key: string): Promise<EntityPage | null> {
    for (const page of this.rows.values()) {
      if (page.agentId === agentId && page.key === key) return page;
    }
    return null;
  }

  async get(agentId: string, id: string): Promise<EntityPage | null> {
    const page = this.rows.get(id);
    return page && page.agentId === agentId ? page : null;
  }

  async list(agentId: string, options: { episodeId?: string } = {}): Promise<EntityPage[]> {
    let result = [...this.rows.values()].filter((page) => page.agentId === agentId);
    if (options.episodeId) {
      result = result.filter((page) => page.episodeId === options.episodeId);
    }
    result.sort((a, b) => a.key.localeCompare(b.key));
    return result;
  }
}

class InMemoryJournalRepository implements JournalRepository {
  constructor(private readonly rows: Map<string, JournalEntry>) {}

  async append(entry: JournalEntry): Promise<void> {
    this.rows.set(entry.id, entry);
  }

  async list(
    agentId: string,
    options: { subjectId?: string; limit?: number } = {},
  ): Promise<JournalEntry[]> {
    let result = [...this.rows.values()].filter((entry) => entry.agentId === agentId);
    if (options.subjectId) {
      result = result.filter((entry) => entry.subjectId === options.subjectId);
    }
    result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return options.limit ? result.slice(0, options.limit) : result;
  }
}

/**
 * L5 repository: the diary.
 *
 * Mirrors the SQLite implementation exactly — same ordering, same filtering,
 * same provenance gate, same separate lexical index — so a test written
 * against the in-memory backend keeps its meaning against the real one.
 *
 * The "index" here is simply "every stored entry": a diary entry has no
 * status field, so all of them are searchable. That is what makes
 * `listIndexedDiaryIds` agree with the SQLite `diary_fts` contents.
 */
class InMemoryDiaryRepository implements DiaryRepository {
  constructor(private readonly rows: Map<string, DiaryEntry>) {}

  async insert(entry: DiaryEntry): Promise<void> {
    // The provenance gate lives inside the repository, so no call site can
    // write tainted content by forgetting to check first.
    assertPersistable(entry.origin);
    this.rows.set(entry.id, entry);
  }

  async update(entry: DiaryEntry): Promise<void> {
    assertPersistable(entry.origin);
    const existing = this.rows.get(entry.id);
    if (!existing || existing.agentId !== entry.agentId) return;
    this.rows.set(entry.id, entry);
  }

  async get(agentId: string, id: string): Promise<DiaryEntry | null> {
    const entry = this.rows.get(id);
    return entry && entry.agentId === agentId ? entry : null;
  }

  async list(agentId: string, options: DiaryListOptions = {}): Promise<DiaryEntry[]> {
    let result = [...this.rows.values()].filter((entry) => entry.agentId === agentId);
    if (options.dateFrom) {
      result = result.filter((entry) => entry.date >= options.dateFrom!);
    }
    if (options.dateTo) {
      result = result.filter((entry) => entry.date <= options.dateTo!);
    }
    if (options.origin) {
      result = result.filter((entry) => entry.origin === options.origin);
    }
    const direction = options.order === "asc" ? 1 : -1;
    result.sort((a, b) => {
      if (a.date !== b.date) return direction * a.date.localeCompare(b.date);
      return direction * a.createdAt.localeCompare(b.createdAt);
    });
    return options.limit ? result.slice(0, options.limit) : result;
  }

  async delete(agentId: string, id: string): Promise<boolean> {
    const entry = this.rows.get(id);
    if (!entry || entry.agentId !== agentId) return false;
    this.rows.delete(id);
    return true;
  }

  async count(agentId: string): Promise<number> {
    return [...this.rows.values()].filter((entry) => entry.agentId === agentId).length;
  }

  async matchDiary(
    agentId: string,
    query: string,
    options: { limit?: number; dateFrom?: string; dateTo?: string } = {},
  ): Promise<DiaryMatch[]> {
    // Only entries that are in the lexical index may match, exactly like the
    // SQLite backend where a deleted entry is removed from `diary_fts`.
    let candidates = await this.list(agentId);
    if (options.dateFrom) {
      candidates = candidates.filter((entry) => entry.date >= options.dateFrom!);
    }
    if (options.dateTo) {
      candidates = candidates.filter((entry) => entry.date <= options.dateTo!);
    }
    const matches: DiaryMatch[] = [];
    for (const entry of candidates) {
      const score = scoreText(query, entry.text);
      if (score > 0) {
        // Mirror SQLite's BM25 sign convention: more negative is a better match.
        matches.push({ entryId: entry.id, bm25: -(score * 1000) });
      }
    }
    matches.sort((a, b) => a.bm25 - b.bm25);
    return options.limit ? matches.slice(0, options.limit) : matches;
  }

  async listIndexedDiaryIds(agentId: string): Promise<string[]> {
    // The lexical index holds exactly the stored entries, so this must agree
    // with the SQLite backend's `diary_fts` contents.
    return (await this.list(agentId)).map((entry) => entry.id);
  }
}

/** Create an in-memory backend. */
export function createInMemoryBackend(): InMemoryBackend {
  return new InMemoryBackend();
}
