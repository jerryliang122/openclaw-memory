import { buildJsonPluginConfigSchema, definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import type { MemoryPluginCapability } from "openclaw/plugin-sdk/memory-host-core";

import { resolveConfig, type JerryMemoryConfig } from "./config.js";
import { createProviderRuntime } from "./provider/runtime.js";
import { createMemoryStore, type MemoryStore } from "./store/index.js";
import { createRecallTool } from "./tools/recall.js";
import { createRememberTool } from "./tools/remember.js";
import { createLogger } from "./util/logger.js";

const CONFIG_SCHEMA = {
  type: "object" as const,
  additionalProperties: false as const,
  properties: {
    dataDir: { type: "string", description: "Directory that holds the memory store." },
    maxResults: { type: "integer", minimum: 1, maximum: 100 },
    minScore: { type: "number", minimum: 0, maximum: 1 },
    autoRecall: { type: "boolean" },
    autoCapture: { type: "boolean" },
    maxRecordChars: { type: "integer", minimum: 256, maximum: 65536 },
  },
};

const FLUSH_PROMPT = [
  "Summarize the durable facts from this conversation that should survive into later sessions.",
  "Store each fact with the memory_remember tool. Skip transient chatter, and skip anything already stored.",
].join("\n");

export default definePluginEntry({
  id: "jerry-memory",
  name: "Jerry Memory",
  description: "Personal long-term memory for Jerry's OpenClaw agents.",
  configSchema: buildJsonPluginConfigSchema(CONFIG_SCHEMA),
  register(api) {
    const config: JerryMemoryConfig = resolveConfig(api.pluginConfig, api.resolvePath);
    const store: MemoryStore = createMemoryStore(config.dataDir);
    const logger = createLogger(api.logger);

    logger.info(
      `jerry-memory registered (dataDir=${config.dataDir}, autoRecall=${config.autoRecall}, autoCapture=${config.autoCapture})`,
    );

    const providerRuntime = createProviderRuntime({ config, store, logger });

    const capability: MemoryPluginCapability = {
      providerRuntime,
      /**
       * Host-completed flush plan with a tools arm: the host runs a silent turn
       * and persists through this plugin's own tools, so no workspace file
       * access is required.
       */
      providerFlushPlanResolver: () =>
        config.autoCapture
          ? {
              prompt: FLUSH_PROMPT,
              systemPrompt:
                "You persist durable memories. Use memory_remember for each fact worth keeping, then stop.",
              persistenceToolNames: ["memory_remember"],
              lookupToolNames: ["memory_recall"],
            }
          : null,
      recallToolNames: ["memory_recall"],
      deterministicRecallToolName: "memory_recall",
      supportsPrivateTranscriptRecall: false,
    };

    api.registerMemoryCapability(capability);

    api.registerTool(createRecallTool({ config, store }));
    api.registerTool(createRememberTool({ config, store }));

    api.registerLearnContribution({
      medium: "memory",
      toolNames: ["memory_remember"],
      requiredToolNames: ["memory_remember"],
      buildGuidance: ({ availableTools }) => {
        if (!availableTools.has("memory_remember")) {
          return {
            lines: ["The memory_remember tool is unavailable in this turn, so nothing can be stored."],
          };
        }
        return {
          lines: [
            "Store what was learned with memory_remember.",
            "Write each fact as a standalone sentence that still makes sense in a later session.",
            "Prefer a few durable facts over a long summary.",
          ],
        };
      },
      unavailableText: "This turn cannot write to memory.",
    });

    api.registerGatewayMethod("jerry-memory.status", async () => {
      const records = await store.list("default");
      return {
        pluginId: api.id,
        dataDir: config.dataDir,
        autoRecall: config.autoRecall,
        autoCapture: config.autoCapture,
        maxResults: config.maxResults,
        minScore: config.minScore,
        // Only a coarse count is exposed here; record content stays in the store.
        defaultAgentRecords: records.length,
      };
    });
  },
});
