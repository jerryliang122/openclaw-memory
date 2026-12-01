import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { JerryMemoryConfig } from "../config.js";
import { createSearchTool, createGetTool } from "../tools/search.js";
import { createRememberTool, createForgetTool } from "../tools/write.js";
import { createTreeTool, createJournalTool } from "../tools/tree.js";
import { createSqliteBackend } from "../store/sqlite-backend.js";
import { regeneratePages } from "../store/tree.js";
import { exportSnapshot, importSnapshot } from "../ops/snapshot.js";
import { runDoctor } from "../ops/doctor.js";

/**
 * End-to-end test against the **real** SQLite backend (issue #43).
 *
 * Every other test in this project runs against the in-memory backend, which
 * is a faithful stand-in for the *repository* layer but not for the database
 * itself: FTS5, the event mirror, the schema and the file handle only exist
 * in the real backend. This file is the one place where the whole plugin is
 * exercised the way the host actually runs it:
 *
 *   remember → promote → store → tree → search → get → export → import
 *
 * It exists because a whole class of defects is invisible to unit tests: the
 * unit tests build their fixtures directly and call `attachAtom` by hand,
 * while production never does. The first version of this file caught the
 * tree projection silently dropping every fact that had no episode (issue
 * #42) — a bug no unit test could see, because the unit tests always set up
 * an episode.
 *
 * The store lives in a temp directory that is removed after each test.
 */

const CONFIG: JerryMemoryConfig = {
  dataDir: "./data",
  maxResults: 8,
  minScore: 0.05,
  autoRecall: true,
  autoCapture: true,
  maxRecordChars: 8000,
};

/** An owner-private session context for one agent. */
function ownerContext(agentId: string) {
  return {
    agentId,
    memoryAudience: { kind: "owner-private", agentId } as const,
  };
}

/** A read-only session context for one agent. */
function readerContext(agentId: string) {
  return {
    agentId,
    memoryAudience: {
      kind: "conversation",
      agentId,
      sessionKey: `session-${agentId}`,
      sessionId: `session-${agentId}`,
    } as const,
  };
}

/**
 * Read the details of a successful tool call.
 *
 * Every tool returns a discriminated union — `{ error }` or the success
 * payload — so the payload has to be narrowed before it can be read.
 */
function ok<T>(result: { details: unknown }): T {
  const details = result.details as Record<string, unknown>;
  assert.ok(
    !("error" in details),
    `expected a successful result, got: ${JSON.stringify(details)}`,
  );
  return details as T;
}

/** Read the error of a failed tool call. */
function failed(result: { details: unknown }): string {
  const details = result.details as Record<string, unknown>;
  assert.ok("error" in details, `expected a failure, got: ${JSON.stringify(details)}`);
  return String(details.error);
}

type RememberDetails = {
  stored: boolean;
  outcome: "promoted" | "merged" | "superseded" | "review" | "rejected";
  atomId?: string;
  reason?: string;
  atomIds: string[];
};

type SearchDetails = {
  hits: { id: string; path: string[]; excerpt: string; score: number; importance: number }[];
  total: number;
};

type GetDetails = { id: string; text: string; path: string[]; kind: string; importance: number };

type JournalDetails = {
  entries: { id: string; action: string; subjectId: string; detail?: string; createdAt: string }[];
};

type ForgetDetails = {
  forgotten: boolean;
  alreadyInactive?: boolean;
  status?: string;
  atomId?: string;
};

/** Run `fn` against a fresh real SQLite store, and clean it up afterwards. */
async function withStore(fn: (backend: ReturnType<typeof createSqliteBackend>) => Promise<void>): Promise<void> {
  const dataDir = await mkdtemp(join(tmpdir(), "jerry-memory-e2e-"));
  const backend = createSqliteBackend(dataDir);
  try {
    await fn(backend);
  } finally {
    await backend.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}

test("a fact written through the tool is reachable through the tree", async () => {
  await withStore(async (backend) => {
    const getBackend = async () => backend;
    const remember = createRememberTool({ config: CONFIG, getBackend });
    const tree = createTreeTool({ config: CONFIG, getBackend });
    const ctx = ownerContext("agent-a");

    const stored = ok<RememberDetails>(await remember(ctx).execute("c1", { text: "jerry 不吃辣" }));
    assert.equal(stored.stored, true);

    const rendered = await tree(ctx).execute("t1", {});
    assert.match(rendered.content[0]?.text ?? "", /jerry 不吃辣/);
  });
});

test("the tree still shows the facts after consolidation rebuilt the pages", async () => {
  await withStore(async (backend) => {
    const getBackend = async () => backend;
    const remember = createRememberTool({ config: CONFIG, getBackend });
    const tree = createTreeTool({ config: CONFIG, getBackend });
    const ctx = ownerContext("agent-a");

    await remember(ctx).execute("c1", { text: "jerry 不吃辣" });
    await remember(ctx).execute("c2", { text: "jerry 的工位在 3 楼" });

    // This is what a consolidation pass does to the projection.
    await regeneratePages(backend, "agent-a");

    const rendered = await tree(ctx).execute("t1", {});
    const text = rendered.content[0]?.text ?? "";
    assert.match(text, /jerry 不吃辣/);
    assert.match(text, /jerry 的工位在 3 楼/);
  });
});

test("every active fact is reachable through the tree, so the doctor stays green", async () => {
  await withStore(async (backend) => {
    const getBackend = async () => backend;
    const remember = createRememberTool({ config: CONFIG, getBackend });
    const ctx = ownerContext("agent-a");

    await remember(ctx).execute("c1", { text: "jerry 不吃辣" });
    await remember(ctx).execute("c2", { text: "jerry 的工位在 3 楼" });
    await regeneratePages(backend, "agent-a");

    const report = await runDoctor(backend, "agent-a");
    assert.equal(report.ok, true, `doctor reported: ${JSON.stringify(report.problems)}`);
  });
});

test("the lexical index finds the fact through the real FTS5 table", async () => {
  await withStore(async (backend) => {
    const getBackend = async () => backend;
    const remember = createRememberTool({ config: CONFIG, getBackend });
    const search = createSearchTool({ config: CONFIG, getBackend });
    const ctx = ownerContext("agent-a");

    await remember(ctx).execute("c1", { text: "jerry 不吃辣" });

    const result = ok<SearchDetails>(await search(ctx).execute("s1", { query: "辣" }));
    assert.equal(result.hits.length, 1);
    assert.match(result.hits[0]?.path.join(" / ") ?? "", /辣/);
  });
});

test("the provenance gate refuses untrusted content at the storage boundary", async () => {
  await withStore(async (backend) => {
    await assert.rejects(
      () =>
        backend.atoms.insertAtom({
          id: "untrusted-1",
          agentId: "agent-a",
          text: "网页上看到的传闻",
          kind: "Fact",
          origin: "untrusted",
          importance: 0.5,
          aliases: [],
          triggers: [],
          projectKeys: [],
          status: "active",
          evidence: [],
          revision: "rev-1",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        }),
      /untrusted|taint|refus|reject/i,
      "untrusted content must never reach the store",
    );
  });
});

test("a conversation audience may read but not write", async () => {
  await withStore(async (backend) => {
    const getBackend = async () => backend;
    const remember = createRememberTool({ config: CONFIG, getBackend });
    const search = createSearchTool({ config: CONFIG, getBackend });

    await remember(ownerContext("agent-a")).execute("c1", { text: "jerry 不吃辣" });

    const refused = await remember(readerContext("agent-a")).execute("c2", {
      text: "这条不该被写进去",
    });
    assert.match(failed(refused), /may only read/);

    const read = ok<SearchDetails>(await search(readerContext("agent-a")).execute("s1", { query: "辣" }));
    assert.equal(read.hits.length, 1, "a conversation audience may read");
  });
});

test("one agent cannot see another agent's facts", async () => {
  await withStore(async (backend) => {
    const getBackend = async () => backend;
    const remember = createRememberTool({ config: CONFIG, getBackend });
    const search = createSearchTool({ config: CONFIG, getBackend });

    await remember(ownerContext("agent-a")).execute("c1", { text: "jerry 不吃辣" });

    const result = ok<SearchDetails>(await search(ownerContext("agent-b")).execute("s1", { query: "辣" }));
    assert.equal(result.hits.length, 0);
  });
});

test("a polarity flip supersedes the old fact and keeps the ledger", async () => {
  await withStore(async (backend) => {
    const getBackend = async () => backend;
    const remember = createRememberTool({ config: CONFIG, getBackend });
    const journal = createJournalTool({ config: CONFIG, getBackend });
    const ctx = ownerContext("agent-a");

    // Both texts classify as Preference, so the only difference is the
    // negation polarity — the case ADR-002 says must supersede.
    const first = ok<RememberDetails>(await remember(ctx).execute("c1", { text: "jerry 不吃辣" }));
    const flipped = ok<RememberDetails>(await remember(ctx).execute("c2", { text: "jerry 爱吃辣" }));
    assert.equal(flipped.outcome, "superseded");

    const atoms = await backend.atoms.listAtoms("agent-a");
    const old = atoms.find((atom) => atom.id === first.atomId);
    assert.equal(old?.status, "superseded");

    const ledger = ok<JournalDetails>(await journal(ctx).execute("j1", {}));
    assert.ok(ledger.entries.length >= 2);
  });
});

test("a cross-kind overlap is held for review instead of being resolved", async () => {
  await withStore(async (backend) => {
    const getBackend = async () => backend;
    const remember = createRememberTool({ config: CONFIG, getBackend });
    const ctx = ownerContext("agent-a");

    // 「jerry 不吃辣」is a Preference, 「jerry 吃辣」is a plain Fact. ADR-002
    // refuses to resolve a cross-kind conflict automatically.
    await remember(ctx).execute("c1", { text: "jerry 不吃辣" });
    const second = ok<RememberDetails>(await remember(ctx).execute("c2", { text: "jerry 吃辣" }));
    assert.equal(second.outcome, "review");
  });
});

test("memory_forget retires a fact", async () => {
  await withStore(async (backend) => {
    const getBackend = async () => backend;
    const remember = createRememberTool({ config: CONFIG, getBackend });
    const forget = createForgetTool({ config: CONFIG, getBackend });
    const ctx = ownerContext("agent-a");

    const stored = ok<RememberDetails>(await remember(ctx).execute("c1", { text: "jerry 不吃辣" }));
    const forgotten = ok<ForgetDetails>(await forget(ctx).execute("f1", { id: stored.atomId! }));
    assert.equal(forgotten.forgotten, true);
  });
});

test("export then import into a fresh database reproduces the memory", async () => {
  await withStore(async (source) => {
    const getBackend = async () => source;
    const remember = createRememberTool({ config: CONFIG, getBackend });
    const ctx = ownerContext("agent-a");

    await remember(ctx).execute("c1", { text: "jerry 不吃辣" });
    await remember(ctx).execute("c2", { text: "jerry 的工位在 3 楼" });

    const snapshot = await exportSnapshot(source, "agent-a");
    assert.ok(snapshot.atoms.length >= 2);

    const targetDir = await mkdtemp(join(tmpdir(), "jerry-memory-e2e-import-"));
    const target = createSqliteBackend(targetDir);
    try {
      const imported = await importSnapshot(target, snapshot, { agentId: "agent-a" });
      assert.equal(imported.skipped, 0, "a self-export must not be refused");
      assert.equal(imported.atoms, snapshot.atoms.length);

      const original = await source.atoms.listAtoms("agent-a");
      const restored = await target.atoms.listAtoms("agent-a");
      const shape = (atoms: { id: string; text: string; kind: string; status: string; origin: string }[]) =>
        atoms
          .map((atom) => `${atom.id}|${atom.text}|${atom.kind}|${atom.status}|${atom.origin}`)
          .sort();
      assert.deepEqual(shape(restored), shape(original));

      // The restored store must be searchable through its own FTS5 index.
      const search = createSearchTool({ config: CONFIG, getBackend: async () => target });
      const result = ok<SearchDetails>(await search(ctx).execute("s1", { query: "工位" }));
      assert.ok(result.hits.length >= 1);
    } finally {
      await target.close();
      await rm(targetDir, { recursive: true, force: true });
    }
  });
});

test("memory_get returns the body and its place in the tree", async () => {
  await withStore(async (backend) => {
    const getBackend = async () => backend;
    const remember = createRememberTool({ config: CONFIG, getBackend });
    const get = createGetTool({ config: CONFIG, getBackend });
    const ctx = ownerContext("agent-a");

    const stored = ok<RememberDetails>(await remember(ctx).execute("c1", { text: "jerry 不吃辣" }));
    const result = ok<GetDetails>(await get(ctx).execute("g1", { id: stored.atomId! }));
    assert.equal(result.text, "jerry 不吃辣");
    assert.ok(result.path.length > 0, "a fact must have a place");
  });
});
