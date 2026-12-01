import assert from "node:assert/strict";
import { test } from "node:test";

import type { AtomCard } from "../model/types.js";
import { makeAtom, makeEpisode, makePage, T0, T1 } from "../store/fixtures.js";
import { createInMemoryBackend } from "../store/in-memory-backend.js";
import type { AtomRepository, LexicalMatch, MemoryBackend } from "../store/repositories.js";
import { attachAtom } from "../store/tree.js";
import { renderBodies, renderIndex } from "./render.js";
import { DEFAULT_SCORE_WEIGHTS, scoreAtoms } from "./score.js";
import { searchAtoms } from "./search.js";

/**
 * Recall pipeline tests (issue #14, M3).
 *
 * Three layers are checked separately, because they fail for different
 * reasons: scoring is arithmetic, searching is store behaviour, and rendering
 * is a token-budget decision.
 */

const AGENT = "agent-a";
const DAY_MS = 24 * 60 * 60 * 1000;

function daysAgo(iso: string, days: number): string {
  return new Date(Date.parse(iso) - days * DAY_MS).toISOString();
}

function indexById(atoms: AtomCard[]): Map<string, AtomCard> {
  return new Map(atoms.map((atom) => [atom.id, atom]));
}

// ---------------------------------------------------------------------------
// Scoring.
// ---------------------------------------------------------------------------

test("the best lexical match gets relevance 1 and the worst gets 0", () => {
  const atoms = indexById([
    makeAtom({ id: "a1", text: "jerry 不吃辣" }),
    makeAtom({ id: "a2", text: "jerry 住杭州" }),
  ]);

  const scored = scoreAtoms(
    [
      { atomId: "a1", bm25: -8 },
      { atomId: "a2", bm25: -2 },
    ],
    atoms,
    { now: T0 },
  );

  const byId = new Map(scored.map((entry) => [entry.atom.id, entry]));
  assert.equal(byId.get("a1")?.relevance, 1);
  assert.equal(byId.get("a2")?.relevance, 0);
});

test("a single match scores 1 on relevance", () => {
  const atoms = indexById([makeAtom({ id: "a1" })]);
  const scored = scoreAtoms([{ atomId: "a1", bm25: -5 }], atoms, { now: T0 });
  assert.equal(scored.length, 1);
  assert.equal(scored[0]?.relevance, 1);
});

test("the recency decay halves the score every half-life", () => {
  const atoms = indexById([
    makeAtom({ id: "a1", updatedAt: daysAgo(T0, 1) }),
    makeAtom({ id: "a2", updatedAt: daysAgo(T0, 6) }),
  ]);

  const scored = scoreAtoms(
    [
      { atomId: "a1", bm25: -5 },
      { atomId: "a2", bm25: -5 },
    ],
    atoms,
    { now: T0, halfLifeDays: 10 },
  );

  const byId = new Map(scored.map((entry) => [entry.atom.id, entry]));
  assert.ok(Math.abs((byId.get("a1")?.recency ?? 0) - Math.pow(0.5, 0.1)) < 1e-9);
  assert.ok(Math.abs((byId.get("a2")?.recency ?? 0) - Math.pow(0.5, 0.6)) < 1e-9);
});

test("a future timestamp does not push recency above 1", () => {
  const atoms = indexById([makeAtom({ id: "a1", updatedAt: T1 })]);
  const scored = scoreAtoms([{ atomId: "a1", bm25: -1000 }], atoms, {
    now: T0,
    halfLifeDays: 1,
  });
  assert.equal(scored[0]?.recency, 1);
  assert.ok((scored[0]?.score ?? 0) <= 1);
});

test("a match whose atom cannot be resolved is dropped", () => {
  const atoms = indexById([makeAtom({ id: "a1" })]);
  const scored = scoreAtoms(
    [
      { atomId: "a1", bm25: -5 },
      { atomId: "ghost", bm25: -9 },
    ],
    atoms,
    { now: T0 },
  );
  assert.equal(scored.length, 1);
  assert.equal(scored[0]?.atom.id, "a1");
});

test("the same atom matched twice keeps only its best bm25", () => {
  const atoms = indexById([makeAtom({ id: "a1" })]);
  const scored = scoreAtoms(
    [
      { atomId: "a1", bm25: -3 },
      { atomId: "a1", bm25: -7 },
    ],
    atoms,
    { now: T0 },
  );
  assert.equal(scored.length, 1);
  assert.equal(scored[0]?.relevance, 1);
});

test("ties are broken by id so the order is stable", () => {
  const atoms = indexById([
    makeAtom({ id: "b", importance: 0.5 }),
    makeAtom({ id: "a", importance: 0.5 }),
  ]);
  const scored = scoreAtoms(
    [
      { atomId: "b", bm25: -5 },
      { atomId: "a", bm25: -5 },
    ],
    atoms,
    { now: T0 },
  );
  assert.deepEqual(scored.map((entry) => entry.atom.id), ["a", "b"]);
});

test("the final score is the weighted sum of the three factors", () => {
  const atoms = indexById([makeAtom({ id: "a1", importance: 0.5, updatedAt: T0 })]);
  const scored = scoreAtoms([{ atomId: "a1", bm25: -5 }], atoms, { now: T0 });
  const hit = scored[0];
  assert.ok(hit);
  const expected =
    DEFAULT_SCORE_WEIGHTS.relevance * hit.relevance +
    DEFAULT_SCORE_WEIGHTS.importance * hit.importance +
    DEFAULT_SCORE_WEIGHTS.recency * hit.recency;
  assert.ok(Math.abs(hit.score - expected) < 1e-12);
});

test("the default weights sum to one", () => {
  const total =
    DEFAULT_SCORE_WEIGHTS.relevance +
    DEFAULT_SCORE_WEIGHTS.importance +
    DEFAULT_SCORE_WEIGHTS.recency;
  assert.ok(Math.abs(total - 1) < 1e-12);
});

test("an old fact is decayed but not annihilated", () => {
  // The regression this guards: with a multiplicative score a fact from eleven
  // months ago scored ~0.0004 and fell under any sane minScore, so a
  // long-term memory forgot everything old.
  const atoms = indexById([makeAtom({ id: "a1", updatedAt: "2026-01-01T00:00:00.000Z" })]);
  const scored = scoreAtoms([{ atomId: "a1", bm25: -5 }], atoms, {
    now: "2026-12-01T00:00:00.000Z",
    halfLifeDays: 30,
  });
  const hit = scored[0];
  assert.ok(hit);
  assert.ok(hit.recency < 0.001, "the decay is strong");
  assert.ok(hit.score > 0.5, "but the fact is still a strong candidate");
});

test("the weights can be overridden", () => {
  const atoms = indexById([makeAtom({ id: "a1", importance: 1, updatedAt: T0 })]);
  const scored = scoreAtoms([{ atomId: "a1", bm25: -5 }], atoms, {
    now: T0,
    weights: { relevance: 0, importance: 1, recency: 0 },
  });
  assert.equal(scored[0]?.score, 1);
});

test("a more important atom outranks a less important one with the same relevance", () => {
  const strong = makeAtom({ importance: 0.9 });
  const weak = makeAtom({ importance: 0.2 });
  const matches: LexicalMatch[] = [
    { atomId: strong.id, bm25: -1000 },
    { atomId: weak.id, bm25: -1000 },
  ];
  const scored = scoreAtoms(matches, indexById([strong, weak]), { now: T0 });
  assert.equal(scored[0]?.relevance, 1);
  assert.equal(scored[1]?.relevance, 1);
  assert.equal(scored[0]?.recency, 1);
  assert.ok(scored[0]!.score > scored[1]!.score);
});

// ---------------------------------------------------------------------------
// Searching.
// ---------------------------------------------------------------------------

test("a CJK query returns the matching atom", async () => {
  const backend = createInMemoryBackend();
  const atom = makeAtom();
  await backend.atoms.insertAtom(atom);

  const outcome = await searchAtoms(backend, { agentId: AGENT, query: "辣", now: T0 });

  assert.equal(outcome.hits.length, 1);
  assert.equal(outcome.hits[0]?.atom.id, atom.id);
  assert.equal(outcome.total, 1);
  await backend.close();
});

test("a superseded atom leaves recall", async () => {
  const backend = createInMemoryBackend();
  const old = makeAtom({ supersededBy: "atom-successor" });
  await backend.atoms.insertAtom(old);
  await backend.atoms.updateAtom({ ...old, status: "superseded", supersededBy: "atom-successor" });

  const outcome = await searchAtoms(backend, { agentId: AGENT, query: "辣", now: T0 });

  assert.deepEqual(outcome.hits, []);
  assert.equal(outcome.total, 0);
  // It stays queryable outside recall — it only left the lexical index.
  assert.notEqual(await backend.atoms.getAtom(AGENT, old.id), null);
  await backend.close();
});

test("another agent's atom is never returned", async () => {
  const backend = createInMemoryBackend();
  await backend.atoms.insertAtom(makeAtom({ agentId: "agent-b" }));

  const outcome = await searchAtoms(backend, { agentId: AGENT, query: "辣", now: T0 });

  assert.deepEqual(outcome.hits, []);
  assert.equal(outcome.total, 0);
  await backend.close();
});

test("recency decay lowers an older atom without filtering it out", async () => {
  const backend = createInMemoryBackend();
  const stale = makeAtom({ updatedAt: daysAgo(T1, 30) });
  const fresh = makeAtom({ updatedAt: T1 });
  await backend.atoms.insertAtom(stale);
  await backend.atoms.insertAtom(fresh);

  const outcome = await searchAtoms(backend, {
    agentId: AGENT,
    query: "辣",
    now: T1,
    halfLifeDays: 1,
  });

  assert.equal(outcome.hits.length, 2, "decay must lower the score, not drop the hit");
  assert.equal(outcome.hits[0]?.atom.id, fresh.id);
  assert.equal(outcome.hits[1]?.atom.id, stale.id);

  const scored = scoreAtoms(
    [
      { atomId: stale.id, bm25: -1000 },
      { atomId: fresh.id, bm25: -1000 },
    ],
    indexById([stale, fresh]),
    { now: T1, halfLifeDays: 1 },
  );
  const staleScored = scored.find((hit) => hit.atom.id === stale.id);
  const freshScored = scored.find((hit) => hit.atom.id === fresh.id);
  assert.ok(staleScored && freshScored);
  assert.equal(freshScored.recency, 1);
  assert.ok(Math.abs(staleScored.recency - 0.5 ** 30) < 1e-9);
  assert.ok(staleScored.score < freshScored.score);
  await backend.close();
});

test("minScore drops the weaker hits", async () => {
  const backend = createInMemoryBackend();
  await backend.atoms.insertAtom(makeAtom({ importance: 0.6 }));
  await backend.atoms.insertAtom(makeAtom({ importance: 0.2 }));

  // Both hits match lexically, so the gap comes from importance alone:
  // 0.53 + 0.27 * 0.6 = 0.892 against 0.53 + 0.27 * 0.2 = 0.784.
  const strict = await searchAtoms(backend, { agentId: AGENT, query: "辣", now: T0, minScore: 0.85 });
  assert.equal(strict.hits.length, 1);
  assert.equal(strict.total, 1);

  const impossible = await searchAtoms(backend, {
    agentId: AGENT,
    query: "辣",
    now: T0,
    minScore: 0.95,
  });
  assert.deepEqual(impossible.hits, []);
  assert.equal(impossible.total, 0);
  await backend.close();
});

test("maxResults caps the hits while total reports every match", async () => {
  const backend = createInMemoryBackend();
  for (const importance of [0.9, 0.6, 0.3]) {
    await backend.atoms.insertAtom(makeAtom({ importance }));
  }

  const outcome = await searchAtoms(backend, {
    agentId: AGENT,
    query: "辣",
    now: T0,
    maxResults: 2,
  });

  assert.equal(outcome.hits.length, 2);
  assert.equal(outcome.total, 3);
  await backend.close();
});

test("the path of a hit is its tree path", async () => {
  const backend = createInMemoryBackend();
  const atom = makeAtom();
  await backend.atoms.insertAtom(atom);
  const episode = makeEpisode({ projectKeys: ["restaurant"] });
  await backend.episodes.insert(episode);
  await backend.pages.upsert(makePage({ episodeId: episode.id, atomIds: [atom.id] }));

  const outcome = await searchAtoms(backend, { agentId: AGENT, query: "辣", now: T0 });

  assert.deepEqual(outcome.hits[0]?.path, ["订餐厅", "忌口", "jerry 不吃辣"]);
  await backend.close();
});

test("the path falls back to the atom text when the fact is not in the tree", async () => {
  const inner = createInMemoryBackend();
  const atom = makeAtom();
  await inner.atoms.insertAtom(atom);

  // A store whose tree projection cannot see the atom: `pathOf` finds no leaf,
  // and the hit must still carry a non-empty path.
  const atoms = inner.atoms;
  const treeBlind: AtomRepository = {
    insertCandidate: (candidate) => atoms.insertCandidate(candidate),
    updateCandidateState: (agentId, id, state) => atoms.updateCandidateState(agentId, id, state),
    listCandidates: (agentId, state) => atoms.listCandidates(agentId, state),
    getCandidate: (agentId, id) => atoms.getCandidate(agentId, id),
    insertAtom: (card) => atoms.insertAtom(card),
    updateAtom: (card) => atoms.updateAtom(card),
    getAtom: (agentId, id) => atoms.getAtom(agentId, id),
    listAtoms: async () => [],
    matchAtoms: (agentId, query, options) => atoms.matchAtoms(agentId, query, options),
    listIndexedAtomIds: (agentId) => atoms.listIndexedAtomIds(agentId),
  };
  const backend: MemoryBackend = {
    events: inner.events,
    atoms: treeBlind,
    episodes: inner.episodes,
    pages: inner.pages,
    journal: inner.journal,
    diary: inner.diary,
    replayEventsFromMirror: () => inner.replayEventsFromMirror(),
    close: () => inner.close(),
  };

  const outcome = await searchAtoms(backend, { agentId: AGENT, query: "辣", now: T0 });

  assert.equal(outcome.hits.length, 1);
  assert.deepEqual(outcome.hits[0]?.path, ["jerry 不吃辣"]);
  await backend.close();
});

test("a fact that no episode owns is filed under the unfiled root", async () => {
  const backend = createInMemoryBackend();
  await backend.atoms.insertAtom(makeAtom({ id: "a1", text: "jerry 不吃辣" }));

  const outcome = await searchAtoms(backend, {
    agentId: AGENT,
    query: "辣",
    now: T0,
  });

  assert.equal(outcome.hits.length, 1);
  // The tree never drops a fact: it hangs under the synthesized unfiled root.
  assert.deepEqual(outcome.hits[0]?.path, ["未归档事项", "未归类", "jerry 不吃辣"]);
  await backend.close();
});

// ---------------------------------------------------------------------------
// Index-first rendering.
// ---------------------------------------------------------------------------

const LONG_BODY = `这条偏好记录非常长，它记录了 jerry 在多次聚餐中反复强调的忌口细节，${"点单前一定要向服务员确认。".repeat(12)}`;

type RenderedHit = { atom: AtomCard; score: number; path: string[] };

function renderedHits(): RenderedHit[] {
  const specs = [
    { id: "atom-1", importance: 0.9, text: LONG_BODY, path: ["订餐厅", "忌口", "jerry 不吃辣"] },
    { id: "atom-2", importance: 0.6, text: "预算两千元以内", path: ["订餐厅", "预算", "预算两千元以内"] },
    { id: "atom-3", importance: 0.3, text: "周五晚上七点", path: ["订餐厅", "时间", "周五晚上七点"] },
  ];
  return specs.map((spec) => ({
    atom: makeAtom({
      id: spec.id,
      text: spec.text,
      importance: spec.importance,
      triggers: ["辣"],
    }),
    score: spec.importance,
    path: spec.path,
  }));
}

test("renderIndex shows the directory, never the body", () => {
  const hits = renderedHits();
  assert.ok(LONG_BODY.length > 100, "the fixture body must be long");

  const rendered = renderIndex(hits);

  assert.ok(!rendered.text.includes(LONG_BODY), "the directory must not carry the whole body");
  assert.ok(rendered.text.includes("订餐厅 › 忌口 › jerry 不吃辣"), "the path is shown");
  assert.ok(rendered.text.includes("id: atom-1"), "the id is shown");
  assert.ok(rendered.text.includes("importance: 0.90"), "the importance is shown");
  assert.ok(rendered.text.includes("triggers: 辣"), "the trigger words are shown");
});

test("the directory does not carry the body when the tree path ends with the fact", () => {
  // This is the real tree shape: the leaf's path element IS the fact's text.
  // A renderer that joined the path blindly would smuggle the whole body into
  // the cheap first view.
  const body = "x".repeat(400);
  const rendered = renderIndex([
    { atom: makeAtom({ id: "a1", text: body }), score: 0.5, path: ["分支", body] },
  ]);

  assert.ok(!rendered.text.includes(body), "the directory must not carry the body");
  assert.ok(rendered.text.includes("分支"), "the branch still survives");
  assert.ok(rendered.text.length < body.length, "the directory is cheaper than the body");
});

test("renderIndex respects maxChars and never cuts a line in half", () => {
  const hits = renderedHits();
  const full = renderIndex(hits);
  const clipped = renderIndex(hits, { maxChars: 200 });

  assert.ok(clipped.text.length <= 200);
  assert.ok(clipped.text.length < full.text.length, "the budget really cut something");
  assert.ok(clipped.ids.length >= 1);
  assert.equal(clipped.ids.length, clipped.text.split("\n").length);
  // Every surviving line is a complete line of the unclipped directory.
  const fullLines = full.text.split("\n");
  assert.deepEqual(clipped.text.split("\n"), fullLines.slice(0, clipped.ids.length));

  // A budget too small for even one line yields nothing rather than a
  // half-written line.
  assert.equal(renderIndex(hits, { maxChars: 10 }).text, "");
  assert.equal(renderIndex(hits, { maxChars: 0 }).text, "");
});

test("renderBodies contains the full body", () => {
  const hits = renderedHits();
  const rendered = renderBodies(hits);

  assert.ok(rendered.includes(LONG_BODY));
  for (const hit of hits) {
    assert.ok(rendered.includes(hit.atom.text));
    assert.ok(rendered.includes(hit.atom.id));
    assert.ok(rendered.includes(hit.path.join(" › ")));
  }
});

test("renderIndex returns the ids in the order of its lines", () => {
  const hits = renderedHits();
  const rendered = renderIndex(hits);
  const lines = rendered.text.split("\n");

  assert.deepEqual(rendered.ids, ["atom-1", "atom-2", "atom-3"]);
  assert.equal(lines.length, rendered.ids.length);
  lines.forEach((line, index) => {
    assert.ok(line.includes(`id: ${rendered.ids[index]}`), `line ${index} advertises its own id`);
  });
});

test("attachAtom keeps the fact under the branch the tree chose", async () => {
  const backend = createInMemoryBackend();
  const atom = makeAtom({ id: "a1", text: "jerry 不吃辣" });
  await backend.atoms.insertAtom(atom);
  const episode = makeEpisode({ id: "ep-1", title: "订餐厅", projectKeys: ["restaurant"] });
  await backend.episodes.insert(episode);
  await backend.pages.upsert(
    makePage({ id: "page-1", episodeId: "ep-1", key: "忌口", title: "忌口", atomIds: [] }),
  );
  await attachAtom(backend, atom, episode);

  const outcome = await searchAtoms(backend, { agentId: AGENT, query: "辣", now: T0 });
  assert.deepEqual(outcome.hits[0]?.path, ["订餐厅", "忌口", "jerry 不吃辣"]);
  await backend.close();
});
