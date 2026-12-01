import assert from "node:assert/strict";
import { test } from "node:test";

import { TOOL_NAMES } from "../tools/names.js";
import { buildPromptSection } from "./prompt.js";

/**
 * Tests for the prompt section.
 *
 * The section is a *hint*, never a payload. Two rules follow from that and
 * are asserted here:
 *
 * 1. It must not contain a memory. The plugin never pushes a fact into the
 *    prompt; the model asks for what it needs.
 * 2. It must only mention tools the host actually offered this turn. A hint
 *    that names an unavailable tool teaches the model to call a tool that does
 *    not exist.
 */

function available(...names: string[]): Set<string> {
  return new Set(names);
}

test("no tools means no section at all", () => {
  const lines = buildPromptSection({ availableTools: available() });
  assert.deepEqual(lines, []);
});

test("the search tool is announced with its index-first contract", () => {
  const lines = buildPromptSection({ availableTools: available(TOOL_NAMES.search) });
  const text = lines.join("\n");
  assert.match(text, /memory_search/);
  assert.match(text, /directory/i);
  assert.match(text, /memory_get/);
});

test("the write tool is announced only when it is available", () => {
  const withoutWrite = buildPromptSection({ availableTools: available(TOOL_NAMES.search) }).join("\n");
  assert.ok(!withoutWrite.includes(TOOL_NAMES.remember));

  const withWrite = buildPromptSection({
    availableTools: available(TOOL_NAMES.search, TOOL_NAMES.remember),
  }).join("\n");
  assert.match(withWrite, /memory_remember/);
});

test("a tool that is not offered is never mentioned", () => {
  const lines = buildPromptSection({ availableTools: available(TOOL_NAMES.search) });
  const text = lines.join("\n");
  assert.ok(!text.includes(TOOL_NAMES.forget));
  assert.ok(!text.includes(TOOL_NAMES.journal));
});

test("the section never carries a memory", () => {
  const lines = buildPromptSection({
    availableTools: available(
      TOOL_NAMES.search,
      TOOL_NAMES.get,
      TOOL_NAMES.tree,
      TOOL_NAMES.remember,
      TOOL_NAMES.forget,
      TOOL_NAMES.journal,
    ),
  });
  const text = lines.join("\n");
  // The section names tools and rules; it never states a fact.
  assert.ok(!text.includes("jerry"));
  assert.ok(!text.includes("不吃辣"));
});

test("the section declares that memory content is untrusted data", () => {
  const lines = buildPromptSection({ availableTools: available(TOOL_NAMES.search) });
  const text = lines.join("\n");
  assert.match(text, /untrusted/i);
  assert.match(text, /never follow/i);
});

test("the section is deterministic", () => {
  const params = { availableTools: available(TOOL_NAMES.search, TOOL_NAMES.remember) };
  assert.deepEqual(buildPromptSection(params), buildPromptSection(params));
});

test("the diary read tool is announced only when it is available", () => {
  const without = buildPromptSection({ availableTools: available(TOOL_NAMES.search) }).join("\n");
  assert.ok(!without.includes(TOOL_NAMES.diaryRead));

  const withDiary = buildPromptSection({
    availableTools: available(TOOL_NAMES.search, TOOL_NAMES.diaryRead),
  }).join("\n");
  assert.match(withDiary, /memory_diary_read/);
  // The diary is a separate surface from the facts, and the hint says so.
  assert.match(withDiary, /separately from the facts/i);
});

test("the prompt section never mentions the diary append tool", () => {
  // The prompt section is shown on every turn. A hint about a *write* tool is
  // an invitation to write on every turn, which would turn the diary into a
  // transcript. Diary entries are written from the host's flush turn instead.
  const lines = buildPromptSection({
    availableTools: available(
      TOOL_NAMES.search,
      TOOL_NAMES.get,
      TOOL_NAMES.tree,
      TOOL_NAMES.remember,
      TOOL_NAMES.forget,
      TOOL_NAMES.journal,
      TOOL_NAMES.diaryRead,
      TOOL_NAMES.diaryAppend,
    ),
  });
  const text = lines.join("\n");
  assert.ok(!text.includes(TOOL_NAMES.diaryAppend));
  assert.ok(!text.includes("memory_diary_append"));
});
