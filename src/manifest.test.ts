import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { DEFAULT_CONFIG, PLUGIN_CONFIG_SCHEMA } from "./config.js";

/**
 * `PLUGIN_CONFIG_SCHEMA` is the code-side declaration of the config schema;
 * `openclaw.plugin.json#configSchema` is what the host reads first. If either
 * side gains an option the other does not know about, `additionalProperties:
 * false` turns that drift into a hard failure at load time, so the two are
 * pinned together here.
 *
 * The `contracts.tools` list is already checked against `ALL_TOOL_NAMES` in
 * `src/tools/names.test.ts`; that assertion is intentionally not duplicated.
 */

const MANIFEST = new URL("../openclaw.plugin.json", import.meta.url);

type ConfigSchema = {
  type?: string;
  additionalProperties?: boolean;
  properties?: unknown;
};

async function readManifestConfigSchema(): Promise<ConfigSchema> {
  const raw = await readFile(MANIFEST, "utf8");
  const manifest = JSON.parse(raw) as { configSchema?: ConfigSchema };
  const schema = manifest.configSchema;
  assert.ok(schema, "the manifest must declare a configSchema");
  return schema;
}

function propertyMap(value: unknown): Map<string, unknown> {
  assert.ok(
    value !== null && typeof value === "object" && !Array.isArray(value),
    "configSchema.properties must be an object",
  );
  return new Map(Object.entries(value));
}

const codeProperties = propertyMap(PLUGIN_CONFIG_SCHEMA.properties);
const codeKeys = [...codeProperties.keys()];
const defaultKeys = Object.keys(DEFAULT_CONFIG);

test("both schemas are closed objects", async () => {
  const manifestSchema = await readManifestConfigSchema();

  assert.equal(manifestSchema.type, "object");
  assert.equal(manifestSchema.additionalProperties, false);
  assert.equal(PLUGIN_CONFIG_SCHEMA.type, "object");
  assert.equal(PLUGIN_CONFIG_SCHEMA.additionalProperties, false);
});

test("the manifest and the code declare exactly the same config keys", async () => {
  const manifestSchema = await readManifestConfigSchema();
  const manifestKeys = [...propertyMap(manifestSchema.properties).keys()];

  assert.deepEqual(
    [...manifestKeys].sort(),
    [...codeKeys].sort(),
    "the manifest and the code must declare the same config keys",
  );
  for (const key of manifestKeys) {
    assert.ok(codeKeys.includes(key), `manifest-only config key: ${key}`);
  }
  for (const key of codeKeys) {
    assert.ok(manifestKeys.includes(key), `code-only config key: ${key}`);
  }
});

test("every property definition matches the manifest's", async () => {
  const manifestSchema = await readManifestConfigSchema();
  const manifestProperties = propertyMap(manifestSchema.properties);

  for (const [key, definition] of codeProperties) {
    assert.ok(manifestProperties.has(key), `manifest is missing a definition for ${key}`);
    assert.deepEqual(
      manifestProperties.get(key),
      definition,
      `property definition for ${key} differs between manifest and code`,
    );
  }
});

test("every schema option has a default and every default has a schema option", () => {
  for (const key of codeKeys) {
    assert.ok(defaultKeys.includes(key), `schema option ${key} has no entry in DEFAULT_CONFIG`);
  }
  for (const key of defaultKeys) {
    assert.ok(codeKeys.includes(key), `DEFAULT_CONFIG entry ${key} is not declared in the schema`);
  }
});
