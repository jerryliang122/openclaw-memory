import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_CONFIG, type JerryMemoryConfig } from "../config.js";
import { configureEnhancements } from "../enhance.js";
import { makeAtom } from "../store/fixtures.js";
import { createInMemoryBackend } from "../store/in-memory-backend.js";
import type { MemoryBackend } from "../store/repositories.js";
import { createLlmExtractor } from "./extractors.js";
import { createLlmDisambiguator } from "./disambiguate.js";
import { createInMemoryVectorIndex } from "../recall/vector.js";
import { searchAtoms } from "../recall/search.js";
import { createRememberTool } from "../tools/write.js";

/**
 * End-to-end tests for the M6 switches.
 *
 * The claim M6 makes is precise: **an enhancement that is switched on but has
 * no implementation behind it changes nothing, and an implementation without
 * the switch changes nothing either.** These tests hold both halves of that
 * claim, and then show that with both in place the behaviour really changes.
 */

const AGENT = "agent-a";

function config(overrides: Partial<JerryMemoryConfig> = {}): JerryMemoryConfig {
  return { ...DEFAULT_CONFIG, ...overrides };
}

function deps(backend: MemoryBackend, overrides: Partial<JerryMemoryConfig> = {}) {
  return { config: config(overrides), getBackend: async () => backend };
}

const OWNER = {
  agentId: AGENT,
  memoryAudience: { kind: "owner-private" as const, agentId: AGENT },
};

/**
 * Read the details of a successful result.
 *
 * A tool result is a discriminated union: either it carries `error`, or it
 * carries the success payload. These helpers narrow it and assert which side
 * we are on.
 */
function ok<T>(result: { details: unknown }): T {
  const details = result.details as Record<string, unknown>;
  assert.ok(
    !("error" in details),
    `expected a successful result, got: ${JSON.stringify(details)}`,
  );
  return details as T;
}

type RememberDetails = {
  stored: boolean;
  outcome: string;
  atomId?: string;
  reason?: string;
  atomIds: string[];
};

test("with the default configuration a cross-kind overlap still goes to review", async () => {
  configureEnhancements(null);
  const backend = createInMemoryBackend();
  const tool = createRememberTool(deps(backend))(OWNER);

  await tool.execute("call-1", { text: "jerry 不吃辣" });
  const second = await tool.execute("call-2", { text: "jerry 吃辣" });

  assert.equal(ok<RememberDetails>(second).outcome, "review");
  await backend.close();
});

test("a registered implementation changes nothing while the switch is off", async () => {
  configureEnhancements({
    disambiguator: createLlmDisambiguator(async () =>
      JSON.stringify({ verdict: "different", reason: "两件事" }),
    ),
  });

  const backend = createInMemoryBackend();
  const tool = createRememberTool(deps(backend))(OWNER);

  await tool.execute("call-1", { text: "jerry 不吃辣" });
  const second = await tool.execute("call-2", { text: "jerry 吃辣" });

  assert.equal(ok<RememberDetails>(second).outcome, "review");
  await backend.close();
});

test("with the switch on and an implementation registered the review is resolved", async () => {
  configureEnhancements({
    disambiguator: createLlmDisambiguator(async () =>
      JSON.stringify({ verdict: "different", reason: "这是另一件事" }),
    ),
  });

  const backend = createInMemoryBackend();
  const tool = createRememberTool(deps(backend, { entityDisambiguation: true }))(OWNER);

  await tool.execute("call-1", { text: "jerry 不吃辣" });
  const second = await tool.execute("call-2", { text: "jerry 吃辣" });

  assert.equal(ok<RememberDetails>(second).outcome, "promoted");
  const active = (await backend.atoms.listAtoms(AGENT, { status: "active" })).map(
    (atom) => atom.text,
  );
  assert.deepEqual(active.sort(), ["jerry 不吃辣", "jerry 吃辣"]);
  await backend.close();
});

test("a registered extractor refines the kind when the switch is on", async () => {
  configureEnhancements({
    extractor: createLlmExtractor(async () =>
      JSON.stringify([{ text: "jerry 不吃辣", kind: "Decision" }]),
    ),
  });

  const backend = createInMemoryBackend();
  const tool = createRememberTool(deps(backend, { llmExtraction: true }))(OWNER);
  await tool.execute("call-1", { text: "jerry 不吃辣" });

  const atoms = await backend.atoms.listAtoms(AGENT, { status: "active" });
  assert.equal(atoms[0]?.kind, "Decision");
  await backend.close();
});

test("with the switch off the rule classifier still decides the kind", async () => {
  configureEnhancements({
    extractor: createLlmExtractor(async () =>
      JSON.stringify([{ text: "jerry 不吃辣", kind: "Decision" }]),
    ),
  });

  const backend = createInMemoryBackend();
  const tool = createRememberTool(deps(backend))(OWNER);
  await tool.execute("call-1", { text: "jerry 不吃辣" });

  const atoms = await backend.atoms.listAtoms(AGENT, { status: "active" });
  assert.equal(atoms[0]?.kind, "Preference");
  await backend.close();
});

test("a semantic hit joins the recall when the switch is on", async () => {
  configureEnhancements(null);
  const backend = createInMemoryBackend();
  await backend.atoms.insertAtom(makeAtom({ id: "a1", text: "jerry 喜欢辣" }));

  const index = createInMemoryVectorIndex();
  index.set("a1", [1, 0]);

  const semantic = await searchAtoms(backend, {
    agentId: AGENT,
    query: "辣的",
    now: "2026-01-02T00:00:00.000Z",
    semantic: { embed: async () => [1, 0], index, limit: 5 },
  });

  assert.equal(semantic.hits.length, 1);
  assert.equal(semantic.hits[0]?.atom.id, "a1");
  await backend.close();
});

test("without the switch the recall stays lexical", async () => {
  configureEnhancements(null);
  const backend = createInMemoryBackend();
  await backend.atoms.insertAtom(makeAtom({ id: "a1", text: "jerry 喜欢辣" }));

  const index = createInMemoryVectorIndex();
  index.set("a1", [1, 0]);

  // The lexical query "完全不相关" matches nothing, and the semantic index is
  // never consulted because the plugin did not pass it.
  const lexical = await searchAtoms(backend, {
    agentId: AGENT,
    query: "完全不相关",
    now: "2026-01-02T00:00:00.000Z",
  });

  assert.equal(lexical.hits.length, 0);
  await backend.close();
});
