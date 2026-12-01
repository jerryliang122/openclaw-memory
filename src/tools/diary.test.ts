import assert from "node:assert/strict";
import { test } from "node:test";

import type { JerryMemoryConfig } from "../config.js";
import { scoreDiaryEntries } from "../recall/diary-score.js";
import { makeDiaryEntry } from "../store/fixtures.js";
import { createInMemoryBackend } from "../store/in-memory-backend.js";
import type { MemoryBackend } from "../store/repositories.js";
import { localDate } from "../util/id.js";
import { createDiaryAppendTool, createDiaryReadTool } from "./diary.js";
import type { ToolContextLike } from "./scope.js";

/**
 * Tests for the diary tools.
 *
 * The diary is a parallel surface to the fact tree, so the two properties
 * asserted here are the ones that could silently break that separation:
 *
 * 1. **Writes are narrow.** The append tool needs an `owner-private`
 *    audience; a conversation audience may read the diary but never write to
 *    it.
 * 2. **The provenance gate is the only gate.** The tool does not pre-check
 *    the origin, so an `untrusted` entry must still be refused — by the
 *    repository — and refused in the uniform, non-throwing tool-error shape.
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

const OTHER_AGENT: ToolContextLike = {
  agentId: "agent-b",
  memoryAudience: { kind: "owner-private", agentId: "agent-b" },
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

/** Assert a successful result and return its details. */
function ok<T>(result: { details: unknown }): T {
  const details = result.details as Record<string, unknown>;
  assert.ok(
    !("error" in details),
    `expected a successful result, got: ${JSON.stringify(details)}`,
  );
  return details as T;
}

/** Assert a failed result and return its error. */
function failed(result: { details: unknown }): string {
  const details = result.details as Record<string, unknown>;
  assert.ok("error" in details, `expected a failure, got: ${JSON.stringify(details)}`);
  return String(details.error);
}

type AppendDetails = { appended: boolean; id: string; date: string };

type ReadDetails = {
  view: "index" | "bodies";
  entries: { id: string; date: string; source: string; origin: string; text: string }[];
  total: number;
  missing: string[];
  scores: Record<string, number>;
};

// ---------------------------------------------------------------------------
// Append.
// ---------------------------------------------------------------------------

test("memory_diary_append stores an entry and reports its id and date", async () => {
  const backend = await makeBackend();
  const tool = createDiaryAppendTool(deps(backend));

  const result = await tool(OWNER).execute("call-1", {
    text: "今天把日记层的存储契约写完了。",
    date: "2026-01-01",
    source: "flush",
  });

  const details = ok<AppendDetails>(result);
  assert.equal(details.appended, true);
  assert.equal(details.date, "2026-01-01");

  const stored = await backend.diary.get("agent-a", details.id);
  assert.equal(stored?.text, "今天把日记层的存储契约写完了。");
  assert.equal(stored?.origin, "owner");
  assert.equal(stored?.source, "flush");
});

test("memory_diary_append defaults the date to the machine's local calendar", async () => {
  const backend = await makeBackend();
  const tool = createDiaryAppendTool(deps(backend));

  const result = await tool(OWNER).execute("call-1", { text: "没有写日期的一天。" });

  const details = ok<AppendDetails>(result);
  assert.equal(details.date, localDate());
});

test("memory_diary_append refuses a turn that may only read", async () => {
  const backend = await makeBackend();
  const tool = createDiaryAppendTool(deps(backend));

  const result = await tool(CONVERSATION).execute("call-1", { text: "不该写进去。" });

  assert.match(failed(result), /owner-private/);
  assert.equal(await backend.diary.count("agent-a"), 0);
});

test("memory_diary_append refuses a turn with no host-minted audience", async () => {
  const backend = await makeBackend();
  const tool = createDiaryAppendTool(deps(backend));

  const result = await tool({ agentId: "agent-a" }).execute("call-1", { text: "没有 audience。" });

  assert.match(failed(result), /audience/);
  assert.equal(await backend.diary.count("agent-a"), 0);
});

test("memory_diary_append refuses an untrusted entry at the storage boundary", async () => {
  const backend = await makeBackend();
  const tool = createDiaryAppendTool(deps(backend));

  const result = await tool(OWNER).execute("call-1", {
    text: "从网页上抄来的一段。",
    origin: "untrusted" as never,
  });

  assert.match(failed(result), /untrusted/);
  assert.equal(await backend.diary.count("agent-a"), 0);
});

test("memory_diary_append refuses empty text and over-long text", async () => {
  const backend = await makeBackend();
  const tool = createDiaryAppendTool(deps(backend));

  const empty = await tool(OWNER).execute("call-1", { text: "   " });
  assert.match(failed(empty), /empty/);

  const tooLong = await tool(OWNER).execute("call-2", { text: "x".repeat(CONFIG.maxRecordChars + 1) });
  assert.match(failed(tooLong), /above the .* limit/);

  assert.equal(await backend.diary.count("agent-a"), 0);
});

// ---------------------------------------------------------------------------
// Read.
// ---------------------------------------------------------------------------

test("memory_diary_read returns an index-first directory, newest first", async () => {
  const backend = await makeBackend();
  await backend.diary.insert(
    makeDiaryEntry({ id: "d-1", agentId: "agent-a", date: "2026-01-01", text: "第一天" }),
  );
  await backend.diary.insert(
    makeDiaryEntry({ id: "d-2", agentId: "agent-a", date: "2026-01-03", text: "第三天" }),
  );
  await backend.diary.insert(
    makeDiaryEntry({ id: "d-3", agentId: "agent-a", date: "2026-01-02", text: "第二天" }),
  );

  const tool = createDiaryReadTool(deps(backend));
  const result = await tool(CONVERSATION).execute("call-1", {});
  const details = ok<ReadDetails>(result);

  assert.equal(details.view, "index");
  assert.deepEqual(details.entries.map((entry) => entry.id), ["d-2", "d-3", "d-1"]);
  assert.equal(details.total, 3);
  assert.match(textOf(result), /2026-01-03/);
});

test("memory_diary_read filters by date range and honours the order", async () => {
  const backend = await makeBackend();
  for (const [id, date] of [
    ["d-1", "2026-01-01"],
    ["d-2", "2026-01-02"],
    ["d-3", "2026-01-03"],
  ] as const) {
    await backend.diary.insert(makeDiaryEntry({ id, agentId: "agent-a", date }));
  }

  const tool = createDiaryReadTool(deps(backend));

  const ranged = await tool(CONVERSATION).execute("call-1", {
    dateFrom: "2026-01-02",
    dateTo: "2026-01-03",
    order: "asc",
  });
  const rangedDetails = ok<ReadDetails>(ranged);
  assert.deepEqual(rangedDetails.entries.map((entry) => entry.id), ["d-2", "d-3"]);

  const limited = await tool(CONVERSATION).execute("call-2", { limit: 2 });
  const limitedDetails = ok<ReadDetails>(limited);
  assert.equal(limitedDetails.entries.length, 2);
});

test("memory_diary_read returns full bodies for the ids the model picked", async () => {
  const backend = await makeBackend();
  await backend.diary.insert(
    makeDiaryEntry({
      id: "d-1",
      agentId: "agent-a",
      date: "2026-01-01",
      text: "这是一段很长的日记正文，".repeat(10),
    }),
  );

  const tool = createDiaryReadTool(deps(backend));

  const index = await tool(CONVERSATION).execute("call-1", {});
  const indexDetails = ok<ReadDetails>(index);
  // The directory view is cheap: the body is cut.
  assert.ok((indexDetails.entries[0]?.text.length ?? 0) <= 80);

  const bodies = await tool(CONVERSATION).execute("call-2", { ids: ["d-1"] });
  const bodiesDetails = ok<ReadDetails>(bodies);
  assert.equal(bodiesDetails.view, "bodies");
  assert.ok((bodiesDetails.entries[0]?.text.length ?? 0) > 80);
  assert.match(textOf(bodies), /这是一段很长的日记正文/);
});

test("memory_diary_read names the ids it could not resolve instead of dropping them", async () => {
  const backend = await makeBackend();
  await backend.diary.insert(
    makeDiaryEntry({ id: "d-1", agentId: "agent-a", date: "2026-01-01" }),
  );

  const tool = createDiaryReadTool(deps(backend));
  const result = await tool(CONVERSATION).execute("call-1", { ids: ["d-1", "nope"] });
  const details = ok<ReadDetails>(result);

  assert.deepEqual(details.entries.map((entry) => entry.id), ["d-1"]);
  assert.deepEqual(details.missing, ["nope"]);
});

test("memory_diary_read refuses a turn with no host-minted audience", async () => {
  const backend = await makeBackend();
  const tool = createDiaryReadTool(deps(backend));

  const result = await tool({ agentId: "agent-a" }).execute("call-1", {});

  assert.match(failed(result), /audience/);
});

test("the diary never leaks across agents", async () => {
  const backend = await makeBackend();
  await backend.diary.insert(
    makeDiaryEntry({ id: "d-1", agentId: "agent-a", date: "2026-01-01", text: "只属于 agent-a" }),
  );

  const tool = createDiaryReadTool(deps(backend));

  // Another agent sees an empty diary, not agent-a's.
  const other = await tool(OTHER_AGENT).execute("call-1", {});
  const otherDetails = ok<ReadDetails>(other);
  assert.equal(otherDetails.total, 0);

  // And asking for another agent's id by name does not hand it over.
  const steal = await tool(OTHER_AGENT).execute("call-2", { ids: ["d-1"] });
  const stealDetails = ok<ReadDetails>(steal);
  assert.equal(stealDetails.entries.length, 0);
  assert.deepEqual(stealDetails.missing, ["d-1"]);
});

// ---------------------------------------------------------------------------
// Semantic search + forgetting curve.
// ---------------------------------------------------------------------------

/** Fixed reference date so these tests never depend on the machine clock. */
const TODAY = "2026-02-10";
/** Exactly 60 days before TODAY (crosses a year boundary). */
const OLD_DATE = "2025-12-12";

test("memory_diary_read query finds matching entries and ranks the fresh one first", async () => {
  const backend = await makeBackend();
  // Identical query terms in both texts give identical BM25, so relevance is
  // 1 for both and the ranking isolates the forgetting curve alone.
  await backend.diary.insert(
    makeDiaryEntry({
      id: "d-old",
      agentId: "agent-a",
      date: OLD_DATE,
      text: "语义检索：六十天前写下的日记",
    }),
  );
  await backend.diary.insert(
    makeDiaryEntry({
      id: "d-today",
      agentId: "agent-a",
      date: TODAY,
      text: "语义检索：今天写下的日记",
    }),
  );
  await backend.diary.insert(
    makeDiaryEntry({
      id: "d-noise",
      agentId: "agent-a",
      date: TODAY,
      text: "完全不相干的一段话",
    }),
  );

  const tool = createDiaryReadTool(deps(backend));
  const result = await tool({ ...CONVERSATION, today: TODAY }).execute("call-1", {
    query: "语义检索",
  });
  const details = ok<ReadDetails>(result);
  const body = textOf(result);

  assert.equal(details.view, "index");
  assert.deepEqual(details.entries.map((entry) => entry.id), ["d-today", "d-old"]);
  assert.equal(details.total, 2);
  // 60 days with the default 30-day half-life: 0.5 ^ 2 = 0.25.
  assert.ok(Math.abs((details.scores["d-today"] ?? 0) - 1) < 0.001);
  assert.ok(Math.abs((details.scores["d-old"] ?? 0) - 0.25) < 0.001);
  assert.ok(body.includes("score: 1.00"));
  assert.ok(body.includes("score: 0.25"));
  assert.doesNotMatch(body, /d-noise/);
});

test("memory_diary_read query can be restricted to a date range", async () => {
  const backend = await makeBackend();
  await backend.diary.insert(
    makeDiaryEntry({
      id: "d-old",
      agentId: "agent-a",
      date: OLD_DATE,
      text: "语义检索：一月写下的日记",
    }),
  );
  await backend.diary.insert(
    makeDiaryEntry({
      id: "d-new",
      agentId: "agent-a",
      date: "2026-01-20",
      text: "语义检索：一月下旬写下的日记",
    }),
  );

  const tool = createDiaryReadTool(deps(backend));
  const result = await tool({ ...CONVERSATION, today: TODAY }).execute("call-1", {
    query: "语义检索",
    dateFrom: "2026-01-15",
    dateTo: "2026-01-31",
  });
  const details = ok<ReadDetails>(result);

  // The old entry matches the query too, but it is outside the range.
  assert.deepEqual(details.entries.map((entry) => entry.id), ["d-new"]);
});

test("the limit is applied after scoring, not before", async () => {
  const backend = await makeBackend();
  // The old entry matches the query *better* (more query tokens), so a
  // BM25-ordered cut would keep it and drop the fresh one. The forgetting
  // curve reverses their order, so the limit must be applied after scoring.
  await backend.diary.insert(
    makeDiaryEntry({
      id: "d-old",
      agentId: "agent-a",
      date: OLD_DATE,
      text: "记忆归档",
    }),
  );
  await backend.diary.insert(
    makeDiaryEntry({
      id: "d-new",
      agentId: "agent-a",
      date: TODAY,
      text: "只提到记忆",
    }),
  );

  const tool = createDiaryReadTool(deps(backend));
  const result = await tool({ ...CONVERSATION, today: TODAY }).execute("call-1", {
    query: "记忆归档",
    limit: 1,
  });
  const details = ok<ReadDetails>(result);

  assert.equal(details.total, 1);
  assert.equal(details.entries[0]?.id, "d-new");
});

test("scoreDiaryEntries applies a multiplicative half-life to the date field", () => {
  // createdAt is deliberately "fresh" as a timestamp: only the date drives age.
  const entry = makeDiaryEntry({
    id: "d-half",
    agentId: "agent-a",
    date: "2026-01-01",
    createdAt: "2026-02-10T00:00:00.000Z",
  });
  const entries = new Map([["d-half", entry]]);
  const matches = [{ entryId: "d-half", bm25: -1000 }];

  // The query matches the entry's whole text, so the absolute relevance is 1
  // and score === recency. 40 days before the reference with a 40-day
  // half-life is exactly one half-life: ~0.5.
  const query = entry.text;
  const half = scoreDiaryEntries(matches, entries, {
    query,
    today: "2026-02-10",
    halfLifeDays: 40,
  });
  assert.equal(half.length, 1);
  assert.ok(Math.abs((half[0]?.score ?? 0) - 0.5) < 0.05);
  assert.ok(Math.abs((half[0]?.recency ?? 0) - 0.5) < 0.05);

  // Default half-life (30 days): 30 days old -> 0.5, 60 days old -> 0.25.
  const thirty = scoreDiaryEntries(matches, entries, { query, today: "2026-01-31" });
  assert.ok(Math.abs((thirty[0]?.score ?? 0) - 0.5) < 0.001);
  const sixty = scoreDiaryEntries(matches, entries, { query, today: "2026-03-02" });
  assert.ok(Math.abs((sixty[0]?.score ?? 0) - 0.25) < 0.001);

  // A future date clamps to zero age: recency stays 1.
  const future = scoreDiaryEntries(matches, entries, { query, today: "2025-12-01" });
  assert.equal(future[0]?.recency, 1);

  // No minScore cutoff: even a year-old explicitly matched hit is returned.
  const ancient = scoreDiaryEntries(matches, entries, { query, today: "2027-01-01" });
  assert.equal(ancient.length, 1);
  assert.ok((ancient[0]?.score ?? 0) > 0);
  assert.ok((ancient[0]?.score ?? 1) < 0.001);
});

test("memory_diary_read ids win over query and return full bodies", async () => {
  const backend = await makeBackend();
  const long = "被点名的正文，".repeat(20);
  await backend.diary.insert(
    makeDiaryEntry({ id: "d-1", agentId: "agent-a", date: TODAY, text: long }),
  );

  const tool = createDiaryReadTool(deps(backend));
  const result = await tool({ ...CONVERSATION, today: TODAY }).execute("call-1", {
    ids: ["d-1"],
    query: "被点名",
  });
  const details = ok<ReadDetails>(result);

  assert.equal(details.view, "bodies");
  assert.equal(details.entries[0]?.text, long);
  assert.deepEqual(details.scores, {});
  assert.doesNotMatch(textOf(result), /score:/);
});

test("memory_diary_read query returns a scored directory, not full bodies", async () => {
  const backend = await makeBackend();
  const long = "查询命中的正文，".repeat(20);
  await backend.diary.insert(
    makeDiaryEntry({ id: "d-1", agentId: "agent-a", date: TODAY, text: long }),
  );

  const tool = createDiaryReadTool(deps(backend));
  const result = await tool({ ...CONVERSATION, today: TODAY }).execute("call-1", {
    query: "查询命中",
  });
  const details = ok<ReadDetails>(result);
  const body = textOf(result);

  assert.equal(details.view, "index");
  assert.ok((details.entries[0]?.text.length ?? 0) <= 80);
  assert.ok(!body.includes(long));
  assert.equal(typeof details.scores["d-1"], "number");
  assert.ok(body.includes("score: 1.00"));
});

test("memory_diary_read date-range browsing ignores the forgetting curve", async () => {
  const backend = await makeBackend();
  await backend.diary.insert(
    makeDiaryEntry({ id: "d-old", agentId: "agent-a", date: OLD_DATE, text: "语义检索 六十天前" }),
  );
  await backend.diary.insert(
    makeDiaryEntry({ id: "d-today", agentId: "agent-a", date: TODAY, text: "语义检索 今天" }),
  );

  const tool = createDiaryReadTool(deps(backend));
  const result = await tool({ ...CONVERSATION, today: TODAY }).execute("call-1", {
    dateFrom: OLD_DATE,
    dateTo: OLD_DATE,
  });
  const details = ok<ReadDetails>(result);

  // Pointing at a 60-day-old day still returns that day, with no scores at all.
  assert.equal(details.view, "index");
  assert.deepEqual(details.entries.map((entry) => entry.id), ["d-old"]);
  assert.deepEqual(details.scores, {});
  assert.doesNotMatch(textOf(result), /score:/);
  assert.match(textOf(result), /2025-12-12/);
});

test("memory_diary_read query never leaks another agent's entries", async () => {
  const backend = await makeBackend();
  await backend.diary.insert(
    makeDiaryEntry({
      id: "d-1",
      agentId: "agent-a",
      date: TODAY,
      text: "只属于 agent-a 的语义检索日记",
    }),
  );

  const tool = createDiaryReadTool(deps(backend));
  const mine = await tool({ ...CONVERSATION, today: TODAY }).execute("call-1", {
    query: "语义检索",
  });
  assert.equal(ok<ReadDetails>(mine).total, 1);

  const other = await tool({ ...OTHER_AGENT, today: TODAY }).execute("call-2", {
    query: "语义检索",
  });
  const otherDetails = ok<ReadDetails>(other);
  assert.equal(otherDetails.total, 0);
  assert.deepEqual(otherDetails.scores, {});
});
