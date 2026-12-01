import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_CONFIG, type JerryMemoryConfig } from "../config.js";
import { configureEnhancements, activeEnhancements, registeredEnhancements } from "../enhance.js";
import type { AtomCard, Candidate } from "../model/types.js";
import {
  createLlmDisambiguator,
  noopDisambiguator,
  type DisambiguationInput,
} from "./disambiguate.js";
import { createLlmExtractor, createRuleExtractor } from "./extractors.js";

/**
 * Tests for the M6 seams.
 *
 * The rule these seams have to keep: an enhancement that is switched on but
 * has no implementation behind it changes nothing, and an implementation that
 * misbehaves must never take the turn down.
 */

function config(overrides: Partial<JerryMemoryConfig> = {}): JerryMemoryConfig {
  return { ...DEFAULT_CONFIG, ...overrides };
}

function candidate(text: string, kind: Candidate["kind"] = "Fact"): Candidate {
  return {
    id: "c1",
    agentId: "agent-a",
    text,
    kind,
    evidence: [],
    aliases: [],
    triggers: [],
    importance: 0.5,
    origin: "owner",
    state: "pending",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function atom(text: string, kind: AtomCard["kind"] = "Fact"): AtomCard {
  return {
    id: "a1",
    agentId: "agent-a",
    text,
    kind,
    origin: "owner",
    importance: 0.5,
    aliases: [],
    triggers: [],
    projectKeys: [],
    status: "active",
    evidence: [],
    revision: "rev-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

// ---------------------------------------------------------------------------
// The rule extractor.
// ---------------------------------------------------------------------------

test("the rule extractor turns a trigger-bearing sentence into a candidate", async () => {
  const extractor = createRuleExtractor();
  const result = await extractor.extract("我喜欢用 TypeScript", { agentId: "agent-a" });

  assert.equal(extractor.id, "rule");
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0]?.agentId, "agent-a");
});

test("the rule extractor returns nothing for a sentence without a trigger", async () => {
  const extractor = createRuleExtractor();
  const result = await extractor.extract("好的", { agentId: "agent-a" });
  assert.equal(result.candidates.length, 0);
});

// ---------------------------------------------------------------------------
// The LLM extractor.
// ---------------------------------------------------------------------------

test("the LLM extractor turns a well-formed answer into candidates", async () => {
  let calls = 0;
  const extractor = createLlmExtractor(async () => {
    calls += 1;
    return JSON.stringify([
      { text: "jerry 住在杭州", kind: "Fact", triggers: ["杭州"] },
      { text: "jerry 不吃辣", kind: "Preference" },
    ]);
  });

  const result = await extractor.extract("一些话", { agentId: "agent-a" });

  assert.equal(calls, 1);
  assert.equal(extractor.id, "llm");
  assert.equal(result.candidates.length, 2);
  const first = result.candidates[0];
  assert.equal(first?.text, "jerry 住在杭州");
  assert.equal(first?.kind, "Fact");
  assert.deepEqual(first?.triggers, ["杭州"]);
  assert.equal(first?.agentId, "agent-a");
  // A model-derived fact is an agent-origin fact, never owner.
  assert.equal(first?.origin, "agent");
  assert.equal(first?.state, "pending");
  assert.ok((first?.importance ?? 0) > 0);
});

test("the LLM extractor accepts a fenced answer", async () => {
  const extractor = createLlmExtractor(async () =>
    "```json\n" + JSON.stringify([{ text: "jerry 住在杭州" }]) + "\n```",
  );
  const result = await extractor.extract("话", { agentId: "agent-a" });
  assert.equal(result.candidates.length, 1);
});

test("the LLM extractor accepts an items wrapper", async () => {
  const extractor = createLlmExtractor(async () =>
    JSON.stringify({ items: [{ text: "jerry 住在杭州" }] }),
  );
  const result = await extractor.extract("话", { agentId: "agent-a" });
  assert.equal(result.candidates.length, 1);
});

test("the LLM extractor survives invalid JSON", async () => {
  const extractor = createLlmExtractor(async () => "not json at all");
  const result = await extractor.extract("话", { agentId: "agent-a" });
  assert.deepEqual(result.candidates, []);
});

test("the LLM extractor survives a model that throws", async () => {
  const extractor = createLlmExtractor(async () => {
    throw new Error("the model is down");
  });
  const result = await extractor.extract("话", { agentId: "agent-a" });
  assert.deepEqual(result.candidates, []);
});

test("the LLM extractor skips an item without text", async () => {
  const extractor = createLlmExtractor(async () =>
    JSON.stringify([{ text: "" }, { text: "jerry 住在杭州" }, "nonsense", null]),
  );
  const result = await extractor.extract("话", { agentId: "agent-a" });
  assert.equal(result.candidates.length, 1);
});

test("the LLM extractor falls back to the rule classifier for an unknown kind", async () => {
  const extractor = createLlmExtractor(async () =>
    JSON.stringify([{ text: "我不吃辣", kind: "Nonsense" }]),
  );
  const result = await extractor.extract("话", { agentId: "agent-a" });
  assert.equal(result.candidates[0]?.kind, "Preference");
});

// ---------------------------------------------------------------------------
// The disambiguator.
// ---------------------------------------------------------------------------

test("the default disambiguator always gives up", async () => {
  const input: DisambiguationInput = {
    candidate: candidate("jerry 住在杭州"),
    conflicting: [atom("jerry 住在上海")],
  };
  const decision = await noopDisambiguator(input);
  assert.equal(decision.verdict, "unclear");
});

test("the LLM disambiguator parses a valid answer", async () => {
  const disambiguator = createLlmDisambiguator(async () =>
    JSON.stringify({ verdict: "same", conflictIndex: 0, reason: "同一件事" }),
  );

  const decision = await disambiguator({
    candidate: candidate("jerry 住在杭州"),
    conflicting: [atom("jerry 住在上海")],
  });

  assert.equal(decision.verdict, "same");
  assert.equal(decision.conflictIndex, 0);
  assert.equal(decision.reason, "同一件事");
});

test("the LLM disambiguator downgrades an out-of-range target to unclear", async () => {
  const disambiguator = createLlmDisambiguator(async () =>
    JSON.stringify({ verdict: "same", conflictIndex: 7, reason: "猜的" }),
  );

  const decision = await disambiguator({
    candidate: candidate("jerry 住在杭州"),
    conflicting: [atom("jerry 住在上海")],
  });

  assert.equal(decision.verdict, "unclear");
  assert.equal(decision.conflictIndex, undefined);
});

test("the LLM disambiguator keeps a different verdict actionable", async () => {
  const disambiguator = createLlmDisambiguator(async () =>
    JSON.stringify({ verdict: "different", conflictIndex: 7 }),
  );

  const decision = await disambiguator({
    candidate: candidate("jerry 住在杭州"),
    conflicting: [atom("jerry 住在上海")],
  });

  assert.equal(decision.verdict, "different");
  assert.ok(decision.reason.length > 0, "a reason is always given");
});

test("the LLM disambiguator survives a model that throws", async () => {
  const disambiguator = createLlmDisambiguator(async () => {
    throw new Error("the model is down");
  });

  const decision = await disambiguator({
    candidate: candidate("jerry 住在杭州"),
    conflicting: [atom("jerry 住在上海")],
  });

  assert.equal(decision.verdict, "unclear");
  assert.match(decision.reason, /the model is down/);
});

// ---------------------------------------------------------------------------
// The registration surface.
// ---------------------------------------------------------------------------

test("a switch with nothing behind it changes nothing", () => {
  configureEnhancements(null);

  const active = activeEnhancements(
    config({ llmExtraction: true, entityDisambiguation: true, vectorSearch: true }),
  );

  assert.deepEqual(active, {});
});

test("an implementation needs the switch as well", () => {
  configureEnhancements({
    extractor: createLlmExtractor(async () => "[]"),
    disambiguator: noopDisambiguator,
  });

  const off = activeEnhancements(config());
  assert.equal(off.extractor, undefined);
  assert.equal(off.disambiguator, undefined);

  const on = activeEnhancements(config({ llmExtraction: true, entityDisambiguation: true }));
  assert.ok(on.extractor);
  assert.ok(on.disambiguator);
});

test("registering replaces the previous registrations", () => {
  configureEnhancements({ extractor: createLlmExtractor(async () => "[]") });
  assert.ok(registeredEnhancements().extractor);

  configureEnhancements(null);
  assert.equal(registeredEnhancements().extractor, undefined);
});
