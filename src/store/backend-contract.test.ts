import assert from "node:assert/strict";
import { test } from "node:test";

import { makeAtom, makeCandidate, makeEpisode, makeJournalEntry, makePage, makeRawEvent } from "./fixtures.js";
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
}
