import assert from "node:assert/strict";
import { test } from "node:test";

import { parseArgs } from "./cli.js";

/**
 * Tests for the ops CLI's argument parsing.
 *
 * The CLI is the door an operator uses when something is wrong, so its
 * failure modes matter more than its happy path: a mistyped option must
 * produce a usage message, never a silent default that operates on the wrong
 * directory.
 */

test("a command with no options uses the documented defaults", () => {
  const parsed = parseArgs(["status"]);
  assert.ok(!("error" in parsed));
  assert.equal(parsed.command, "status");
  assert.equal(parsed.dataDir, "./data");
  assert.equal(parsed.agentId, "default");
});

test("every option is read", () => {
  const parsed = parseArgs([
    "export",
    "--data-dir",
    "/tmp/store",
    "--agent",
    "agent-a",
    "--out",
    "/tmp/backup.json",
  ]);
  assert.ok(!("error" in parsed));
  assert.equal(parsed.command, "export");
  assert.equal(parsed.dataDir, "/tmp/store");
  assert.equal(parsed.agentId, "agent-a");
  assert.equal(parsed.out, "/tmp/backup.json");
});

test("the input file is read", () => {
  const parsed = parseArgs(["import", "--in", "/tmp/backup.json"]);
  assert.ok(!("error" in parsed));
  assert.equal(parsed.in, "/tmp/backup.json");
});

test("an option without its value is rejected", () => {
  for (const option of ["--data-dir", "--agent", "--out", "--in"]) {
    const parsed = parseArgs(["status", option]);
    assert.ok("error" in parsed, `${option} must need a value`);
    assert.match(parsed.error, /needs a value/);
  }
});

test("an unknown option is rejected", () => {
  const parsed = parseArgs(["status", "--wat"]);
  assert.ok("error" in parsed);
  assert.match(parsed.error, /unknown option/);
});

test("two commands are rejected", () => {
  const parsed = parseArgs(["status", "doctor"]);
  assert.ok("error" in parsed);
  assert.match(parsed.error, /unexpected argument/);
});

test("no command at all prints the usage", () => {
  const parsed = parseArgs([]);
  assert.ok("error" in parsed);
  assert.match(parsed.error, /Usage:/);
});

test("help prints the usage and exits cleanly", () => {
  for (const flag of ["-h", "--help"]) {
    const parsed = parseArgs([flag]);
    assert.ok("error" in parsed);
    assert.match(parsed.error, /Usage:/);
  }
});

test("the usage lists every command", () => {
  const parsed = parseArgs(["--help"]);
  assert.ok("error" in parsed);
  for (const command of ["status", "export", "import", "doctor", "replay"]) {
    assert.match(parsed.error, new RegExp(command));
  }
});
