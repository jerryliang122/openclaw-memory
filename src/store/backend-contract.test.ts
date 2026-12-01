import assert from "node:assert/strict";
import { test } from "node:test";

import { makeAtom, makeCandidate, makeDiaryEntry, makeEpisode, makeJournalEntry, makePage, makeRawEvent } from "./fixtures.js";
import { ProvenanceRejectionError } from "./provenance.js";
import type { MemoryBackend } from "./repositories.js";

/**
 * Conformance suite shared by every backend implementation.
 *
 * A test written against this suite keeps its meaning whichever backend it
 * runs on. This is what makes the in-memory backend a trustworthy test
 * double: it is not a loose approximation of the SQLite one, it is held to
 * the same contract.
 *
 * @param name backend name, used in the test title
 * @param create factory that produces a fresh, empty backend
 */
export function describeBackendContract(
  name: string,
  create: () => Promise<{ backend: MemoryBackend; cleanup: () => Promise<void> }>,
): void {
  test(`${name}: events round-trip and stay agent-scoped`, async () => {
    const { backend, cleanup } = await create();
    try {
      const event = makeRawEvent({ id: "evt-1", agentId: "agent-a" });
      await backend.events.append(event);

      const listed = await backend.events.list("agent-a");
      assert.equal(listed.length, 1);
      assert.equal(listed[0]?.id, "evt-1");

      // Agent isolation: agent B sees nothing.
      const other = await backend.events.list("agent-b");
      assert.equal(other.length, 0);
      assert.equal(await backend.events.get("agent-b", "evt-1"), null);
      // Compared by value: a backend may rebuild the row rather than return
      // the identical object reference.
      assert.deepEqual(await backend.events.get("agent-a", "evt-1"), event);
      assert.equal(await backend.events.count("agent-a"), 1);
    } finally {
      await cleanup();
    }
  });

  test(`${name}: a missing row is null, not an empty result`, async () => {
    const { backend, cleanup } = await create();
    try {
      assert.equal(await backend.events.get("agent-a", "nope"), null);
      assert.equal(await backend.atoms.getAtom("agent-a", "nope"), null);
      assert.equal(await backend.atoms.getCandidate("agent-a", "nope"), null);
      assert.equal(await backend.episodes.get("agent-a", "nope"), null);
      assert.equal(await backend.pages.get("agent-a", "nope"), null);
      assert.equal(await backend.pages.getByKey("agent-a", "nope"), null);
    } finally {
      await cleanup();
    }
  });

  test(`${name}: atoms round-trip and lexical search finds them`, async () => {
    const { backend, cleanup } = await create();
    try {
      const atom = makeAtom({
        id: "atom-1",
        agentId: "agent-a",
        text: "jerry 不吃辣",
        aliases: ["leo"],
        triggers: ["辣"],
      });
      await backend.atoms.insertAtom(atom);

      const stored = await backend.atoms.getAtom("agent-a", "atom-1");
      assert.equal(stored?.text, "jerry 不吃辣");
      assert.deepEqual(stored?.triggers, ["辣"]);

      // A CJK query must match through the shared tokenizer.
      const cjk = await backend.atoms.matchAtoms("agent-a", "辣");
      assert.equal(cjk.length, 1);
      assert.equal(cjk[0]?.atomId, "atom-1");

      // A latin query through the alias must match too.
      const latin = await backend.atoms.matchAtoms("agent-a", "leo");
      assert.equal(latin.length, 1);
      assert.equal(latin[0]?.atomId, "atom-1");
    } finally {
      await cleanup();
    }
  });

  test(`${name}: lexical search never crosses the agent boundary`, async () => {
    const { backend, cleanup } = await create();
    try {
      await backend.atoms.insertAtom(makeAtom({ id: "atom-a", agentId: "agent-a", text: "jerry 不吃辣" }));
      await backend.atoms.insertAtom(makeAtom({ id: "atom-b", agentId: "agent-b", text: "jerry 不吃辣" }));

      const forA = await backend.atoms.matchAtoms("agent-a", "辣");
      assert.equal(forA.length, 1);
      assert.equal(forA[0]?.atomId, "atom-a");

      const forB = await backend.atoms.matchAtoms("agent-b", "辣");
      assert.equal(forB.length, 1);
      assert.equal(forB[0]?.atomId, "atom-b");
    } finally {
      await cleanup();
    }
  });

  test(`${name}: superseded atoms leave the index but stay queryable`, async () => {
    const { backend, cleanup } = await create();
    try {
      await backend.atoms.insertAtom(makeAtom({ id: "atom-1", agentId: "agent-a", text: "jerry 不吃辣" }));
      assert.equal((await backend.atoms.matchAtoms("agent-a", "辣")).length, 1);

      // Supersede: the old value must stop matching but remain retrievable.
      await backend.atoms.updateAtom(
        makeAtom({
          id: "atom-1",
          agentId: "agent-a",
          text: "jerry 不吃辣",
          status: "superseded",
          supersededBy: "atom-2",
        }),
      );
      assert.equal((await backend.atoms.matchAtoms("agent-a", "辣")).length, 0);

      // Still queryable — the history is not destroyed.
      const old = await backend.atoms.getAtom("agent-a", "atom-1");
      assert.equal(old?.status, "superseded");
      assert.equal(old?.supersededBy, "atom-2");

      // And the index listing agrees: only active atoms are indexed.
      const indexed = await backend.atoms.listIndexedAtomIds("agent-a");
      assert.deepEqual(indexed, []);
    } finally {
      await cleanup();
    }
  });

  test(`${name}: candidates track their lifecycle state`, async () => {
    const { backend, cleanup } = await create();
    try {
      const candidate = makeCandidate({ id: "cand-1", agentId: "agent-a" });
      await backend.atoms.insertCandidate(candidate);

      assert.equal((await backend.atoms.listCandidates("agent-a", "pending")).length, 1);
      await backend.atoms.updateCandidateState("agent-a", "cand-1", "promoted");
      assert.equal((await backend.atoms.listCandidates("agent-a", "pending")).length, 0);
      assert.equal((await backend.atoms.listCandidates("agent-a", "promoted")).length, 1);

      // Another agent cannot move it.
      await backend.atoms.updateCandidateState("agent-b", "cand-1", "dropped");
      assert.equal((await backend.atoms.getCandidate("agent-a", "cand-1"))?.state, "promoted");
    } finally {
      await cleanup();
    }
  });

  test(`${name}: episodes and pages round-trip`, async () => {
    const { backend, cleanup } = await create();
    try {
      const episode = makeEpisode({ id: "ep-1", agentId: "agent-a", title: "订餐厅" });
      await backend.episodes.insert(episode);
      assert.equal((await backend.episodes.get("agent-a", "ep-1"))?.title, "订餐厅");
      assert.equal((await backend.episodes.get("agent-b", "ep-1")), null);
      assert.equal((await backend.episodes.list("agent-a", { state: "open" })).length, 1);

      // findActive prefers an open episode of the same agent.
      const active = await backend.episodes.findActive("agent-a", []);
      assert.equal(active?.id, "ep-1");
      assert.equal(await backend.episodes.findActive("agent-b", []), null);

      const page = makePage({ id: "page-1", agentId: "agent-a", key: "忌口", episodeId: "ep-1" });
      await backend.pages.upsert(page);
      assert.equal((await backend.pages.getByKey("agent-a", "忌口"))?.id, "page-1");
      assert.equal((await backend.pages.list("agent-a", { episodeId: "ep-1" })).length, 1);
      assert.equal((await backend.pages.list("agent-b")).length, 0);

      // Upserting the same key bumps the version instead of duplicating.
      const updated = await backend.pages.upsert({ ...page, title: "忌口与过敏" });
      assert.equal(updated.version, 2);
      assert.equal((await backend.pages.list("agent-a")).length, 1);
    } finally {
      await cleanup();
    }
  });

  test(`${name}: the journal records every entry`, async () => {
    const { backend, cleanup } = await create();
    try {
      const entry = makeJournalEntry({ id: "jrn-1", agentId: "agent-a", subjectId: "atom-1" });
      await backend.journal.append(entry);

      const listed = await backend.journal.list("agent-a");
      assert.equal(listed.length, 1);
      assert.equal(listed[0]?.subjectId, "atom-1");
      assert.equal((await backend.journal.list("agent-a", { subjectId: "atom-1" })).length, 1);
      assert.equal((await backend.journal.list("agent-a", { subjectId: "other" })).length, 0);
      assert.equal((await backend.journal.list("agent-b")).length, 0);
    } finally {
      await cleanup();
    }
  });

  test(`${name}: an empty query matches nothing`, async () => {
    const { backend, cleanup } = await create();
    try {
      await backend.atoms.insertAtom(makeAtom({ id: "atom-1", agentId: "agent-a", text: "jerry 不吃辣" }));
      assert.deepEqual(await backend.atoms.matchAtoms("agent-a", ""), []);
      assert.deepEqual(await backend.atoms.matchAtoms("agent-a", "   "), []);
    } finally {
      await cleanup();
    }
  });

  test(`${name}: the provenance gate cannot be bypassed through the store`, async () => {
    const { backend, cleanup } = await create();
    try {
      // A tainted candidate must not reach the table even when the caller
      // calls the repository directly, without going through the gate. This
      // is what makes the gate structural rather than advisory.
      const tainted = makeCandidate({
        id: "cand-tainted",
        agentId: "agent-a",
        origin: "untrusted",
      });
      await assert.rejects(
        () => backend.atoms.insertCandidate(tainted),
        (error: unknown) => {
          assert.ok(error instanceof ProvenanceRejectionError);
          assert.equal(error.origin, "untrusted");
          return true;
        },
      );
      assert.equal(await backend.atoms.getCandidate("agent-a", "cand-tainted"), null);

      // Same for atoms: a tainted atom is refused at the storage boundary.
      const taintedAtom = makeAtom({
        id: "atom-tainted",
        agentId: "agent-a",
        origin: "untrusted",
      });
      await assert.rejects(() => backend.atoms.insertAtom(taintedAtom), ProvenanceRejectionError);
      assert.equal(await backend.atoms.getAtom("agent-a", "atom-tainted"), null);

      // And updating an existing atom into a tainted origin is refused too.
      await backend.atoms.insertAtom(makeAtom({ id: "atom-ok", agentId: "agent-a", origin: "owner" }));
      await assert.rejects(
        () =>
          backend.atoms.updateAtom(
            makeAtom({ id: "atom-ok", agentId: "agent-a", origin: "untrusted" }),
          ),
        ProvenanceRejectionError,
      );

      // The clean path still works.
      await backend.atoms.insertCandidate(makeCandidate({ id: "cand-clean", agentId: "agent-a" }));
      assert.equal(await backend.atoms.getCandidate("agent-a", "cand-clean") !== null, true);
    } finally {
      await cleanup();
    }
  });

  // -------------------------------------------------------------------------
  // The diary (L5).
  //
  // The diary is a parallel surface to the fact tree. These tests pin the
  // properties that keep the two apart — if a backend ever lets a diary entry
  // into lexical recall, or deduplicates two days of the same story, these
  // fail.
  // -------------------------------------------------------------------------

  test(`${name}: diary entries round-trip and stay agent-scoped`, async () => {
    const { backend, cleanup } = await create();
    try {
      const entry = makeDiaryEntry({
        id: "diary-1",
        agentId: "agent-a",
        date: "2026-01-01",
        text: "今天把存储层跑通了。",
        evidence: ["evt-1"],
      });
      await backend.diary.insert(entry);

      const stored = await backend.diary.get("agent-a", "diary-1");
      assert.equal(stored?.text, "今天把存储层跑通了。");
      assert.equal(stored?.date, "2026-01-01");
      assert.equal(stored?.source, "flush");
      assert.deepEqual(stored?.evidence, ["evt-1"]);

      // Agent isolation: agent B sees nothing.
      assert.equal((await backend.diary.list("agent-b")).length, 0);
      assert.equal(await backend.diary.get("agent-b", "diary-1"), null);
      assert.equal(await backend.diary.count("agent-b"), 0);
      assert.equal(await backend.diary.count("agent-a"), 1);
    } finally {
      await cleanup();
    }
  });

  test(`${name}: a missing diary row is null, not an empty result`, async () => {
    const { backend, cleanup } = await create();
    try {
      assert.equal(await backend.diary.get("agent-a", "nope"), null);
      assert.deepEqual(await backend.diary.list("agent-a"), []);
      assert.equal(await backend.diary.delete("agent-a", "nope"), false);
    } finally {
      await cleanup();
    }
  });

  test(`${name}: the diary is not searchable as facts`, async () => {
    const { backend, cleanup } = await create();
    try {
      await backend.diary.insert(
        makeDiaryEntry({ id: "diary-1", agentId: "agent-a", text: "今天讨论了记忆树投影" }),
      );
      await backend.atoms.insertAtom(
        makeAtom({ id: "atom-1", agentId: "agent-a", text: "jerry 决定用树投影" }),
      );

      // The fact index knows nothing about the diary.
      const matches = await backend.atoms.matchAtoms("agent-a", "投影");
      assert.equal(matches.length, 1);
      assert.equal(matches[0]?.atomId, "atom-1");

      // And the diary index knows nothing about the facts.
      const diaryMatches = await backend.diary.matchDiary("agent-a", "投影");
      assert.equal(diaryMatches.length, 1);
      assert.equal(diaryMatches[0]?.entryId, "diary-1");
    } finally {
      await cleanup();
    }
  });

  test(`${name}: the diary index tracks the diary table`, async () => {
    const { backend, cleanup } = await create();
    try {
      await backend.diary.insert(
        makeDiaryEntry({ id: "diary-1", agentId: "agent-a", text: "今天跑了端到端测试" }),
      );
      await backend.diary.insert(
        makeDiaryEntry({ id: "diary-2", agentId: "agent-a", text: "昨天修了树投影" }),
      );

      const indexed = await backend.diary.listIndexedDiaryIds("agent-a");
      const stored = (await backend.diary.list("agent-a")).map((entry) => entry.id);
      assert.deepEqual([...indexed].sort(), [...stored].sort());

      // A CJK query must match through the shared tokenizer.
      const matches = await backend.diary.matchDiary("agent-a", "端到端");
      assert.equal(matches.length, 1);
      assert.equal(matches[0]?.entryId, "diary-1");

      // Another agent's entries are invisible to the index.
      assert.equal((await backend.diary.matchDiary("agent-b", "端到端")).length, 0);
      assert.deepEqual(await backend.diary.listIndexedDiaryIds("agent-b"), []);
    } finally {
      await cleanup();
    }
  });

  test(`${name}: the diary search can be restricted to a date range`, async () => {
    const { backend, cleanup } = await create();
    try {
      await backend.diary.insert(
        makeDiaryEntry({ id: "d-1", agentId: "agent-a", date: "2026-01-01", text: "一月写的日记" }),
      );
      await backend.diary.insert(
        makeDiaryEntry({ id: "d-2", agentId: "agent-a", date: "2026-02-01", text: "二月写的日记" }),
      );

      // The shared token 「日记」 appears in both, so only the date range can
      // tell them apart.
      const all = await backend.diary.matchDiary("agent-a", "日记");
      assert.equal(all.length, 2);

      const ranged = await backend.diary.matchDiary("agent-a", "日记", {
        dateFrom: "2026-02-01",
        dateTo: "2026-02-28",
      });
      assert.equal(ranged.length, 1);
      assert.equal(ranged[0]?.entryId, "d-2");

      const upper = await backend.diary.matchDiary("agent-a", "日记", { dateTo: "2026-01-31" });
      assert.equal(upper.length, 1);
      assert.equal(upper[0]?.entryId, "d-1");
    } finally {
      await cleanup();
    }
  });

  test(`${name}: updating and deleting a diary entry keeps the index in step`, async () => {
    const { backend, cleanup } = await create();
    try {
      await backend.diary.insert(
        makeDiaryEntry({ id: "diary-1", agentId: "agent-a", text: "旧内容" }),
      );
      assert.equal((await backend.diary.matchDiary("agent-a", "旧内容")).length, 1);

      // The new text is searchable; the old text is not. The two texts share
      // no character, because the CJK tokenizer emits single characters as
      // well as bigrams — sharing even one character would be a match.
      await backend.diary.update(
        makeDiaryEntry({ id: "diary-1", agentId: "agent-a", text: "新章节" }),
      );
      assert.equal((await backend.diary.matchDiary("agent-a", "新章节")).length, 1);
      assert.equal((await backend.diary.matchDiary("agent-a", "旧内容")).length, 0);
      assert.deepEqual(await backend.diary.listIndexedDiaryIds("agent-a"), ["diary-1"]);

      // A deleted entry leaves the index too.
      assert.equal(await backend.diary.delete("agent-a", "diary-1"), true);
      assert.equal((await backend.diary.matchDiary("agent-a", "新章节")).length, 0);
      assert.deepEqual(await backend.diary.listIndexedDiaryIds("agent-a"), []);
    } finally {
      await cleanup();
    }
  });

  test(`${name}: the diary does not deduplicate`, async () => {
    const { backend, cleanup } = await create();
    try {
      // The same sentence on two different days is two entries. The promotion
      // pipeline's exact-signature dedup would merge them; the diary must not.
      await backend.diary.insert(
        makeDiaryEntry({ id: "diary-1", agentId: "agent-a", date: "2026-01-01", text: "吃了辣" }),
      );
      await backend.diary.insert(
        makeDiaryEntry({ id: "diary-2", agentId: "agent-a", date: "2026-01-02", text: "吃了辣" }),
      );

      const listed = await backend.diary.list("agent-a");
      assert.equal(listed.length, 2);
      assert.equal(await backend.diary.count("agent-a"), 2);
    } finally {
      await cleanup();
    }
  });

  test(`${name}: the diary filters by date range and orders newest-first by default`, async () => {
    const { backend, cleanup } = await create();
    try {
      await backend.diary.insert(
        makeDiaryEntry({ id: "diary-1", agentId: "agent-a", date: "2026-01-01", createdAt: "2026-01-01T01:00:00.000Z" }),
      );
      await backend.diary.insert(
        makeDiaryEntry({ id: "diary-2", agentId: "agent-a", date: "2026-01-02", createdAt: "2026-01-02T01:00:00.000Z" }),
      );
      await backend.diary.insert(
        makeDiaryEntry({ id: "diary-3", agentId: "agent-a", date: "2026-01-03", createdAt: "2026-01-03T01:00:00.000Z" }),
      );

      const desc = await backend.diary.list("agent-a");
      assert.deepEqual(desc.map((entry) => entry.id), ["diary-3", "diary-2", "diary-1"]);

      const asc = await backend.diary.list("agent-a", { order: "asc" });
      assert.deepEqual(asc.map((entry) => entry.id), ["diary-1", "diary-2", "diary-3"]);

      // A date range is inclusive on both ends.
      const ranged = await backend.diary.list("agent-a", {
        dateFrom: "2026-01-02",
        dateTo: "2026-01-03",
        order: "asc",
      });
      assert.deepEqual(ranged.map((entry) => entry.id), ["diary-2", "diary-3"]);

      // Within one date, `asc` reads chronologically.
      await backend.diary.insert(
        makeDiaryEntry({ id: "diary-4", agentId: "agent-a", date: "2026-01-02", createdAt: "2026-01-02T09:00:00.000Z" }),
      );
      const oneDay = await backend.diary.list("agent-a", {
        dateFrom: "2026-01-02",
        dateTo: "2026-01-02",
        order: "asc",
      });
      assert.deepEqual(oneDay.map((entry) => entry.id), ["diary-2", "diary-4"]);

      const limited = await backend.diary.list("agent-a", { limit: 2 });
      // Newest date first; within a date the newest entry first as well, so
      // diary-4 (later on 2026-01-02) precedes diary-2.
      assert.deepEqual(limited.map((entry) => entry.id), ["diary-3", "diary-4"]);
    } finally {
      await cleanup();
    }
  });

  test(`${name}: the diary refuses untrusted entries at the storage boundary`, async () => {
    const { backend, cleanup } = await create();
    try {
      const tainted = makeDiaryEntry({
        id: "diary-tainted",
        agentId: "agent-a",
        origin: "untrusted",
      });
      await assert.rejects(
        () => backend.diary.insert(tainted),
        (error: unknown) => {
          assert.ok(error instanceof ProvenanceRejectionError);
          assert.equal(error.origin, "untrusted");
          return true;
        },
      );
      assert.equal(await backend.diary.get("agent-a", "diary-tainted"), null);

      // Updating an entry into a tainted origin is refused too.
      await backend.diary.insert(makeDiaryEntry({ id: "diary-ok", agentId: "agent-a" }));
      await assert.rejects(
        () =>
          backend.diary.update(
            makeDiaryEntry({ id: "diary-ok", agentId: "agent-a", origin: "untrusted" }),
          ),
        ProvenanceRejectionError,
      );
    } finally {
      await cleanup();
    }
  });

  test(`${name}: a diary entry can be updated and deleted`, async () => {
    const { backend, cleanup } = await create();
    try {
      await backend.diary.insert(makeDiaryEntry({ id: "diary-1", agentId: "agent-a", text: "第一版" }));
      await backend.diary.update(
        makeDiaryEntry({ id: "diary-1", agentId: "agent-a", text: "改过的版本" }),
      );
      assert.equal((await backend.diary.get("agent-a", "diary-1"))?.text, "改过的版本");

      assert.equal(await backend.diary.delete("agent-a", "diary-1"), true);
      assert.equal(await backend.diary.get("agent-a", "diary-1"), null);
      assert.equal(await backend.diary.count("agent-a"), 0);
    } finally {
      await cleanup();
    }
  });
}
