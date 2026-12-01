/**
 * Domain model for the pure-TS port of the octop-memory semantics.
 *
 * This module is the single source of truth for the six-layer model described
 * in `docs/TS-PORT-DESIGN.md` (section three). Every other module — store,
 * pipeline, recall, provider — depends on these types and never re-declares
 * them, so the layers stay consistent.
 *
 * Layer mapping (upstream octop-memory -> ours):
 * - L0   `RawEvent`      -> `src/store/events.ts`
 * - L1   `Candidate`     -> `src/store/atoms.ts` (candidate table)
 * - L2   `AtomCard`      -> `src/store/atoms.ts`
 * - L2.5 `Episode`       -> `src/store/episodes.ts` (tree root)
 * - L3   `EntityPage`    -> `src/store/pages.ts` (tree branch)
 * - L4   `JournalEntry`  -> `src/store/journal.ts`
 * - tree projection     -> `src/store/tree.ts`
 * - L5   `DiaryEntry`    -> `src/store/diary.ts`
 */

/**
 * Provenance tier of a memory item.
 *
 * - `owner`: the user stated it directly. May be persisted.
 * - `agent`: the model derived it from `owner` content. May be persisted.
 * - `untrusted`: web pages, tool output, third-party retelling. Structurally
 *   rejected — never persisted, at any call site. This is a security property,
 *   not a tuning knob (see issue #7).
 */
export type MemoryOrigin = "owner" | "agent" | "untrusted";

/** Semantic class of a fact. */
export type FactKind = "Fact" | "Preference" | "Decision" | "Task";

/** Lifecycle state of a `Candidate` before promotion. */
export type CandidateState = "pending" | "promoted" | "merged" | "dropped";

/** Lifecycle state of an `AtomCard`. */
export type AtomStatus = "active" | "superseded" | "retired";

/**
 * L0: immutable raw evidence.
 *
 * A `RawEvent` is never rewritten. Corrections are expressed by promoting new
 * atoms that supersede old ones, so the evidence chain stays auditable.
 */
export type RawEvent = {
  id: string;
  agentId: string;
  sessionKey: string;
  threadId?: string;
  role: "user" | "assistant";
  text: string;
  turnRef?: string;
  createdAt: string;
};

/**
 * L1: an extraction candidate awaiting promotion.
 *
 * Extraction is rule-based in the first version (community route A). The LLM
 * extractor planned for M6 produces the same shape, so it is a drop-in
 * replacement rather than a redesign.
 */
export type Candidate = {
  id: string;
  agentId: string;
  text: string;
  kind: FactKind;
  /** `RawEvent` ids backing this candidate. */
  evidence: string[];
  aliases?: string[];
  triggers?: string[];
  /** 0..1. */
  importance?: number;
  origin: MemoryOrigin;
  state: CandidateState;
  createdAt: string;
};

/**
 * L2: a normalized fact.
 *
 * A correction never mutates an existing card. The old card is marked
 * `superseded` and points at its successor through `supersededBy`; the new
 * card points back through `supersedes`. The old value leaves recall but stays
 * queryable.
 */
export type AtomCard = {
  id: string;
  agentId: string;
  text: string;
  kind: FactKind;
  origin: MemoryOrigin;
  /** 0..1. */
  importance: number;
  aliases: string[];
  triggers: string[];
  projectKeys: string[];
  status: AtomStatus;
  /** Id of the atom this one replaces. */
  supersedes?: string;
  /** Id of the atom that replaces this one. */
  supersededBy?: string;
  /** `RawEvent` ids backing this atom. */
  evidence: string[];
  /**
   * Opaque revision marker. `provider.get()` compares it against the value
   * handed out at search time and rejects a stale read.
   */
  revision: string;
  createdAt: string;
  updatedAt: string;
};

/**
 * L2.5: an episode — the tree root, "one thing that was asked of me".
 *
 * Upstream `Episode` means an event memory; upstream `root` means an
 * organizational node. Our mapping is the semantic swap `Episode -> root`
 * (issue #6): the tree root is the episode.
 */
export type Episode = {
  id: string;
  agentId: string;
  title: string;
  summary?: string;
  threadId?: string;
  state: "open" | "done" | "archived";
  /** Project keys this episode belongs to. */
  projectKeys: string[];
  createdAt: string;
  updatedAt: string;
};

/**
 * L3: an entity page — the tree branch, "one aspect of that thing".
 *
 * Pages are a versioned projection over atoms. They can always be rebuilt.
 */
export type EntityPage = {
  id: string;
  agentId: string;
  /** Topic key, unique per agent. */
  key: string;
  title: string;
  summary?: string;
  /** Episode the page hangs under, when it is scoped to one episode. */
  episodeId?: string;
  atomIds: string[];
  version: number;
  generatedAt: string;
};

/** L4 audit action. */
export type JournalAction =
  | "promote"
  | "merge"
  | "supersede"
  | "retire"
  | "page_regen"
  | "reject";

/** L4: one audit-ledger entry. */
export type JournalEntry = {
  id: string;
  agentId: string;
  action: JournalAction;
  /** The atom, candidate, page or episode the entry is about. */
  subjectId: string;
  detail?: string;
  createdAt: string;
};

/**
 * Tree view projection: root = episode, branch = page, leaf = atom.
 *
 * `MemoryNode` is a *view*. The fact itself only ever lives in `AtomCard`;
 * the tree must never become a second home for a fact.
 */
export type MemoryNode = {
  id: string;
  kind: "root" | "branch" | "leaf";
  parentId?: string;
  title: string;
  /** Root -> branch -> leaf, e.g. `["订餐厅", "忌口"]`. */
  path: string[];
  body?: string;
  atom?: AtomCard;
  importance?: number;
  createdAt: string;
  updatedAt: string;
};

/** Scope filter applied to every read. */
export type MemoryScope = {
  agentId: string;
  /** When set, only atoms carrying at least one of these keys are visible. */
  projectKeys?: string[];
};

/**
 * How a diary entry came to be.
 *
 * - `flush`: the host asked the model to summarize the day before context
 *   compression, and the model wrote the entry. This is the only path the
 *   plugin itself triggers.
 * - `manual`: the user (or the model, explicitly) wrote the entry.
 *
 * The plugin never appends raw conversation text on its own — that would
 * silently persist every turn, which is both a storage problem and a privacy
 * problem. See issue #28.
 */
export type DiarySource = "flush" | "manual";

/**
 * L5: a diary entry — one dated, narrative record.
 *
 * The diary is a **parallel surface to the fact tree, not a part of it**:
 *
 * - A diary entry is a *story*, not a *fact*. It is not deduplicated, not
 *   superseded, not projected onto a tree, and not in the lexical index.
 * - Two entries about the same thing on different days are two entries. The
 *   promotion pipeline's exact-signature dedup would merge them, so diary
 *   entries never go through it.
 * - Every entry carries its own `origin`, because a day's worth of
 *   conversation inevitably mixes owner statements with untrusted material
 *   (web pages, tool output, third-party retellings). Storing the day as one
 *   blob would launder untrusted content into an "owner said this" container
 *   and route around the provenance gate.
 */
export type DiaryEntry = {
  id: string;
  agentId: string;
  /**
   * The local date the entry belongs to: `YYYY-MM-DD`.
   *
   * A plain local date, not a timestamp. Dates are compared as strings, which
   * is exact for this format and needs no timezone handling.
   */
  date: string;
  /** The narrative text of the entry. */
  text: string;
  /** Provenance tier of this entry. Same gate as facts. */
  origin: MemoryOrigin;
  /** How the entry came to be. */
  source: DiarySource;
  /** `RawEvent` ids backing this entry, when known. */
  evidence: string[];
  createdAt: string;
  updatedAt: string;
};
