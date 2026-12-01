import assert from "node:assert/strict";
import { test } from "node:test";

import {
  contentTokens,
  hasNegation,
  normalizeAssertion,
  promoteCandidates,
  sharesMeaningfulOverlap,
} from "./promote.js";
import { createInMemoryBackend } from "../store/in-memory-backend.js";
import { makeAtom, makeCandidate } from "../store/fixtures.js";
import type { Candidate, FactKind } from "../model/types.js";
import type { MemoryBackend } from "../store/repositories.js";

/**
 * Promotion tests (issue #12).
 *
 * The cases here are the acceptance assertions fixed by
 * `docs/adr/ADR-002-promotion-conflict-rules.md` §5. They exist to stop the
 * implementation from drifting away from the upstream semantics we verified
 * against octop-memory v1.0.7.
 */

const AGENT = "agent-a";

async function withBackend(fn: (backend: MemoryBackend) => Promise<void>): Promise<void> {
  const backend = createInMemoryBackend();
  try {
    await fn(backend);
  } finally {
    await backend.close();
  }
}

function candidate(text: string, overrides: Partial<Candidate> = {}): Candidate {
  return makeCandidate({ agentId: AGENT, text, ...overrides });
}

test("normalizeAssertion lowercases, collapses whitespace and strips edge punctuation", () => {
  assert.equal(normalizeAssertion("  Jerry   不吃辣。 "), "jerry 不吃辣");
  assert.equal(normalizeAssertion("I   Like  Coffee!"), "i like coffee");
  assert.equal(normalizeAssertion(""), "");
});

test("hasNegation detects the negation markers, and the 'no ' rule does not fire on noise", () => {
  assert.equal(hasNegation("leo 不吃辣"), true);
  assert.equal(hasNegation("leo 吃辣"), false);
  assert.equal(hasNegation("I don't like it"), true);
  assert.equal(hasNegation("noise"), false);
  assert.equal(hasNegation("norm"), false);
  assert.equal(hasNegation("我不住杭州"), true);
});

test("contentTokens drops function words", () => {
  const tokens = contentTokens("我住在杭州");
  assert.equal(tokens.has("我"), false);
  assert.equal(tokens.has("在"), false);
  assert.equal(tokens.has("杭"), true);
  assert.equal(tokens.has("州"), true);
});

test("sharesMeaningfulOverlap needs three shared content tokens", () => {
  // 「我住在杭州」 vs 「我工作在杭州」 — the shared part is only function words.
  assert.equal(sharesMeaningfulOverlap("我住在杭州", "我工作在杭州"), false);
  // 「leo 不吃辣」 vs 「leo 吃辣」 — shares leo, 吃, 辣.
  assert.equal(sharesMeaningfulOverlap("leo 不吃辣", "leo 吃辣"), true);
});

test("a fresh candidate becomes an active atom and is journalled", async () => {
  await withBackend(async (backend) => {
    const result = await promoteCandidates(backend, [candidate("jerry 不吃辣")], { agentId: AGENT });

    assert.equal(result.promoted.length, 1);
    assert.equal(result.promoted[0]?.status, "active");
    assert.equal(result.promoted[0]?.text, "jerry 不吃辣");
    assert.equal(result.merged.length, 0);
    assert.equal(result.review.length, 0);
    assert.equal(result.rejected.length, 0);

    const entries = await backend.journal.list(AGENT);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.action, "promote");
    assert.equal(entries[0]?.subjectId, result.promoted[0]?.id);
  });
});

test("the same fact stated twice merges instead of creating a second atom", async () => {
  await withBackend(async (backend) => {
    const first = await promoteCandidates(backend, [candidate("jerry 不吃辣", { evidence: ["evt-1"] })], {
      agentId: AGENT,
    });
    const second = await promoteCandidates(
      backend,
      [candidate("jerry 不吃辣", { evidence: ["evt-2"] })],
      { agentId: AGENT },
    );

    assert.equal(second.promoted.length, 0);
    assert.equal(second.merged.length, 1);

    const active = await backend.atoms.listAtoms(AGENT, { status: "active" });
    assert.equal(active.length, 1);
    // The surviving atom absorbed the new evidence.
    assert.deepEqual(active[0]?.evidence, ["evt-1", "evt-2"]);

    const entries = await backend.journal.list(AGENT);
    assert.ok(entries.some((entry) => entry.action === "merge"));
  });
});

test("a negated fact replaced by its opposite supersedes the old atom", async () => {
  await withBackend(async (backend) => {
    const first = await promoteCandidates(backend, [candidate("leo 不吃辣")], { agentId: AGENT });
    const oldId = first.promoted[0]!.id;

    const second = await promoteCandidates(backend, [candidate("leo 吃辣")], { agentId: AGENT });

    assert.equal(second.superseded.length, 1);
    assert.equal(second.promoted.length, 1);
    assert.equal(second.review.length, 0);

    // The old atom is superseded and points at its successor.
    const old = await backend.atoms.getAtom(AGENT, oldId);
    assert.equal(old?.status, "superseded");
    assert.equal(old?.supersededBy, second.promoted[0]?.id);

    // The new atom points back.
    assert.equal(second.promoted[0]?.supersedes, oldId);

    // It left recall but stayed queryable.
    const active = await backend.atoms.listAtoms(AGENT, { status: "active" });
    assert.equal(active.length, 1);
    assert.equal(active[0]?.id, second.promoted[0]?.id);
    const matches = await backend.atoms.matchAtoms(AGENT, "辣");
    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.atomId, second.promoted[0]?.id);

    const entries = await backend.journal.list(AGENT);
    assert.ok(entries.some((entry) => entry.action === "supersede"));
  });
});

test("two facts with the same polarity are not a conflict — they coexist", async () => {
  await withBackend(async (backend) => {
    await promoteCandidates(backend, [candidate("leo 不吃辣")], { agentId: AGENT });
    const second = await promoteCandidates(backend, [candidate("leo 不吃香菜")], { agentId: AGENT });

    assert.equal(second.superseded.length, 0);
    assert.equal(second.review.length, 0);
    assert.equal(second.promoted.length, 1);

    const active = await backend.atoms.listAtoms(AGENT, { status: "active" });
    assert.equal(active.length, 2);

    const entries = await backend.journal.list(AGENT);
    assert.equal(entries.filter((entry) => entry.action === "supersede").length, 0);
  });
});

test("same polarity but a different value goes to review instead of superseding", async () => {
  await withBackend(async (backend) => {
    await promoteCandidates(backend, [candidate("我住杭州")], { agentId: AGENT });
    const second = await promoteCandidates(backend, [candidate("我住上海")], { agentId: AGENT });

    assert.equal(second.review.length, 1);
    assert.equal(second.promoted.length, 0);
    assert.equal(second.superseded.length, 0);
    assert.match(second.review[0]?.reason ?? "", /different value|correction/);

    // The existing atom is untouched.
    const active = await backend.atoms.listAtoms(AGENT, { status: "active" });
    assert.equal(active.length, 1);
    assert.equal(active[0]?.text, "我住杭州");
  });
});

test("a candidate conflicting with a different kind goes to review", async () => {
  await withBackend(async (backend) => {
    await backend.atoms.insertAtom(
      makeAtom({ id: "atom-pref", agentId: AGENT, text: "leo 不吃辣", kind: "Preference" }),
    );
    const result = await promoteCandidates(
      backend,
      [candidate("leo 不吃辣", { kind: "Decision" as FactKind })],
      { agentId: AGENT },
    );

    assert.equal(result.review.length, 1);
    assert.equal(result.promoted.length, 0);
    assert.match(result.review[0]?.reason ?? "", /different kind/);
    assert.deepEqual(result.review[0]?.conflictingAtomIds, ["atom-pref"]);

    // The existing atom is unmodified.
    const existing = await backend.atoms.getAtom(AGENT, "atom-pref");
    assert.equal(existing?.status, "active");
    assert.equal(existing?.kind, "Preference");
  });
});

test("an untrusted candidate is rejected and never reaches the store", async () => {
  await withBackend(async (backend) => {
    const tainted = candidate("某网页说 jerry 喜欢辣", { origin: "untrusted" });
    const result = await promoteCandidates(backend, [tainted], { agentId: AGENT });

    assert.equal(result.rejected.length, 1);
    assert.equal(result.rejected[0]?.id, tainted.id);
    assert.equal(result.promoted.length, 0);

    // Never stored.
    assert.equal(await backend.atoms.getCandidate(AGENT, tainted.id), null);
    assert.equal((await backend.atoms.listAtoms(AGENT)).length, 0);

    const entries = await backend.journal.list(AGENT);
    assert.ok(entries.some((entry) => entry.action === "reject"));
  });
});

test("promotion never crosses the agent boundary", async () => {
  await withBackend(async (backend) => {
    await promoteCandidates(backend, [candidate("leo 不吃辣")], { agentId: AGENT });

    const other = await promoteCandidates(
      backend,
      [candidate("leo 吃辣", { agentId: "agent-b" })],
      { agentId: "agent-b" },
    );

    // Agent B's candidate does not supersede agent A's atom.
    assert.equal(other.superseded.length, 0);
    assert.equal(other.promoted.length, 1);

    const agentA = await backend.atoms.listAtoms(AGENT, { status: "active" });
    assert.equal(agentA.length, 1);
    assert.equal(agentA[0]?.text, "leo 不吃辣");

    const agentB = await backend.atoms.listAtoms("agent-b", { status: "active" });
    assert.equal(agentB.length, 1);
    assert.equal(agentB[0]?.text, "leo 吃辣");
  });
});

test("every created atom carries evidence, importance and a revision", async () => {
  await withBackend(async (backend) => {
    const result = await promoteCandidates(
      backend,
      [candidate("jerry 不吃辣", { evidence: ["evt-1"], importance: 0.7 })],
      { agentId: AGENT },
    );

    const atom = result.promoted[0]!;
    assert.deepEqual(atom.evidence, ["evt-1"]);
    assert.ok(atom.importance >= 0 && atom.importance <= 1);
    assert.equal(atom.importance, 0.7);
    assert.ok(atom.revision.length > 0);
  });
});

test("tasks and decisions are append-only — they never supersede", async () => {
  await withBackend(async (backend) => {
    await promoteCandidates(backend, [candidate("明天买牛奶", { kind: "Task" })], { agentId: AGENT });
    const second = await promoteCandidates(
      backend,
      [candidate("后天买牛奶", { kind: "Task" })],
      { agentId: AGENT },
    );

    // Two distinct tasks stay two atoms.
    assert.equal(second.promoted.length, 1);
    assert.equal(second.superseded.length, 0);
    assert.equal((await backend.atoms.listAtoms(AGENT, { status: "active" })).length, 2);

    // A polarity flip against an existing task is held for review, not applied.
    await backend.atoms.insertAtom(
      makeAtom({ id: "atom-task", agentId: AGENT, text: "不要买牛奶", kind: "Task" }),
    );
    const third = await promoteCandidates(
      backend,
      [candidate("要买牛奶", { kind: "Task" })],
      { agentId: AGENT },
    );
    assert.equal(third.superseded.length, 0);
    assert.equal(third.review.length, 1);
  });
});
