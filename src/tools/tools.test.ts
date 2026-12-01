import assert from "node:assert/strict";
import { test } from "node:test";

import type { JerryMemoryConfig } from "../config.js";
import type { FactKind } from "../model/types.js";
import { makeAtom, makeEpisode, makePage, T0 } from "../store/fixtures.js";
import { createInMemoryBackend } from "../store/in-memory-backend.js";
import type { MemoryBackend } from "../store/repositories.js";
import { attachAtom } from "../store/tree.js";
import { canWrite, resolveToolScope, toolError, type ToolContextLike } from "./scope.js";
import { createGetTool, createSearchTool } from "./search.js";
import { createJournalTool, createTreeTool } from "./tree.js";
import { createForgetTool, createRememberTool } from "./write.js";

/**
 * Tests for the agent-facing tool surface.
 *
 * Two properties are asserted over and over, because they are the ones a
 * memory plugin gets wrong most often:
 *
 * 1. **Absence is explicit.** A missing id, an empty query or a missing
 *    audience is a failure, never a cheerful empty result that reads like
 *    "there is nothing to remember".
 * 2. **Reads are wide, writes are narrow.** A conversation audience may read
 *    the agent's memory; only an owner-private audience may change it.
 */

const CONFIG: JerryMemoryConfig = {
  dataDir: "./data",
  maxResults: 8,
  minScore: 0.05,
  autoRecall: true,
  autoCapture: true,
  maxRecordChars: 8000,
};

const OWNER: ToolContextLike = {
  agentId: "agent-a",
  memoryAudience: { kind: "owner-private", agentId: "agent-a" },
};

const CONVERSATION: ToolContextLike = {
  agentId: "agent-a",
  sessionKey: "session-1",
  memoryAudience: {
    kind: "conversation",
    agentId: "agent-a",
    sessionKey: "session-1",
    sessionId: "session-1",
  },
};

async function makeBackend(): Promise<MemoryBackend> {
  return createInMemoryBackend();
}

function deps(backend: MemoryBackend): {
  config: JerryMemoryConfig;
  getBackend: () => Promise<MemoryBackend>;
} {
  return { config: CONFIG, getBackend: async () => backend };
}

function textOf(result: { content: { type: string; text: string }[] }): string {
  return result.content.map((part) => part.text).join("\n");
}

/**
 * Read the details of a successful result.
 *
 * A tool result is a discriminated union: either it carries `error`, or it
 * carries the success payload. The helpers below narrow it and *assert* which
 * side we are on, so a test can never quietly read a field off the wrong arm.
 */
function ok<T>(result: { details: unknown }): T {
  const details = result.details as Record<string, unknown>;
  assert.ok(
    !("error" in details),
    `expected a successful result, got: ${JSON.stringify(details)}`,
  );
  return details as T;
}

/** Read the error of a failed result. */
function failed(result: { details: unknown }): string {
  const details = result.details as Record<string, unknown>;
  assert.ok("error" in details, `expected a failure, got: ${JSON.stringify(details)}`);
  return String(details.error);
}

type SearchDetails = {
  hits: { id: string; path: string[]; excerpt: string; score: number; importance: number }[];
  total: number;
};

type GetDetails = { id: string; text: string; path: string[]; kind: FactKind; importance: number };

type TreeDetails = { roots: { id: string; title: string; path: string[] }[]; factCount: number };

type JournalDetails = {
  entries: { id: string; action: string; subjectId: string; detail?: string; createdAt: string }[];
};

type RememberDetails = {
  stored: boolean;
  outcome: string;
  atomId?: string;
  reason?: string;
  atomIds: string[];
};

type ForgetDetails = {
  forgotten: boolean;
  alreadyInactive?: boolean;
  status?: string;
  atomId?: string;
};

/** Store one fact under a branch, so the tree has something to show. */
async function seedFact(
  backend: MemoryBackend,
  id: string,
  text: string,
): Promise<void> {
  const atom = makeAtom({ id, text });
  await backend.atoms.insertAtom(atom);
  const episode = makeEpisode({ id: "ep-1", title: "订餐厅", projectKeys: ["restaurant"] });
  await backend.episodes.insert(episode);
  await backend.pages.upsert(
    makePage({ id: "page-1", episodeId: "ep-1", key: "忌口", title: "忌口", atomIds: [] }),
  );
  await attachAtom(backend, atom, episode);
}

// ---------------------------------------------------------------------------
// Scope and authorization.
// ---------------------------------------------------------------------------

test("a turn without a host-minted audience has no memory grant", () => {
  const scope = resolveToolScope({ agentId: "agent-a" });
  assert.ok("error" in scope);
  assert.match(scope.error, /audience/);
});

test("an audience minted for another agent does not grant access", () => {
  const scope = resolveToolScope({
    agentId: "agent-a",
    memoryAudience: { kind: "owner-private", agentId: "agent-b" },
  });
  assert.ok("error" in scope);
});

test("only an owner-private audience may write", () => {
  assert.equal(canWrite(OWNER, "agent-a"), true);
  assert.equal(canWrite(CONVERSATION, "agent-a"), false);
});

test("a denial is reported as an error, not as an empty result", () => {
  const failure = toolError("memory_search", "no audience");
  assert.match(textOf(failure), /memory_search unavailable/);
  assert.equal(failure.details.error, "no audience");
});

// ---------------------------------------------------------------------------
// memory_search.
// ---------------------------------------------------------------------------

test("memory_search returns a directory of matching facts", async () => {
  const backend = await makeBackend();
  await backend.atoms.insertAtom(makeAtom({ id: "a1", text: "jerry 不吃辣", triggers: ["辣"] }));

  const tool = createSearchTool(deps(backend))(OWNER);
  const result = await tool.execute("call-1", { query: "辣" });

  const details = ok<SearchDetails>(result);
  assert.equal(details.hits.length, 1);
  assert.equal(details.hits[0]?.id, "a1");
  assert.ok(textOf(result).includes("id: a1"));
  await backend.close();
});

test("memory_search refuses a turn without an audience", async () => {
  const backend = await makeBackend();
  const tool = createSearchTool(deps(backend))({ agentId: "agent-a" });
  const result = await tool.execute("call-1", { query: "辣" });
  assert.match(failed(result), /audience/);
  await backend.close();
});

test("memory_search refuses an empty query", async () => {
  const backend = await makeBackend();
  const tool = createSearchTool(deps(backend))(OWNER);
  const result = await tool.execute("call-1", { query: "   " });
  assert.match(failed(result), /empty/);
  await backend.close();
});

test("memory_search never returns another agent's facts", async () => {
  const backend = await makeBackend();
  await backend.atoms.insertAtom(makeAtom({ id: "b1", agentId: "agent-b", text: "jerry 不吃辣" }));

  const tool = createSearchTool(deps(backend))(OWNER);
  const result = await tool.execute("call-1", { query: "辣" });
  assert.equal(ok<SearchDetails>(result).hits.length, 0);
  await backend.close();
});

test("memory_search expands only the ids the caller asked for", async () => {
  const backend = await makeBackend();
  await backend.atoms.insertAtom(makeAtom({ id: "a1", text: "jerry 不吃辣" }));

  const tool = createSearchTool(deps(backend))(OWNER);
  const result = await tool.execute("call-1", { query: "辣", expand: ["a1"] });
  assert.ok(textOf(result).includes("jerry 不吃辣"));
  await backend.close();
});

test("memory_search says so plainly when nothing matches", async () => {
  const backend = await makeBackend();
  const tool = createSearchTool(deps(backend))(OWNER);
  const result = await tool.execute("call-1", { query: "完全不存在的内容" });
  assert.match(textOf(result), /No matching memories/);
  assert.equal(ok<SearchDetails>(result).hits.length, 0);
  await backend.close();
});

// ---------------------------------------------------------------------------
// memory_get.
// ---------------------------------------------------------------------------

test("memory_get returns the full text of a fact", async () => {
  const backend = await makeBackend();
  await seedFact(backend, "a1", "jerry 不吃辣");

  const tool = createGetTool(deps(backend))(OWNER);
  const result = await tool.execute("call-1", { id: "a1" });

  const details = ok<GetDetails>(result);
  assert.equal(details.id, "a1");
  assert.equal(details.text, "jerry 不吃辣");
  assert.deepEqual(details.path, ["订餐厅", "忌口", "jerry 不吃辣"]);
  await backend.close();
});

test("memory_get reports a missing id as a failure, never as an empty fact", async () => {
  const backend = await makeBackend();
  const tool = createGetTool(deps(backend))(OWNER);
  const result = await tool.execute("call-1", { id: "nope" });
  assert.match(failed(result), /nope/);
  await backend.close();
});

// ---------------------------------------------------------------------------
// memory_tree.
// ---------------------------------------------------------------------------

test("memory_tree shows root, branch and fact", async () => {
  const backend = await makeBackend();
  await seedFact(backend, "a1", "jerry 不吃辣");

  const tool = createTreeTool(deps(backend))(OWNER);
  const result = await tool.execute("call-1", {});

  const rendered = textOf(result);
  assert.match(rendered, /# 订餐厅/);
  assert.match(rendered, /## 忌口/);
  assert.match(rendered, /jerry 不吃辣 \(id: a1\)/);
  assert.equal(ok<TreeDetails>(result).factCount, 1);
  await backend.close();
});

test("memory_tree says so plainly when there is nothing stored", async () => {
  const backend = await makeBackend();
  const tool = createTreeTool(deps(backend))(OWNER);
  const result = await tool.execute("call-1", {});
  assert.match(textOf(result), /No memories/);
  assert.equal(ok<TreeDetails>(result).factCount, 0);
  await backend.close();
});

// ---------------------------------------------------------------------------
// memory_journal.
// ---------------------------------------------------------------------------

test("memory_journal lists the audit trail", async () => {
  const backend = await makeBackend();
  await backend.journal.append({
    id: "j1",
    agentId: "agent-a",
    action: "promote",
    subjectId: "a1",
    detail: "promoted candidate c1",
    createdAt: T0,
  });

  const tool = createJournalTool(deps(backend))(OWNER);
  const result = await tool.execute("call-1", {});

  assert.match(textOf(result), /promote a1/);
  assert.equal(ok<JournalDetails>(result).entries.length, 1);
  await backend.close();
});

test("memory_journal says so plainly when the ledger is empty", async () => {
  const backend = await makeBackend();
  const tool = createJournalTool(deps(backend))(OWNER);
  const result = await tool.execute("call-1", {});
  assert.match(textOf(result), /journal is empty/);
  await backend.close();
});

// ---------------------------------------------------------------------------
// memory_remember.
// ---------------------------------------------------------------------------

test("memory_remember stores a new fact", async () => {
  const backend = await makeBackend();
  const tool = createRememberTool(deps(backend))(OWNER);
  const result = await tool.execute("call-1", { text: "jerry 不吃辣" });

  const details = ok<RememberDetails>(result);
  assert.equal(details.outcome, "promoted");
  assert.equal(details.stored, true);
  const atoms = await backend.atoms.listAtoms("agent-a");
  assert.equal(atoms.length, 1);
  assert.equal(atoms[0]?.text, "jerry 不吃辣");
  await backend.close();
});

test("memory_remember refuses a turn that may only read", async () => {
  const backend = await makeBackend();
  const tool = createRememberTool(deps(backend))(CONVERSATION);
  const result = await tool.execute("call-1", { text: "jerry 不吃辣" });

  assert.match(failed(result), /owner-private/);
  assert.equal((await backend.atoms.listAtoms("agent-a")).length, 0);
  await backend.close();
});

test("memory_remember refuses an empty text", async () => {
  const backend = await makeBackend();
  const tool = createRememberTool(deps(backend))(OWNER);
  const result = await tool.execute("call-1", { text: "   " });
  assert.match(failed(result), /empty/);
  await backend.close();
});

test("memory_remember merges the same fact stated twice", async () => {
  const backend = await makeBackend();
  const tool = createRememberTool(deps(backend))(OWNER);
  await tool.execute("call-1", { text: "jerry 不吃辣" });
  const second = await tool.execute("call-2", { text: "jerry 不吃辣" });

  assert.equal(ok<RememberDetails>(second).outcome, "merged");
  assert.equal((await backend.atoms.listAtoms("agent-a")).length, 1);
  await backend.close();
});

test("memory_remember supersedes the old fact when the polarity flips", async () => {
  const backend = await makeBackend();
  const tool = createRememberTool(deps(backend))(OWNER);
  // Both texts classify as Preference, so the only difference is the
  // negation polarity — the case ADR-002 says must supersede.
  await tool.execute("call-1", { text: "jerry 不吃辣" });
  const second = await tool.execute("call-2", { text: "jerry 爱吃辣" });

  assert.equal(ok<RememberDetails>(second).outcome, "superseded");
  const atoms = await backend.atoms.listAtoms("agent-a");
  const active = atoms.filter((atom) => atom.status === "active");
  assert.equal(active.length, 1);
  assert.equal(active[0]?.text, "jerry 爱吃辣");
  await backend.close();
});

test("memory_remember holds a cross-kind overlap for review instead of guessing", async () => {
  const backend = await makeBackend();
  const tool = createRememberTool(deps(backend))(OWNER);
  // 「jerry 不吃辣」is a Preference, 「jerry 吃辣」classifies as a plain Fact.
  // ADR-002 refuses to resolve a cross-kind conflict automatically.
  await tool.execute("call-1", { text: "jerry 不吃辣" });
  const second = await tool.execute("call-2", { text: "jerry 吃辣" });

  const details = ok<RememberDetails>(second);
  assert.equal(details.outcome, "review");
  assert.ok(details.reason);
  assert.equal(details.stored, false);
  await backend.close();
});

test("memory_remember stamps the given project keys onto the fact", async () => {
  const backend = await makeBackend();
  const tool = createRememberTool(deps(backend))(OWNER);
  await tool.execute("call-1", { text: "jerry 不吃辣", projectKeys: ["dining"] });

  const atoms = await backend.atoms.listAtoms("agent-a");
  assert.deepEqual(atoms[0]?.projectKeys, ["dining"]);
  await backend.close();
});

// ---------------------------------------------------------------------------
// memory_forget.
// ---------------------------------------------------------------------------

test("memory_forget retires the fact and records it in the ledger", async () => {
  const backend = await makeBackend();
  await backend.atoms.insertAtom(makeAtom({ id: "a1", text: "jerry 不吃辣" }));

  const tool = createForgetTool(deps(backend))(OWNER);
  const result = await tool.execute("call-1", { id: "a1" });

  assert.equal(ok<ForgetDetails>(result).forgotten, true);
  const retired = await backend.atoms.getAtom("agent-a", "a1");
  assert.equal(retired?.status, "retired");
  const journal = await backend.journal.list("agent-a");
  assert.equal(journal[0]?.action, "retire");
  await backend.close();
});

test("memory_forget refuses a turn that may only read", async () => {
  const backend = await makeBackend();
  await backend.atoms.insertAtom(makeAtom({ id: "a1" }));

  const tool = createForgetTool(deps(backend))(CONVERSATION);
  const result = await tool.execute("call-1", { id: "a1" });

  assert.match(failed(result), /owner-private/);
  assert.equal((await backend.atoms.getAtom("agent-a", "a1"))?.status, "active");
  await backend.close();
});

test("memory_forget reports a missing id as a failure", async () => {
  const backend = await makeBackend();
  const tool = createForgetTool(deps(backend))(OWNER);
  const result = await tool.execute("call-1", { id: "nope" });
  assert.match(failed(result), /nope/);
  await backend.close();
});

test("memory_forget on an already retired fact says so instead of failing", async () => {
  const backend = await makeBackend();
  await backend.atoms.insertAtom(makeAtom({ id: "a1", status: "retired" }));

  const tool = createForgetTool(deps(backend))(OWNER);
  const result = await tool.execute("call-1", { id: "a1" });

  const details = ok<ForgetDetails>(result);
  assert.equal(details.forgotten, false);
  assert.equal(details.alreadyInactive, true);
  assert.equal(details.status, "retired");
  await backend.close();
});
