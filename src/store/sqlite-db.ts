import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Values we bind to prepared statements. A subset of `node:sqlite`'s input type. */
export type SqlValue = null | number | string;

/** A result row. Column values are narrowed at the call site. */
export type SqlRow = Record<string, unknown>;

/** Result of a write statement, normalized back to plain numbers. */
export type RunResult = { changes: number; lastInsertRowid: number };

type Migration = {
  version: number;
  sql: string;
};

/**
 * Versioned schema. Each entry is applied in its own transaction and recorded
 * in `PRAGMA user_version`, so opening a database twice never re-applies DDL.
 */
const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE events (
        id TEXT PRIMARY KEY,
        agentId TEXT NOT NULL,
        sessionKey TEXT NOT NULL,
        threadId TEXT,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        turnRef TEXT,
        createdAt TEXT NOT NULL
      );
      CREATE INDEX idx_events_agent_created ON events(agentId, createdAt);
      CREATE INDEX idx_events_agent_session ON events(agentId, sessionKey);
      CREATE INDEX idx_events_agent_thread ON events(agentId, threadId);

      CREATE TABLE candidates (
        id TEXT PRIMARY KEY,
        agentId TEXT NOT NULL,
        text TEXT NOT NULL,
        kind TEXT NOT NULL,
        evidence TEXT NOT NULL,
        aliases TEXT NOT NULL,
        triggers TEXT NOT NULL,
        importance REAL,
        origin TEXT NOT NULL,
        state TEXT NOT NULL,
        createdAt TEXT NOT NULL
      );
      CREATE INDEX idx_candidates_agent_state ON candidates(agentId, state);
      CREATE INDEX idx_candidates_agent_created ON candidates(agentId, createdAt);

      CREATE TABLE atoms (
        id TEXT PRIMARY KEY,
        agentId TEXT NOT NULL,
        text TEXT NOT NULL,
        kind TEXT NOT NULL,
        origin TEXT NOT NULL,
        importance REAL NOT NULL,
        aliases TEXT NOT NULL,
        triggers TEXT NOT NULL,
        projectKeys TEXT NOT NULL,
        status TEXT NOT NULL,
        supersedes TEXT,
        supersededBy TEXT,
        evidence TEXT NOT NULL,
        revision TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE INDEX idx_atoms_agent_status ON atoms(agentId, status);
      CREATE INDEX idx_atoms_agent_kind ON atoms(agentId, kind);
      CREATE INDEX idx_atoms_agent_origin ON atoms(agentId, origin);
      CREATE INDEX idx_atoms_agent_created ON atoms(agentId, createdAt);

      CREATE TABLE episodes (
        id TEXT PRIMARY KEY,
        agentId TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT,
        threadId TEXT,
        state TEXT NOT NULL,
        projectKeys TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE INDEX idx_episodes_agent_state ON episodes(agentId, state);
      CREATE INDEX idx_episodes_agent_updated ON episodes(agentId, updatedAt);

      CREATE TABLE pages (
        id TEXT PRIMARY KEY,
        agentId TEXT NOT NULL,
        key TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT,
        episodeId TEXT,
        atomIds TEXT NOT NULL,
        version INTEGER NOT NULL,
        generatedAt TEXT NOT NULL
      );
      CREATE INDEX idx_pages_agent_key ON pages(agentId, key);
      CREATE INDEX idx_pages_agent_episode ON pages(agentId, episodeId);

      CREATE TABLE journal (
        id TEXT PRIMARY KEY,
        agentId TEXT NOT NULL,
        action TEXT NOT NULL,
        subjectId TEXT NOT NULL,
        detail TEXT,
        createdAt TEXT NOT NULL
      );
      CREATE INDEX idx_journal_agent_created ON journal(agentId, createdAt);
      CREATE INDEX idx_journal_agent_subject ON journal(agentId, subjectId);

      -- atom_id and agent_id are UNINDEXED: stored for filtering, not search.
      -- body holds the pre-tokenized search blob.
      CREATE VIRTUAL TABLE atoms_fts USING fts5(
        atom_id UNINDEXED,
        agent_id UNINDEXED,
        body,
        tokenize='unicode61'
      );
    `,
  },
  {
    version: 2,
    sql: `
      -- The diary is a parallel surface to the fact tree, NOT a part of it.
      -- There is deliberately no FTS5 table for it: a diary entry is a story,
      -- not a fact, and letting it into lexical recall would silently change
      -- what the agent's semantic memory answers.
      CREATE TABLE diary_entries (
        id TEXT PRIMARY KEY,
        agentId TEXT NOT NULL,
        date TEXT NOT NULL,
        text TEXT NOT NULL,
        origin TEXT NOT NULL,
        source TEXT NOT NULL,
        evidence TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE INDEX idx_diary_agent_date ON diary_entries(agentId, date, createdAt);
      CREATE INDEX idx_diary_agent_origin ON diary_entries(agentId, origin);
    `,
  },
  {
    version: 3,
    sql: `
      -- The diary's own lexical index. Deliberately a separate table from
      -- atoms_fts: a diary entry is a story, not a fact, and a shared index
      -- would let a fact search return a diary line and vice versa — silently
      -- changing what the agent's semantic memory answers.
      CREATE VIRTUAL TABLE diary_fts USING fts5(
        entry_id UNINDEXED,
        agent_id UNINDEXED,
        body,
        tokenize='unicode61'
      );
    `,
  },
];

/**
 * Thin adapter around the experimental `node:sqlite` API.
 *
 * This is the ONLY module in the project that imports `node:sqlite`, so the
 * experimental surface can be replaced without touching any repository code.
 */
export class SqliteDatabase {
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.db = new DatabaseSync(join(dataDir, "memory.sqlite"));
    this.db.exec("PRAGMA journal_mode = WAL");
    this.applyMigrations();
  }

  private applyMigrations(): void {
    const current = Number(this.get("PRAGMA user_version")?.user_version ?? 0);
    for (const migration of MIGRATIONS) {
      if (migration.version <= current) continue;
      this.transaction(() => {
        this.exec(migration.sql);
        this.exec(`PRAGMA user_version = ${migration.version}`);
      });
    }
  }

  run(sql: string, ...params: SqlValue[]): RunResult {
    const result = this.db.prepare(sql).run(...params);
    return {
      changes: Number(result.changes),
      lastInsertRowid: Number(result.lastInsertRowid),
    };
  }

  get(sql: string, ...params: SqlValue[]): SqlRow | undefined {
    return this.db.prepare(sql).get(...params);
  }

  all(sql: string, ...params: SqlValue[]): SqlRow[] {
    return this.db.prepare(sql).all(...params);
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  /** Run `fn` inside a single `BEGIN`/`COMMIT` transaction, rolling back on error. */
  transaction<T>(fn: () => T): T {
    this.exec("BEGIN");
    try {
      const result = fn();
      this.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.exec("ROLLBACK");
      } catch {
        // Preserve the original failure from `fn` or `COMMIT`.
      }
      throw error;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
