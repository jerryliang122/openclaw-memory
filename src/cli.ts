/**
 * Operations CLI.
 *
 * The plugin's store lives in a directory on disk, so an operator needs a way
 * to look at it, back it up, restore it, and check it — without starting the
 * whole OpenClaw host. This CLI is that door.
 *
 * Run it with the shared module loader so the TypeScript sources resolve the
 * same way they do in tests:
 *
 * ```bash
 * node --experimental-transform-types --import ./scripts/test-loader.mjs src/cli.ts <command> [options]
 * ```
 */

import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveConfig } from "./config.js";
import { runDoctor } from "./ops/doctor.js";
import { createSqliteBackend } from "./store/sqlite-backend.js";
import { exportSnapshot, importSnapshot, parseSnapshot } from "./ops/snapshot.js";
import type { Logger } from "./util/logger.js";

const USAGE = [
  "jerry-memory ops",
  "",
  "Usage:",
  "  cli.ts status   [--data-dir DIR] [--agent ID]",
  "  cli.ts export   [--data-dir DIR] [--agent ID] [--out FILE]",
  "  cli.ts import   [--data-dir DIR] [--agent ID] --in FILE",
  "  cli.ts doctor   [--data-dir DIR] [--agent ID]",
  "  cli.ts replay   [--data-dir DIR]",
  "",
  "Options:",
  "  --data-dir DIR   Directory holding the memory store (default: ./data)",
  "  --agent ID       Agent whose memory to operate on (default: default)",
  "  --out FILE       Write the export to FILE instead of stdout",
  "  --in FILE        Read a snapshot from FILE",
].join("\n");

type Options = {
  command: string;
  dataDir: string;
  agentId: string;
  out?: string;
  in?: string;
};

/** Parse argv into a command and its options. */
export function parseArgs(argv: string[]): Options | { error: string } {
  const options: Options = {
    command: "",
    dataDir: "./data",
    agentId: "default",
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    switch (arg) {
      case "--data-dir": {
        const value = argv[index + 1];
        if (!value) return { error: "--data-dir needs a value" };
        options.dataDir = value;
        index += 1;
        break;
      }
      case "--agent": {
        const value = argv[index + 1];
        if (!value) return { error: "--agent needs a value" };
        options.agentId = value;
        index += 1;
        break;
      }
      case "--out": {
        const value = argv[index + 1];
        if (!value) return { error: "--out needs a value" };
        options.out = value;
        index += 1;
        break;
      }
      case "--in": {
        const value = argv[index + 1];
        if (!value) return { error: "--in needs a value" };
        options.in = value;
        index += 1;
        break;
      }
      case "-h":
      case "--help":
        return { error: USAGE };
      default:
        if (arg.startsWith("-")) return { error: `unknown option ${arg}` };
        if (options.command.length > 0) return { error: `unexpected argument ${arg}` };
        options.command = arg;
    }
  }

  if (options.command.length === 0) return { error: USAGE };
  return options;
}

/** A logger that writes to stderr, so stdout stays machine-readable. */
function createConsoleLogger(): Logger {
  return {
    debug: () => {},
    info: (message) => process.stderr.write(`${message}\n`),
    warn: (message) => process.stderr.write(`${message}\n`),
    error: (message) => process.stderr.write(`${message}\n`),
  };
}

/** Run one CLI command and return the process exit code. */
export async function runCli(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if ("error" in parsed) {
    process.stdout.write(`${parsed.error}\n`);
    return parsed.error === USAGE ? 0 : 2;
  }

  const config = resolveConfig({ dataDir: parsed.dataDir }, (input) => input);
  const logger = createConsoleLogger();
  // The CLI opens the store itself instead of going through the plugin's
  // service facade: the facade exists to share one store between the host's
  // provider runtime and its tools, and here there is exactly one consumer.
  const backend = createSqliteBackend(config.dataDir);

  try {
    switch (parsed.command) {
      case "status": {
        const atoms = await backend.atoms.listAtoms(parsed.agentId);
        const active = atoms.filter((atom) => atom.status === "active");
        const events = await backend.events.count(parsed.agentId);
        // Coarse counts only: the diary is a parallel surface, so its size is
        // reported alongside facts and events, never its contents.
        const diary = await backend.diary.count(parsed.agentId);
        process.stdout.write(
          `${JSON.stringify(
            {
              dataDir: config.dataDir,
              agentId: parsed.agentId,
              atoms: atoms.length,
              activeAtoms: active.length,
              events,
              diary,
            },
            null,
            2,
          )}\n`,
        );
        return 0;
      }

      case "export": {
        const snapshot = await exportSnapshot(backend, parsed.agentId);
        const json = `${JSON.stringify(snapshot, null, 2)}\n`;
        if (parsed.out) {
          await writeFile(parsed.out, json, "utf8");
          process.stdout.write(`exported ${snapshot.atoms.length} facts to ${parsed.out}\n`);
        } else {
          process.stdout.write(json);
        }
        return 0;
      }

      case "import": {
        if (!parsed.in) {
          process.stderr.write("import needs --in FILE\n");
          return 2;
        }
        const raw = JSON.parse(await readFile(parsed.in, "utf8")) as unknown;
        const snapshot = parseSnapshot(raw);
        const result = await importSnapshot(backend, snapshot, { agentId: parsed.agentId });
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return 0;
      }

      case "doctor": {
        const report = await runDoctor(backend, parsed.agentId);
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
        return report.ok ? 0 : 1;
      }

      case "replay": {
        const replayed = await backend.replayEventsFromMirror();
        process.stdout.write(`replayed ${replayed} events from the mirror\n`);
        return 0;
      }

      default:
        process.stderr.write(`unknown command ${parsed.command}\n${USAGE}\n`);
        return 2;
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    await backend.close();
  }
}

// Only run when executed directly, so the module stays importable in tests.
const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  process.exitCode = await runCli(process.argv.slice(2));
}
