import assert from "node:assert/strict";
import { test } from "node:test";

import type { AtomCard, Episode } from "../model/types.js";
import { makeAtom, makeEpisode, makePage } from "../store/fixtures.js";
import { createInMemoryBackend } from "../store/in-memory-backend.js";
import type { MemoryBackend } from "../store/repositories.js";
import {
  consolidate,
  decayedTaskImportance,
  maybeConsolidate,
  resetConsolidationThrottle,
} from "./consolidate.js";

/**
 * Tests for consolidation.
 *
 * The properties that matter:
 *
 * 1. **The pass is idempotent.** Two runs leave the same store. A decay that
 *    compounded would halve a task's importance on every recall.
 * 2. **Facts are never lost.** Decay changes importance; it never deletes,
 *    retires, or rewrites the fact's text.
 * 3. **Nothing happens without a reason.** A fresh task does not decay, and
 *    an episode with live facts stays open.
 */

const AGENT = "agent-a";
const NOW = "2026-12-01T00:00:00.000Z";

function daysBefore(iso: string, days: number): string {
  return new Date(Date.parse(iso) - days * 24 * 60 * 60 * 1000).toISOString();
}

async function seedTask(backend: MemoryBackend, overrides: Partial<AtomCard> = {}): Promise<AtomCard> {
  const atom = makeAtom({
    id: "t1",
    kind: "Task",
    text: "jerry 记得下周交房租",
    importance: 0.7,
    createdAt: daysBefore(NOW, 200),
    updatedAt: daysBefore(NOW, 200),
    ...overrides,
  });
  await backend.atoms.insertAtom(atom);
  return atom;
}

// ---------------------------------------------------------------------------
// Decay.
// ---------------------------------------------------------------------------

test("a fresh task is not decayed", async () => {
  const backend = createInMemoryBackend();
  const atom = await seedTask(backend, { updatedAt: daysBefore(NOW, 5), createdAt: daysBefore(NOW, 5) });

  const result = await consolidate(backend, { agentId: AGENT, now: NOW });

  assert.equal(result.tasksDecayed, 0);
  const stored = await backend.atoms.getAtom(AGENT, atom.id);
  assert.equal(stored?.importance, 0.7);
  await backend.close();
});

test("a stale task loses importance but is neither deleted nor retired", async () => {
  const backend = createInMemoryBackend();
  const atom = await seedTask(backend);

  const result = await consolidate(backend, { agentId: AGENT, now: NOW });

  assert.equal(result.tasksDecayed, 1);
  const stored = await backend.atoms.getAtom(AGENT, atom.id);
  assert.ok(stored, "the task is still there");
  assert.equal(stored.status, "active");
  assert.equal(stored.text, "jerry 记得下周交房租");
  assert.ok((stored.importance ?? 1) < 0.7, "but it ranks lower now");
  await backend.close();
});

test("the decay is computed from age and kind, so it does not compound", async () => {
  const backend = createInMemoryBackend();
  await seedTask(backend);

  await consolidate(backend, { agentId: AGENT, now: NOW });
  const first = await backend.atoms.listAtoms(AGENT, { status: "active" });

  await consolidate(backend, { agentId: AGENT, now: NOW });
  const second = await backend.atoms.listAtoms(AGENT, { status: "active" });

  assert.equal(first[0]?.importance, second[0]?.importance);
  await backend.close();
});

test("the decayed importance never falls below the floor", () => {
  const atom = makeAtom({ kind: "Task", createdAt: "2000-01-01T00:00:00.000Z" });
  const value = decayedTaskImportance(atom, Date.parse(NOW), 30);
  assert.ok(value >= 0.1);
});

test("a non-task fact is never decayed", async () => {
  const backend = createInMemoryBackend();
  const atom = makeAtom({
    id: "f1",
    kind: "Fact",
    createdAt: daysBefore(NOW, 400),
    updatedAt: daysBefore(NOW, 400),
  });
  await backend.atoms.insertAtom(atom);

  const result = await consolidate(backend, { agentId: AGENT, now: NOW });

  assert.equal(result.tasksDecayed, 0);
  assert.equal((await backend.atoms.getAtom(AGENT, "f1"))?.importance, atom.importance);
  await backend.close();
});

// ---------------------------------------------------------------------------
// Episodes.
// ---------------------------------------------------------------------------

test("an episode with live facts stays open", async () => {
  const backend = createInMemoryBackend();
  const atom = makeAtom({ id: "a1" });
  await backend.atoms.insertAtom(atom);
  const episode: Episode = makeEpisode({
    id: "ep-1",
    state: "open",
    projectKeys: ["restaurant"],
    updatedAt: daysBefore(NOW, 100),
  });
  await backend.episodes.insert(episode);
  await backend.pages.upsert(makePage({ id: "page-1", episodeId: "ep-1", atomIds: ["a1"] }));

  const result = await consolidate(backend, { agentId: AGENT, now: NOW });

  assert.equal(result.episodesArchived, 0);
  assert.equal((await backend.episodes.get(AGENT, "ep-1"))?.state, "open");
  await backend.close();
});

test("an empty episode is archived, not deleted", async () => {
  const backend = createInMemoryBackend();
  const episode: Episode = makeEpisode({
    id: "ep-1",
    state: "open",
    projectKeys: [],
    updatedAt: daysBefore(NOW, 100),
  });
  await backend.episodes.insert(episode);

  const result = await consolidate(backend, { agentId: AGENT, now: NOW });

  assert.equal(result.episodesArchived, 1);
  const stored = await backend.episodes.get(AGENT, "ep-1");
  assert.ok(stored, "the episode is still there");
  assert.equal(stored.state, "archived");
  await backend.close();
});

test("a recently emptied episode is left alone", async () => {
  const backend = createInMemoryBackend();
  const episode: Episode = makeEpisode({
    id: "ep-1",
    state: "open",
    projectKeys: [],
    updatedAt: daysBefore(NOW, 2),
  });
  await backend.episodes.insert(episode);

  const result = await consolidate(backend, { agentId: AGENT, now: NOW });

  assert.equal(result.episodesArchived, 0);
  await backend.close();
});

test("an already archived episode is not archived again", async () => {
  const backend = createInMemoryBackend();
  const episode: Episode = makeEpisode({
    id: "ep-1",
    state: "archived",
    projectKeys: [],
    updatedAt: daysBefore(NOW, 100),
  });
  await backend.episodes.insert(episode);

  const result = await consolidate(backend, { agentId: AGENT, now: NOW });

  assert.equal(result.episodesArchived, 0);
  await backend.close();
});

// ---------------------------------------------------------------------------
// Projection and audit.
// ---------------------------------------------------------------------------

test("the branch pages are rebuilt from the facts", async () => {
  const backend = createInMemoryBackend();
  await backend.atoms.insertAtom(makeAtom({ id: "a1", projectKeys: ["dining"] }));

  const result = await consolidate(backend, { agentId: AGENT, now: NOW });

  assert.equal(result.pagesWritten, 1);
  const pages = await backend.pages.list(AGENT);
  assert.equal(pages.length, 1);
  assert.deepEqual(pages[0]?.atomIds, ["a1"]);
  await backend.close();
});

test("the pass is written to the audit ledger", async () => {
  const backend = createInMemoryBackend();
  await seedTask(backend);

  await consolidate(backend, { agentId: AGENT, now: NOW });

  const journal = await backend.journal.list(AGENT);
  assert.equal(journal[0]?.action, "page_regen");
  await backend.close();
});

// ---------------------------------------------------------------------------
// Trigger.
// ---------------------------------------------------------------------------

test("the trigger consolidates once and then skips", async () => {
  resetConsolidationThrottle();
  const backend = createInMemoryBackend();
  await seedTask(backend);

  const first = await maybeConsolidate(backend, { agentId: AGENT, now: NOW });
  const second = await maybeConsolidate(backend, { agentId: AGENT, now: NOW });

  assert.ok(first, "the first call consolidates");
  assert.equal(second, null, "the second call is throttled");
  await backend.close();
});

test("the trigger skips when the window has not passed", async () => {
  resetConsolidationThrottle();
  const backend = createInMemoryBackend();
  await seedTask(backend);

  await maybeConsolidate(backend, { agentId: AGENT, now: NOW, throttleMs: 60_000 });
  const skipped = await maybeConsolidate(backend, { agentId: AGENT, now: NOW, throttleMs: 60_000 });

  assert.equal(skipped, null);
  await backend.close();
});

test("the throttle is per agent", async () => {
  resetConsolidationThrottle();
  const backend = createInMemoryBackend();
  await seedTask(backend);

  await maybeConsolidate(backend, { agentId: AGENT, now: NOW });
  const other = await maybeConsolidate(backend, { agentId: "agent-b", now: NOW });

  assert.ok(other, "another agent has its own throttle");
  await backend.close();
});

test("the throttle state is forgotten on reset", async () => {
  resetConsolidationThrottle();
  const backend = createInMemoryBackend();
  await seedTask(backend);

  await maybeConsolidate(backend, { agentId: AGENT, now: NOW });
  resetConsolidationThrottle();
  const again = await maybeConsolidate(backend, { agentId: AGENT, now: NOW });

  assert.ok(again);
  await backend.close();
});
