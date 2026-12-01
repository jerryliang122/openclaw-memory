import assert from "node:assert/strict";
import { test } from "node:test";

import {
  SNAPSHOT_VERSION,
  exportSnapshot,
  importSnapshot,
  parseSnapshot,
} from "./snapshot.js";
import type { MemorySnapshot } from "./snapshot.js";
import { runDoctor } from "./doctor.js";
import type { DoctorCheck } from "./doctor.js";
import { createInMemoryBackend } from "../store/in-memory-backend.js";
import type { AtomRepository, DiaryRepository, MemoryBackend } from "../store/repositories.js";
import {
  makeAtom,
  makeDiaryEntry,
  makeEpisode,
  makeJournalEntry,
  makePage,
  makeRawEvent,
  T0,
  T1,
} from "../store/fixtures.js";
import type {
  AtomCard,
  DiaryEntry,
  Episode,
  EntityPage,
  JournalEntry,
  RawEvent,
} from "../model/types.js";
import { PERSISTABLE_ORIGINS } from "../store/provenance.js";
import { attachAtom } from "../store/tree.js";

/**
 * Production-operations tests (snapshot export/import and the doctor).
 *
 * These are the acceptance checks for backup and diagnosis: a snapshot must
 * be complete, agent-scoped, replayable, and unable to launder tainted
 * provenance; the doctor must separate broken recall from untidy state.
 */

const AGENT = "agent-a";
const OTHER_AGENT = "agent-b";

type Seed = {
  atoms: AtomCard[];
  episodes: Episode[];
  pages: EntityPage[];
  journal: JournalEntry[];
  events: RawEvent[];
  diary: DiaryEntry[];
};

async function withBackend(fn: (backend: MemoryBackend) => Promise<void>): Promise<void> {
  const backend = createInMemoryBackend();
  try {
    await fn(backend);
  } finally {
    await backend.close();
  }
}

/** Round-trip and cross-agent tests need two independent stores. */
async function withTwoBackends(
  fn: (source: MemoryBackend, target: MemoryBackend) => Promise<void>,
): Promise<void> {
  const source = createInMemoryBackend();
  const target = createInMemoryBackend();
  try {
    await fn(source, target);
  } finally {
    await source.close();
    await target.close();
  }
}

/** One of every record type, including a superseded atom for count checks. */
async function seed(backend: MemoryBackend, agentId: string, prefix: string): Promise<Seed> {
  const atoms: AtomCard[] = [
    makeAtom({
      id: `${prefix}-atom-1`,
      agentId,
      text: `${prefix} prefers mild food`,
      importance: 0.7,
      projectKeys: ["diet"],
      status: "active",
      createdAt: T0,
      updatedAt: T0,
    }),
    makeAtom({
      id: `${prefix}-atom-2`,
      agentId,
      text: `${prefix} used to like spicy food`,
      importance: 0.3,
      projectKeys: ["diet"],
      status: "superseded",
      createdAt: T0,
      updatedAt: T1,
    }),
  ];
  const episodes: Episode[] = [
    makeEpisode({
      id: `${prefix}-episode-1`,
      agentId,
      title: `${prefix} restaurant booking`,
      createdAt: T0,
      updatedAt: T1,
    }),
  ];
  const pages: EntityPage[] = [
    makePage({
      id: `${prefix}-page-1`,
      agentId,
      key: `${prefix}-diet`,
      title: `${prefix} diet`,
      episodeId: `${prefix}-episode-1`,
      atomIds: [`${prefix}-atom-1`],
      generatedAt: T0,
    }),
  ];
  const journal: JournalEntry[] = [
    makeJournalEntry({ id: `${prefix}-journal-1`, agentId, createdAt: T0 }),
    makeJournalEntry({ id: `${prefix}-journal-2`, agentId, action: "page_regen", createdAt: T1 }),
  ];
  const events: RawEvent[] = [
    makeRawEvent({ id: `${prefix}-event-1`, agentId, createdAt: T0 }),
    makeRawEvent({ id: `${prefix}-event-2`, agentId, createdAt: T1 }),
  ];
  const diary: DiaryEntry[] = [
    makeDiaryEntry({
      id: `${prefix}-diary-1`,
      agentId,
      date: "2026-01-01",
      createdAt: T0,
      updatedAt: T0,
    }),
    makeDiaryEntry({
      id: `${prefix}-diary-2`,
      agentId,
      date: "2026-01-02",
      source: "manual",
      createdAt: T1,
      updatedAt: T1,
    }),
  ];

  for (const atom of atoms) await backend.atoms.insertAtom(atom);
  for (const episode of episodes) await backend.episodes.insert(episode);
  for (const page of pages) await backend.pages.upsert(page);
  for (const entry of journal) await backend.journal.append(entry);
  for (const event of events) await backend.events.append(event);
  for (const entry of diary) await backend.diary.insert(entry);

  return { atoms, episodes, pages, journal, events, diary };
}

/** Repository listing order is not part of the contract, so compare id sets. */
function idsOf(records: Array<{ id: string }>): string[] {
  return records.map((record) => record.id).sort();
}

/** Only the semantic fields of a fact matter across an export/import boundary. */
function atomShape(atoms: AtomCard[]): Array<Pick<AtomCard, "id" | "text" | "status" | "importance" | "projectKeys">> {
  return [...atoms]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map(({ id, text, status, importance, projectKeys }) => ({
      id,
      text,
      status,
      importance,
      projectKeys,
    }));
}

function checkNamed(checks: DoctorCheck[], name: string): DoctorCheck {
  const check = checks.find((candidate) => candidate.name === name);
  assert.ok(check, `doctor check "${name}" is missing`);
  return check;
}

/**
 * A backend whose lexical index disagrees with the atom table by one id.
 * Delegating each repository method explicitly keeps the wrapper a valid
 * MemoryBackend without relying on prototype tricks.
 */
function withExtraIndexedId(backend: MemoryBackend, extraId: string): MemoryBackend {
  const atoms: AtomRepository = {
    insertCandidate: (candidate) => backend.atoms.insertCandidate(candidate),
    updateCandidateState: (agentId, id, state) => backend.atoms.updateCandidateState(agentId, id, state),
    listCandidates: (agentId, state) => backend.atoms.listCandidates(agentId, state),
    getCandidate: (agentId, id) => backend.atoms.getCandidate(agentId, id),
    insertAtom: (atom) => backend.atoms.insertAtom(atom),
    updateAtom: (atom) => backend.atoms.updateAtom(atom),
    getAtom: (agentId, id) => backend.atoms.getAtom(agentId, id),
    listAtoms: (agentId, options) => backend.atoms.listAtoms(agentId, options),
    matchAtoms: (agentId, query, options) => backend.atoms.matchAtoms(agentId, query, options),
    listIndexedAtomIds: async (agentId) => [
      ...(await backend.atoms.listIndexedAtomIds(agentId)),
      extraId,
    ],
  };
  return {
    events: backend.events,
    atoms,
    episodes: backend.episodes,
    pages: backend.pages,
    journal: backend.journal,
    diary: backend.diary,
    replayEventsFromMirror: () => backend.replayEventsFromMirror(),
    close: () => backend.close(),
  };
}

test("exportSnapshot returns every record of one agent and nothing from another agent", async () => {
  await withBackend(async (backend) => {
    const own = await seed(backend, AGENT, "own");
    await seed(backend, OTHER_AGENT, "foreign");

    const snapshot = await exportSnapshot(backend, AGENT);

    assert.deepEqual(idsOf(snapshot.atoms), idsOf(own.atoms));
    assert.deepEqual(idsOf(snapshot.episodes), idsOf(own.episodes));
    assert.deepEqual(idsOf(snapshot.pages), idsOf(own.pages));
    assert.deepEqual(idsOf(snapshot.journal), idsOf(own.journal));
    assert.deepEqual(idsOf(snapshot.events), idsOf(own.events));
    assert.deepEqual(idsOf(snapshot.diary), idsOf(own.diary));

    const records = [
      ...snapshot.atoms,
      ...snapshot.episodes,
      ...snapshot.pages,
      ...snapshot.journal,
      ...snapshot.events,
      ...snapshot.diary,
    ];
    assert.ok(records.length > 0);
    assert.ok(records.every((record) => record.agentId === AGENT));
    assert.ok(!records.some((record) => record.id.startsWith("foreign-")));
  });
});

test("exportSnapshot stamps the format version, the agent id and an export time", async () => {
  await withBackend(async (backend) => {
    await seed(backend, AGENT, "own");

    const snapshot = await exportSnapshot(backend, AGENT);

    assert.equal(snapshot.version, SNAPSHOT_VERSION);
    assert.equal(SNAPSHOT_VERSION, 1);
    assert.equal(snapshot.agentId, AGENT);
    assert.equal(typeof snapshot.exportedAt, "string");
    assert.ok(snapshot.exportedAt.length > 0);
  });
});

test("a snapshot round trips into a fresh store with identical facts", async () => {
  await withTwoBackends(async (source, target) => {
    const own = await seed(source, AGENT, "own");
    const snapshot = await exportSnapshot(source, AGENT);

    const result = await importSnapshot(target, snapshot);
    const imported = await target.atoms.listAtoms(AGENT);

    assert.equal(result.atoms, own.atoms.length);
    assert.equal(imported.length, own.atoms.length);
    assert.deepEqual(atomShape(imported), atomShape(own.atoms));
    assert.equal(result.diary, own.diary.length);
    assert.deepEqual(idsOf(await target.diary.list(AGENT)), idsOf(own.diary));
  });
});

test("importing the same snapshot twice leaves the same facts", async () => {
  await withTwoBackends(async (source, target) => {
    await seed(source, AGENT, "own");
    const snapshot = await exportSnapshot(source, AGENT);

    await importSnapshot(target, snapshot);
    const first = await target.atoms.listAtoms(AGENT);
    const secondResult = await importSnapshot(target, snapshot);
    const second = await target.atoms.listAtoms(AGENT);

    assert.equal(secondResult.atoms, snapshot.atoms.length);
    assert.equal(second.length, first.length);
    assert.deepEqual(atomShape(second), atomShape(first));
    assert.equal((await target.journal.list(AGENT)).length, snapshot.journal.length);
    assert.equal((await target.events.list(AGENT)).length, snapshot.events.length);
    assert.equal((await target.diary.list(AGENT)).length, snapshot.diary.length);
  });
});

test("importSnapshot can write a snapshot under a different agent id", async () => {
  await withTwoBackends(async (source, target) => {
    await seed(source, AGENT, "own");
    const snapshot = await exportSnapshot(source, AGENT);

    const result = await importSnapshot(target, snapshot, { agentId: OTHER_AGENT });
    const imported = await target.atoms.listAtoms(OTHER_AGENT);

    assert.equal(result.atoms, snapshot.atoms.length);
    assert.equal(imported.length, snapshot.atoms.length);
    assert.ok(imported.every((atom) => atom.agentId === OTHER_AGENT));
    assert.deepEqual(await target.atoms.listAtoms(AGENT), []);
    assert.deepEqual(idsOf(imported), idsOf(snapshot.atoms));
    assert.equal(result.diary, snapshot.diary.length);
    assert.deepEqual(idsOf(await target.diary.list(OTHER_AGENT)), idsOf(snapshot.diary));
    assert.deepEqual(await target.diary.list(AGENT), []);
  });
});

test("importSnapshot refuses untrusted atoms instead of bypassing the provenance gate", async () => {
  await withBackend(async (backend) => {
    // The gate's allowlist is the reason the import path may not launder taint.
    assert.equal(Object.hasOwn(PERSISTABLE_ORIGINS, "untrusted"), false);

    const trusted = makeAtom({ id: "atom-trusted", agentId: AGENT, origin: "owner" });
    const tainted = makeAtom({ id: "atom-untrusted", agentId: AGENT, origin: "untrusted" });
    const snapshot: MemorySnapshot = {
      version: SNAPSHOT_VERSION,
      exportedAt: T0,
      agentId: AGENT,
      atoms: [trusted, tainted],
      episodes: [],
      pages: [],
      journal: [],
      events: [],
      diary: [],
    };

    const result = await importSnapshot(backend, snapshot);

    assert.equal(result.skipped, 1);
    assert.equal(result.atoms, 1);
    assert.equal(await backend.atoms.getAtom(AGENT, tainted.id), null);
    const stored = await backend.atoms.getAtom(AGENT, trusted.id);
    assert.ok(stored);
    assert.equal(stored.text, trusted.text);
  });
});

test("pages land after facts: every imported page reference resolves", async () => {
  await withTwoBackends(async (source, target) => {
    const episode = makeEpisode({ id: "ep-diet", agentId: AGENT, title: "diet" });
    const first = makeAtom({ id: "atom-diet-1", agentId: AGENT, text: "no chili", projectKeys: ["diet"] });
    const second = makeAtom({ id: "atom-diet-2", agentId: AGENT, text: "no pepper", projectKeys: ["spice"] });
    await source.episodes.insert(episode);
    await source.atoms.insertAtom(first);
    await source.atoms.insertAtom(second);
    await attachAtom(source, first, episode);
    await attachAtom(source, second, episode);

    const snapshot = await exportSnapshot(source, AGENT);
    assert.ok(snapshot.pages.some((page) => page.atomIds.length > 0));

    await importSnapshot(target, snapshot);

    const pages = await target.pages.list(AGENT);
    assert.ok(pages.length > 0);
    let references = 0;
    // A page is a projection over facts, so writing it first would leave a
    // dangling reference that recall cannot resolve.
    for (const page of pages) {
      for (const atomId of page.atomIds) {
        references += 1;
        assert.notEqual(
          await target.atoms.getAtom(AGENT, atomId),
          null,
          `page ${page.id} references missing atom ${atomId}`,
        );
      }
    }
    assert.ok(references > 0);
  });
});

test("parseSnapshot rejects malformed documents before any write", async () => {
  await withBackend(async (backend) => {
    const base = {
      version: SNAPSHOT_VERSION,
      exportedAt: T0,
      agentId: AGENT,
      atoms: [],
      episodes: [],
      pages: [],
      journal: [],
      events: [],
      diary: [],
    };

    for (const notAnObject of [null, undefined, 42, "snapshot", []]) {
      assert.throws(() => parseSnapshot(notAnObject), Error);
    }
    assert.throws(() => parseSnapshot({ ...base, version: SNAPSHOT_VERSION + 1 }), Error);
    assert.throws(() => parseSnapshot({ ...base, agentId: "" }), Error);
    assert.throws(() => parseSnapshot({ ...base, agentId: undefined }), Error);
    for (const key of ["atoms", "episodes", "pages", "journal", "events", "diary"] as const) {
      assert.throws(() => parseSnapshot({ ...base, [key]: [{ text: "no id" }] }), Error);
    }

    assert.deepEqual(await backend.atoms.listAtoms(AGENT), []);
  });
});

test("parseSnapshot accepts a well-formed document and returns the same arrays", async () => {
  await withBackend(async (backend) => {
    await seed(backend, AGENT, "own");
    const snapshot = await exportSnapshot(backend, AGENT);

    // Simulate a document that has been through JSON.parse, not a live object.
    const parsed = parseSnapshot(JSON.parse(JSON.stringify(snapshot)) as unknown);

    assert.equal(parsed.version, snapshot.version);
    assert.equal(parsed.agentId, snapshot.agentId);
    assert.equal(parsed.exportedAt, snapshot.exportedAt);
    assert.deepEqual(parsed.atoms, snapshot.atoms);
    assert.deepEqual(parsed.episodes, snapshot.episodes);
    assert.deepEqual(parsed.pages, snapshot.pages);
    assert.deepEqual(parsed.journal, snapshot.journal);
    assert.deepEqual(parsed.events, snapshot.events);
    assert.deepEqual(parsed.diary, snapshot.diary);
  });
});

test("a healthy store reports ok with no failing check", async () => {
  await withBackend(async (backend) => {
    await seed(backend, AGENT, "own");

    const report = await runDoctor(backend, AGENT);

    assert.equal(report.agentId, AGENT);
    assert.equal(report.ok, true);
    // `severity` classifies a check by what breaks when it fails, so a
    // healthy store still contains error-severity checks. What matters is that
    // none of them failed.
    assert.deepEqual(report.problems, []);
    assert.ok(report.checks.every((check) => check.ok));
  });
});

test("lexical index drift is reported as an error that makes the report un-ok", async () => {
  await withBackend(async (backend) => {
    await seed(backend, AGENT, "own");
    const drifted = withExtraIndexedId(backend, "ghost-atom-id");

    const report = await runDoctor(drifted, AGENT);
    const check = checkNamed(report.checks, "lexical-index-consistency");

    assert.equal(check.ok, false);
    assert.equal(check.severity, "error");
    assert.equal(report.ok, false);
    // The failing check is listed in `problems`, so a caller never has to
    // re-derive "what is broken" from the severity alone.
    assert.equal(report.problems.length, 1);
    assert.equal(report.problems[0]?.name, "lexical-index-consistency");
  });
});

test("a page pointing at a missing fact is a warning, not a broken store", async () => {
  await withBackend(async (backend) => {
    await backend.atoms.insertAtom(makeAtom({ id: "atom-1", agentId: AGENT }));
    await backend.pages.upsert(
      makePage({ id: "page-1", agentId: AGENT, key: "diet", atomIds: ["atom-1", "atom-gone"] }),
    );

    const report = await runDoctor(backend, AGENT);
    const check = checkNamed(report.checks, "page-atom-references");

    assert.equal(check.ok, false);
    assert.equal(check.severity, "warning");
    assert.equal(report.ok, true);
    assert.ok(check.ids?.includes("atom-gone"));
  });
});

test("a fact owned by no page is informational and keeps the report ok", async () => {
  await withBackend(async (backend) => {
    await backend.atoms.insertAtom(makeAtom({ id: "atom-unfiled", agentId: AGENT }));

    const report = await runDoctor(backend, AGENT);
    const check = checkNamed(report.checks, "unfiled-facts");

    assert.equal(check.severity, "info");
    assert.equal(report.ok, true);
    assert.ok(check.ids?.includes("atom-unfiled"));
  });
});

test("doctor counts reflect the stored records", async () => {
  await withBackend(async (backend) => {
    await seed(backend, AGENT, "own");

    const report = await runDoctor(backend, AGENT);

    assert.deepEqual(report.counts, {
      atoms: 2,
      activeAtoms: 1,
      episodes: 1,
      pages: 1,
      journal: 2,
      diary: 2,
    });
  });
});

/**
 * A backend whose tree view omits one stored active atom. The atom really is
 * in the atom table and in the lexical index; only the tree's own census
 * (`listAtoms` with a status filter) hides it. That is precisely the drift
 * the `tree-coverage` check exists to catch.
 */
function withAtomHiddenFromTree(backend: MemoryBackend, hiddenId: string): MemoryBackend {
  const atoms: AtomRepository = {
    insertCandidate: (candidate) => backend.atoms.insertCandidate(candidate),
    updateCandidateState: (agentId, id, state) => backend.atoms.updateCandidateState(agentId, id, state),
    listCandidates: (agentId, state) => backend.atoms.listCandidates(agentId, state),
    getCandidate: (agentId, id) => backend.atoms.getCandidate(agentId, id),
    insertAtom: (atom) => backend.atoms.insertAtom(atom),
    updateAtom: (atom) => backend.atoms.updateAtom(atom),
    getAtom: (agentId, id) => backend.atoms.getAtom(agentId, id),
    listAtoms: async (agentId, options) => {
      const listed = await backend.atoms.listAtoms(agentId, options);
      return options?.status === "active" ? listed.filter((atom) => atom.id !== hiddenId) : listed;
    },
    matchAtoms: (agentId, query, options) => backend.atoms.matchAtoms(agentId, query, options),
    listIndexedAtomIds: (agentId) => backend.atoms.listIndexedAtomIds(agentId),
  };
  return {
    events: backend.events,
    atoms,
    episodes: backend.episodes,
    pages: backend.pages,
    journal: backend.journal,
    diary: backend.diary,
    replayEventsFromMirror: () => backend.replayEventsFromMirror(),
    close: () => backend.close(),
  };
}

test("tree-coverage passes when every active fact appears in the tree", async () => {
  await withBackend(async (backend) => {
    await seed(backend, AGENT, "own");

    const report = await runDoctor(backend, AGENT);
    const check = checkNamed(report.checks, "tree-coverage");

    assert.equal(check.ok, true);
    assert.equal(check.severity, "error");
    assert.equal(check.detail, "every active fact appears in the tree");
    assert.equal(report.ok, true);
  });
});

test("tree-coverage fails when an active fact is missing from the tree", async () => {
  await withBackend(async (backend) => {
    await seed(backend, AGENT, "own");
    const hidden = makeAtom({ id: "atom-hidden", agentId: AGENT, text: "a fact the tree cannot show" });
    await backend.atoms.insertAtom(hidden);
    const drifted = withAtomHiddenFromTree(backend, hidden.id);

    const report = await runDoctor(drifted, AGENT);
    const check = checkNamed(report.checks, "tree-coverage");

    assert.equal(check.ok, false);
    assert.equal(check.severity, "error");
    assert.ok(check.detail.includes("missing from the tree"));
    assert.deepEqual(check.ids, [hidden.id]);
    assert.equal(report.ok, false);
    assert.equal(report.problems.length, 1);
    assert.equal(report.problems[0]?.name, "tree-coverage");
  });
});

/**
 * A backend whose diary view contains one entry whose origin is not in the
 * persistable allowlist. The wrapper delegates to `backend.diary` — using the
 * real repository directly would just re-run its gate and hide the drift — so
 * it models a store where tainted content has already landed on disk.
 */
function withUntrustedDiary(backend: MemoryBackend, tainted: DiaryEntry): MemoryBackend {
  const diary: DiaryRepository = {
    insert: (entry) => backend.diary.insert(entry),
    update: (entry) => backend.diary.update(entry),
    get: (agentId, id) => backend.diary.get(agentId, id),
    list: async (agentId, options) => [
      ...(await backend.diary.list(agentId, options)),
      tainted,
    ],
    delete: (agentId, id) => backend.diary.delete(agentId, id),
    count: (agentId) => backend.diary.count(agentId),
    matchDiary: (agentId, query, options) => backend.diary.matchDiary(agentId, query, options),
    listIndexedDiaryIds: (agentId) => backend.diary.listIndexedDiaryIds(agentId),
  };
  return {
    events: backend.events,
    atoms: backend.atoms,
    episodes: backend.episodes,
    pages: backend.pages,
    journal: backend.journal,
    diary,
    replayEventsFromMirror: () => backend.replayEventsFromMirror(),
    close: () => backend.close(),
  };
}

test("exportSnapshot includes the agent's diary and no other agent's diary", async () => {
  await withBackend(async (backend) => {
    const own = await seed(backend, AGENT, "own");
    await seed(backend, OTHER_AGENT, "foreign");

    const snapshot = await exportSnapshot(backend, AGENT);

    assert.deepEqual(idsOf(snapshot.diary), idsOf(own.diary));
    assert.ok(snapshot.diary.length > 0);
    assert.ok(snapshot.diary.every((entry) => entry.agentId === AGENT));
    assert.ok(!snapshot.diary.some((entry) => entry.id.startsWith("foreign-")));
  });
});

test("importSnapshot writes diary entries as diary, under the target agent id", async () => {
  await withTwoBackends(async (source, target) => {
    const own = await seed(source, AGENT, "own");
    const snapshot = await exportSnapshot(source, AGENT);

    const result = await importSnapshot(target, snapshot, { agentId: OTHER_AGENT });

    assert.equal(result.diary, own.diary.length);
    const imported = await target.diary.list(OTHER_AGENT);
    assert.deepEqual(idsOf(imported), idsOf(own.diary));
    assert.ok(imported.every((entry) => entry.agentId === OTHER_AGENT));
    // The diary is a parallel surface: importing it must not add facts.
    assert.equal((await target.atoms.listAtoms(OTHER_AGENT)).length, own.atoms.length);
  });
});

test("a legacy snapshot without a diary segment imports as an empty diary", async () => {
  await withBackend(async (backend) => {
    const legacy = {
      version: SNAPSHOT_VERSION,
      exportedAt: T0,
      agentId: AGENT,
      atoms: [makeAtom({ id: "legacy-atom", agentId: AGENT })],
      episodes: [],
      pages: [],
      journal: [],
      events: [],
      // No `diary`: snapshots written before the diary surface look like this.
    };

    const parsed = parseSnapshot(JSON.parse(JSON.stringify(legacy)) as unknown);
    assert.deepEqual(parsed.diary, []);

    const result = await importSnapshot(backend, parsed);

    assert.equal(result.diary, 0);
    assert.equal(result.atoms, 1);
    assert.deepEqual(await backend.diary.list(AGENT), []);
  });
});

test("importSnapshot skips untrusted diary entries and counts the refusal", async () => {
  await withBackend(async (backend) => {
    assert.equal(Object.hasOwn(PERSISTABLE_ORIGINS, "untrusted"), false);

    const trusted = makeDiaryEntry({ id: "diary-trusted", agentId: AGENT, origin: "owner" });
    const tainted = makeDiaryEntry({ id: "diary-untrusted", agentId: AGENT, origin: "untrusted" });
    const snapshot: MemorySnapshot = {
      version: SNAPSHOT_VERSION,
      exportedAt: T0,
      agentId: AGENT,
      atoms: [],
      episodes: [],
      pages: [],
      journal: [],
      events: [],
      diary: [trusted, tainted],
    };

    const result = await importSnapshot(backend, snapshot);

    assert.equal(result.diary, 1);
    assert.equal(result.skipped, 1);
    assert.equal(await backend.diary.get(AGENT, tainted.id), null);
    const stored = await backend.diary.get(AGENT, trusted.id);
    assert.ok(stored);
    assert.equal(stored.text, trusted.text);
    assert.equal(stored.origin, "owner");
  });
});

test("diary-origin passes when every diary entry has a persistable origin", async () => {
  await withBackend(async (backend) => {
    await seed(backend, AGENT, "own");

    const report = await runDoctor(backend, AGENT);
    const check = checkNamed(report.checks, "diary-origin");

    assert.equal(check.ok, true);
    assert.equal(check.severity, "error");
    assert.equal(check.detail, "every diary entry has a persistable origin");
    assert.equal(report.ok, true);
    assert.equal(report.counts.diary, 2);
  });
});

test("doctor reports a diary entry whose origin is not persistable as an error", async () => {
  await withBackend(async (backend) => {
    await seed(backend, AGENT, "own");
    const tainted = makeDiaryEntry({
      id: "diary-tainted",
      agentId: AGENT,
      origin: "untrusted",
      text: "untrusted content that must never have been persisted",
    });
    const drifted = withUntrustedDiary(backend, tainted);

    const report = await runDoctor(drifted, AGENT);
    const check = checkNamed(report.checks, "diary-origin");

    assert.equal(check.ok, false);
    assert.equal(check.severity, "error");
    assert.ok(check.ids?.includes(tainted.id));
    assert.match(check.detail, /non-persistable origin/);
    assert.equal(report.ok, false);
    assert.ok(report.problems.some((problem) => problem.name === "diary-origin"));
  });
});

/**
 * A backend whose diary index census disagrees with the diary table. Like
 * `withUntrustedDiary`, this wraps the real repository and delegates every
 * method except `listIndexedDiaryIds`, so the drift is confined to the index
 * view: no write path (and no provenance gate) is re-run to create it.
 */
function withDiaryIndexIds(
  backend: MemoryBackend,
  listIndexedIds: (agentId: string) => Promise<string[]>,
): MemoryBackend {
  const diary: DiaryRepository = {
    insert: (entry) => backend.diary.insert(entry),
    update: (entry) => backend.diary.update(entry),
    get: (agentId, id) => backend.diary.get(agentId, id),
    list: (agentId, options) => backend.diary.list(agentId, options),
    delete: (agentId, id) => backend.diary.delete(agentId, id),
    count: (agentId) => backend.diary.count(agentId),
    matchDiary: (agentId, query, options) => backend.diary.matchDiary(agentId, query, options),
    listIndexedDiaryIds: listIndexedIds,
  };
  return {
    events: backend.events,
    atoms: backend.atoms,
    episodes: backend.episodes,
    pages: backend.pages,
    journal: backend.journal,
    diary,
    replayEventsFromMirror: () => backend.replayEventsFromMirror(),
    close: () => backend.close(),
  };
}

test("diary-index passes when the diary index and table agree", async () => {
  await withBackend(async (backend) => {
    await seed(backend, AGENT, "own");

    const report = await runDoctor(backend, AGENT);
    const check = checkNamed(report.checks, "diary-index");

    assert.equal(check.ok, true);
    assert.equal(check.severity, "error");
    assert.equal(check.detail, "the diary index and the diary table agree");
    assert.equal(check.ids, undefined);
    assert.equal(report.ok, true);
    assert.equal(report.counts.diary, 2);
  });
});

test("diary-index reports a table entry missing from the index as an error", async () => {
  await withBackend(async (backend) => {
    const own = await seed(backend, AGENT, "own");
    const missing = own.diary[0]?.id;
    assert.ok(missing);
    const drifted = withDiaryIndexIds(backend, async (agentId) =>
      (await backend.diary.listIndexedDiaryIds(agentId)).filter((id) => id !== missing),
    );

    const report = await runDoctor(drifted, AGENT);
    const check = checkNamed(report.checks, "diary-index");

    assert.equal(check.ok, false);
    assert.equal(check.severity, "error");
    assert.ok(check.ids?.includes(missing));
    assert.match(check.detail, /not indexed/);
    assert.equal(report.ok, false);
    assert.ok(report.problems.some((problem) => problem.name === "diary-index"));
  });
});

test("diary-index reports an index entry with no table row as an error", async () => {
  await withBackend(async (backend) => {
    await seed(backend, AGENT, "own");
    const ghost = "diary-ghost-id";
    const drifted = withDiaryIndexIds(backend, async (agentId) => [
      ...(await backend.diary.listIndexedDiaryIds(agentId)),
      ghost,
    ]);

    const report = await runDoctor(drifted, AGENT);
    const check = checkNamed(report.checks, "diary-index");

    assert.equal(check.ok, false);
    assert.equal(check.severity, "error");
    assert.ok(check.ids?.includes(ghost));
    assert.match(check.detail, /indexed diary entries are gone/);
    assert.equal(report.ok, false);
    assert.ok(report.problems.some((problem) => problem.name === "diary-index"));
  });
});

test("diary-index lists ids from both drift directions at once", async () => {
  await withBackend(async (backend) => {
    const own = await seed(backend, AGENT, "own");
    const missing = own.diary[0]?.id;
    const kept = own.diary[1]?.id;
    assert.ok(missing);
    assert.ok(kept);
    const ghost = "diary-ghost-id";
    const drifted = withDiaryIndexIds(backend, async () => [kept, ghost]);

    const report = await runDoctor(drifted, AGENT);
    const check = checkNamed(report.checks, "diary-index");

    assert.equal(check.ok, false);
    assert.ok(check.ids?.includes(missing));
    assert.ok(check.ids?.includes(ghost));
    assert.match(check.detail, /not indexed/);
    assert.match(check.detail, /are gone/);
  });
});
