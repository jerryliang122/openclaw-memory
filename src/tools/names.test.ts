import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { ALL_TOOL_NAMES, TOOL_NAMES } from "./names.js";

/**
 * The tool names are stated in three places: the constants, the tool
 * registrations, and the manifest's `contracts.tools` list. A typo in any one
 * of them is invisible until the host stops offering the tool, so the
 * manifest is checked against the constants here.
 */

const MANIFEST = new URL("../../openclaw.plugin.json", import.meta.url);

test("the manifest advertises exactly the tools the plugin registers", async () => {
  const raw = await readFile(MANIFEST, "utf8");
  const manifest = JSON.parse(raw) as { contracts?: { tools?: string[] } };
  const advertised = manifest.contracts?.tools ?? [];

  assert.deepEqual(
    [...advertised].sort(),
    [...ALL_TOOL_NAMES].sort(),
    "the manifest and the tool constants must agree",
  );
});

test("every tool name is namespaced to the plugin", () => {
  for (const name of ALL_TOOL_NAMES) {
    // The namespace is the `memory_` prefix. Underscores inside the name are
    // allowed: `memory_diary_append` reads better than `memory_diaryappend`,
    // and the point of this check is that no tool escapes the plugin's
    // namespace.
    assert.match(name, /^memory_[a-z_]+$/);
  }
});

test("the tool names are unique", () => {
  assert.equal(new Set(ALL_TOOL_NAMES).size, ALL_TOOL_NAMES.length);
});

test("the flush plan and the recall capability point at real tools", () => {
  // These are the names the host uses to gate the flush arm and to run the
  // deterministic recall; they must exist.
  assert.ok(ALL_TOOL_NAMES.includes(TOOL_NAMES.remember));
  assert.ok(ALL_TOOL_NAMES.includes(TOOL_NAMES.search));
});
