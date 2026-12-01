import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// The `.js` -> `.ts` specifier resolution is handled once for the whole test
// run by scripts/test-loader.mjs, wired up through the `test` script in
// package.json. Individual test files therefore import normally.
import { SqliteBackend } from "./sqlite-backend.js";
import { makeAtom, makeCandidate, makeEpisode, makeJournalEntry, makePage, makeRawEvent } from "./fixtures.js";

type Backend = InstanceType<typeof SqliteBackend>;

async function withBackend(
  fn: (backend: Backend, dataDir: string) => Promise<void>,
): Promise<void> {
  const dataDir = await mkdtemp(join(tmpdir(), "jerry-memory-sqlite-"));
  const backend = new SqliteBackend(dataDir);
  try {
    await fn(backend, dataDir);
  } finally {
    await backend.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}

test("events: write, list back, mirror, and agent isolation", async () => {
  await withBackend(async (backend, dataDir) => {
    const event = makeRawEvent({ id: "evt-isolation-a" });
    await backend.events.append(event);

    assert.deepEqual(await backend.events.list("agent-a"), [event]);
    assert.deepEqual(await backend.events.get("agent-a", event.id), event);
    assert.equal(await backend.events.count("agent-a"), 1);

    const mirror = await readFile(join(dataDir, "events.jsonl"), "utf8");
    assert.equal(mirror.trim().split("\n").length, 1);
    assert.deepEqual(JSON.parse(mirror.trim()), event);

    assert.deepEqual(await backend.events.list("agent-b"), []);
    assert.equal(await backend.events.get("agent-b", event.id), null);
    assert.equal(await backend.events.count("agent-b"), 0);
  });
});

test("matchAtoms finds an atom by CJK and latin queries", async () => {
  await withBackend(async (backend) => {
    const atom = makeAtom({ id: "atom-cjk", text: "jerry 不吃辣" });
    await backend.atoms.insertAtom(atom);

    for (const query of ["辣", "不吃辣", "jerry"]) {
      const matches = await backend.atoms.matchAtoms("agent-a", query);
      assert.ok(
        matches.some((match) => match.atomId === atom.id),
        `expected a match for query "${query}"`,
      );
      assert.ok(matches.every((match) => typeof match.bm25 === "number"));
    }

    // Empty queries must not reach FTS5 at all.
    assert.deepEqual(await backend.atoms.matchAtoms("agent-a", ""), []);
    assert.deepEqual(await backend.atoms.matchAtoms("agent-a", "   "), []);
  });
});

test("build -> write -> FTS search -> delete: superseded/retired atoms leave the index", async () => {
  await withBackend(async (backend) => {
    const atom = makeAtom({ id: "atom-lifecycle", text: "不吃辣" });
    await backend.atoms.insertAtom(atom);

    assert.ok(
      (await backend.atoms.matchAtoms("agent-a", "辣")).some(
        (match) => match.atomId === atom.id,
      ),
    );

    await backend.atoms.updateAtom({ ...atom, status: "superseded" });
    assert.equal(
      (await backend.atoms.matchAtoms("agent-a", "辣")).some(
        (match) => match.atomId === atom.id,
      ),
      false,
    );
    // The fact leaves recall but stays queryable as history.
    assert.equal((await backend.atoms.getAtom("agent-a", atom.id))?.status, "superseded");

    await backend.atoms.updateAtom({ ...atom, status: "retired" });
    assert.equal(
      (await backend.atoms.matchAtoms("agent-a", "辣")).some(
        (match) => match.atomId === atom.id,
      ),
      false,
    );

    // A non-active atom is never indexed even when inserted directly.
    await backend.atoms.insertAtom(
      makeAtom({ id: "atom-born-retired", text: "不吃辣", status: "retired" }),
    );
    assert.deepEqual(await backend.atoms.matchAtoms("agent-a", "辣"), []);
  });
});

test("matchAtoms never leaks another agent's atom", async () => {
  await withBackend(async (backend) => {
    const aAtom = makeAtom({ id: "atom-a-only", agentId: "agent-a", text: "不吃辣" });
    await backend.atoms.insertAtom(aAtom);

    assert.ok(
      (await backend.atoms.matchAtoms("agent-a", "辣")).some(
        (match) => match.atomId === aAtom.id,
      ),
    );
    assert.deepEqual(await backend.atoms.matchAtoms("agent-b", "辣"), []);

    await backend.atoms.insertAtom(
      makeAtom({ id: "atom-b-only", agentId: "agent-b", text: "忌口 辣" }),
    );
    const bMatches = await backend.atoms.matchAtoms("agent-b", "辣");
    assert.ok(bMatches.some((match) => match.atomId === "atom-b-only"));
    assert.ok(bMatches.every((match) => match.atomId !== aAtom.id));
  });
});

test("migrations are idempotent: reopening keeps data intact", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jerry-memory-sqlite-"));
  try {
    const first = new SqliteBackend(dataDir);
    await first.events.append(makeRawEvent({ id: "evt-idem" }));
    await first.atoms.insertAtom(makeAtom({ id: "atom-idem", text: "不吃辣" }));
    await first.close();

    const second = new SqliteBackend(dataDir);
    try {
      assert.equal(await second.events.count("agent-a"), 1);
      assert.equal((await second.atoms.getAtom("agent-a", "atom-idem"))?.id, "atom-idem");
      assert.ok(
        (await second.atoms.matchAtoms("agent-a", "辣")).some(
          (match) => match.atomId === "atom-idem",
        ),
      );
    } finally {
      await second.close();
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("events.jsonl replays the DB after the sqlite file is deleted", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jerry-memory-sqlite-"));
  try {
    const first = new SqliteBackend(dataDir);
    const e1 = makeRawEvent({ id: "evt-replay-1" });
    const e2 = makeRawEvent({
      id: "evt-replay-2",
      sessionKey: "session-2",
      role: "assistant",
      text: "好的，已记下",
    });
    await first.events.append(e1);
    await first.events.append(e2);
    await first.close();

    await unlink(join(dataDir, "memory.sqlite"));
    await rm(join(dataDir, "memory.sqlite-wal"), { force: true });
    await rm(join(dataDir, "memory.sqlite-shm"), { force: true });

    const second = new SqliteBackend(dataDir);
    try {
      assert.equal(await second.events.count("agent-a"), 0);
      assert.equal(await second.replayEventsFromMirror(), 2);

      const listed = await second.events.list("agent-a");
      assert.equal(listed.length, 2);
      const byId = new Map(listed.map((event) => [event.id, event]));
      assert.deepEqual(byId.get("evt-replay-1"), e1);
      assert.deepEqual(byId.get("evt-replay-2"), e2);

      // Replaying again does not duplicate or re-count rows.
      assert.equal(await second.replayEventsFromMirror(), 0);
      assert.equal(await second.events.count("agent-a"), 2);
    } finally {
      await second.close();
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("listIndexedAtomIds agrees with the active atoms table", async () => {
  await withBackend(async (backend) => {
    await backend.atoms.insertAtom(makeAtom({ id: "idx-1", text: "不吃辣" }));
    await backend.atoms.insertAtom(
      makeAtom({ id: "idx-2", text: "爱吃甜", triggers: [] }),
    );
    await backend.atoms.insertAtom(
      makeAtom({ id: "idx-3", text: "旧事实", status: "superseded" }),
    );
    await backend.atoms.insertAtom(
      makeAtom({ id: "idx-4", agentId: "agent-b", text: "不吃辣" }),
    );

    const indexed = (await backend.atoms.listIndexedAtomIds("agent-a")).sort();
    const active = (await backend.atoms.listAtoms("agent-a", { status: "active" }))
      .map((atom) => atom.id)
      .sort();
    assert.deepEqual(indexed, active);
    assert.deepEqual(indexed, ["idx-1", "idx-2"]);
    assert.deepEqual((await backend.atoms.listIndexedAtomIds("agent-b")).sort(), ["idx-4"]);
  });
});

test("matchAtoms quotes tokens so FTS5 operator-like input stays inert", async () => {
  await withBackend(async (backend) => {
    const atom = makeAtom({ id: "atom-operators", text: "jerry 不吃辣" });
    await backend.atoms.insertAtom(atom);

    for (const query of ['"辣"', "辣 OR 甜", "*", "NOT 辣", "jerry NEAR 辣"]) {
      const matches = await backend.atoms.matchAtoms("agent-a", query);
      assert.ok(Array.isArray(matches), `query "${query}" should not throw`);
    }
    assert.ok(
      (await backend.atoms.matchAtoms("agent-a", '辣 OR "')).some(
        (match) => match.atomId === atom.id,
      ),
    );
    assert.deepEqual(await backend.atoms.matchAtoms("agent-a", "*"), []);
  });
});

test("mirror replay skips malformed lines", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jerry-memory-sqlite-"));
  const backend = new SqliteBackend(dataDir);
  try {
    await writeFile(
      join(dataDir, "events.jsonl"),
      [
        "not json at all",
        '{"id":1}',
        JSON.stringify(makeRawEvent({ id: "evt-valid" })),
        "",
        "[1,2,3]",
      ].join("\n"),
      "utf8",
    );
    assert.equal(await backend.replayEventsFromMirror(), 1);
    assert.equal(await backend.events.count("agent-a"), 1);
    assert.equal((await backend.events.get("agent-a", "evt-valid"))?.id, "evt-valid");
  } finally {
    await backend.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("all remaining repositories round-trip with agent isolation", async () => {
  await withBackend(async (backend) => {
    const candidate = makeCandidate({ id: "cand-1" });
    await backend.atoms.insertCandidate(candidate);
    assert.deepEqual(await backend.atoms.getCandidate("agent-a", "cand-1"), candidate);
    await backend.atoms.updateCandidateState("agent-a", "cand-1", "promoted");
    assert.equal((await backend.atoms.getCandidate("agent-a", "cand-1"))?.state, "promoted");
    assert.equal(await backend.atoms.getCandidate("agent-b", "cand-1"), null);
    assert.equal((await backend.atoms.listCandidates("agent-a", "promoted")).length, 1);

    const episode = makeEpisode({ id: "ep-1", projectKeys: ["p1"] });
    await backend.episodes.insert(episode);
    assert.deepEqual(await backend.episodes.get("agent-a", "ep-1"), episode);
    assert.equal((await backend.episodes.findActive("agent-a", ["p1"]))?.id, "ep-1");

    const page = makePage({ id: "page-1", episodeId: "ep-1" });
    const stored = await backend.pages.upsert(page);
    assert.equal(stored.version, 1);
    const again = await backend.pages.upsert({ ...page, id: "ignored", title: "忌口 v2" });
    assert.equal(again.id, "page-1");
    assert.equal(again.version, 2);
    assert.equal((await backend.pages.getByKey("agent-a", "忌口"))?.title, "忌口 v2");
    assert.equal((await backend.pages.list("agent-a", { episodeId: "ep-1" })).length, 1);
    assert.equal(await backend.pages.get("agent-b", "page-1"), null);

    const journal = makeJournalEntry({ id: "jrn-1" });
    await backend.journal.append(journal);
    assert.deepEqual((await backend.journal.list("agent-a"))[0], journal);
    assert.deepEqual(await backend.journal.list("agent-b"), []);
  });
});
