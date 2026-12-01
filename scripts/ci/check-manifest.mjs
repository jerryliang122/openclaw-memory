#!/usr/bin/env node
// Validate the native plugin manifest without loading plugin code.
//
// The host validates `openclaw.plugin.json` before loading a plugin, so a
// broken manifest blocks plugin startup. This mirrors the required fields.
//
//   node scripts/ci/check-manifest.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const errors = [];

const manifest = JSON.parse(readFileSync(join(root, "openclaw.plugin.json"), "utf8"));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

if (typeof manifest.id !== "string" || !manifest.id.trim()) {
  errors.push("manifest.id must be a non-empty string");
}
if (typeof manifest.name !== "string" || !manifest.name.trim()) {
  errors.push("manifest.name must be a non-empty string");
}
if (typeof manifest.description !== "string" || !manifest.description.trim()) {
  errors.push("manifest.description must be a non-empty string");
}
if (manifest.kind !== "memory") {
  errors.push(`manifest.kind must be "memory" for a memory slot owner (got ${JSON.stringify(manifest.kind)})`);
}
if (!manifest.configSchema || typeof manifest.configSchema !== "object") {
  errors.push("manifest.configSchema is required (an empty object schema is valid)");
} else {
  if (manifest.configSchema.type !== "object") {
    errors.push("manifest.configSchema.type must be \"object\"");
  }
  if (manifest.configSchema.additionalProperties !== false) {
    errors.push("manifest.configSchema.additionalProperties must be false");
  }
}
if (manifest.contracts?.tools !== undefined && !Array.isArray(manifest.contracts.tools)) {
  errors.push("manifest.contracts.tools must be an array when present");
}

const compat = pkg.openclaw?.compat;
if (!compat?.pluginApi) {
  errors.push("package.json#openclaw.compat.pluginApi is required for external packages");
}
if (!pkg.openclaw?.install?.minHostVersion) {
  errors.push("package.json#openclaw.install.minHostVersion is required");
}
if (!Array.isArray(pkg.openclaw?.extensions) || pkg.openclaw.extensions.length === 0) {
  errors.push("package.json#openclaw.extensions must list at least one entry point");
}
if (pkg.peerDependencies?.openclaw === undefined) {
  errors.push("package.json#peerDependencies.openclaw is required");
}

// The manifest id and the plugin entry id must agree, otherwise the host
// registers the plugin under one id while config points at another.
const entrySource = readFileSync(join(root, "src", "index.ts"), "utf8");
const entryId = entrySource.match(/id:\s*"([^"]+)"/)?.[1];
if (entryId && entryId !== manifest.id) {
  errors.push(`manifest.id "${manifest.id}" does not match the entry id "${entryId}"`);
}

if (errors.length > 0) {
  console.error("manifest validation failed:");
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

console.log(`manifest ok: ${manifest.id} (kind=${manifest.kind}, compat=${compat.pluginApi})`);
