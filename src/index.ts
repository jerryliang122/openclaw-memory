import { buildJsonPluginConfigSchema, definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import type { MemoryPluginCapability } from "openclaw/plugin-sdk/memory-host-core";

import { resolveConfig, type JerryMemoryConfig } from "./config.js";
import { buildPromptSection } from "./provider/prompt.js";
import { createProviderRuntime } from "./provider/runtime.js";
import { createMemoryService } from "./service.js";
import { TOOL_NAMES } from "./tools/names.js";
import { createGetTool, createSearchTool } from "./tools/search.js";
import { createJournalTool, createTreeTool } from "./tools/tree.js";
import { createForgetTool, createRememberTool } from "./tools/write.js";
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
    const logger = createLogger(api.logger);

    /**
     * One store for the whole plugin. Both the provider runtime and the agent
     * tools go through it, so the database file is opened once and closed once.
     */
    const service = createMemoryService(config, logger);
    const getBackend = (): ReturnType<typeof service.backend> => service.backend();

    logger.info(
      `jerry-memory registered (dataDir=${config.dataDir}, autoRecall=${config.autoRecall}, autoCapture=${config.autoCapture})`,
    );

    const providerRuntime = createProviderRuntime({ config, service, logger });

    const capability: MemoryPluginCapability = {
      providerRuntime,
      /**
       * Tool-hint mode: the prompt section names the memory tools and nothing
       * else. No fact is ever pushed into the prompt by the plugin — the model
       * asks for what it needs, one fact at a time.
       */
      promptBuilder: buildPromptSection,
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
              persistenceToolNames: [TOOL_NAMES.remember],
              lookupToolNames: [TOOL_NAMES.search],
            }
          : null,
      recallToolNames: [TOOL_NAMES.search],
      deterministicRecallToolName: TOOL_NAMES.search,
      supportsPrivateTranscriptRecall: false,
    };

    api.registerMemoryCapability(capability);

    api.registerTool(createSearchTool({ config, getBackend }));
    api.registerTool(createGetTool({ config, getBackend }));
    api.registerTool(createTreeTool({ config, getBackend }));
    api.registerTool(createRememberTool({ config, getBackend }));
    api.registerTool(createForgetTool({ config, getBackend }));
    api.registerTool(createJournalTool({ config, getBackend }));

    api.registerLearnContribution({
      medium: "memory",
      toolNames: [TOOL_NAMES.remember],
      requiredToolNames: [TOOL_NAMES.remember],
      buildGuidance: ({ availableTools }) => {
        if (!availableTools.has(TOOL_NAMES.remember)) {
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
      const backend = await service.backend();
      const atoms = await backend.atoms.listAtoms("default", { status: "active" });
      const events = await backend.events.count("default");
      return {
        pluginId: api.id,
        dataDir: config.dataDir,
        autoRecall: config.autoRecall,
        autoCapture: config.autoCapture,
        maxResults: config.maxResults,
        minScore: config.minScore,
        // Only coarse counts are exposed here; memory content stays in the store.
        defaultAgentFacts: atoms.length,
        defaultAgentEvents: events,
      };
    });
  },
});
