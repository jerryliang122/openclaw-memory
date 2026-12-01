import { buildJsonPluginConfigSchema, definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import type { MemoryPluginCapability } from "openclaw/plugin-sdk/memory-host-core";

import { PLUGIN_CONFIG_SCHEMA, resolveConfig, type JerryMemoryConfig } from "./config.js";
import { buildPromptSection } from "./provider/prompt.js";
import { createProviderRuntime } from "./provider/runtime.js";
import { createMemoryService } from "./service.js";
import { TOOL_NAMES } from "./tools/names.js";
import { createDiaryAppendTool, createDiaryReadTool } from "./tools/diary.js";
import { createGetTool, createSearchTool } from "./tools/search.js";
import { createJournalTool, createTreeTool } from "./tools/tree.js";
import { createForgetTool, createRememberTool } from "./tools/write.js";
import { createLogger } from "./util/logger.js";

/**
 * What the host asks the model to do before it compresses the conversation.
 *
 * Two jobs, in this order:
 *
 * 1. **Facts** — the durable ones, one per `memory_remember` call.
 * 2. **The day's diary** — one narrative entry. The fact list says *what* is
 *    true; the diary says *what happened*. They are different surfaces: the
 *    fact pipeline keeps a handful of standalone sentences, while the diary
 *    keeps the story of a day, including the parts that never became facts.
 *
 * The diary instruction comes second on purpose: after the model has
 * extracted the facts, it knows what is worth keeping and can write the
 * narrative around it.
 */
const FLUSH_PROMPT = [
  "Summarize the durable facts from this conversation that should survive into later sessions.",
  "Store each fact with the memory_remember tool. Skip transient chatter, and skip anything already stored.",
  "Then write one diary entry for the day with the memory_diary_append tool.",
  "Write it as a short narrative of what actually happened: what was discussed, what was decided, what was tried, and what was left unfinished.",
  "Do not repeat the facts you just stored as a list — the diary is the story around them, not a copy of them.",
  "Skip the diary entry if this conversation was pure small talk and nothing happened worth retelling.",
].join("\n");

export default definePluginEntry({
  id: "jerry-memory",
  name: "Jerry Memory",
  description: "Personal long-term memory for Jerry's OpenClaw agents.",
  configSchema: buildJsonPluginConfigSchema(PLUGIN_CONFIG_SCHEMA),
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
       *
       * The diary is written from the same silent turn, because that is the
       * only moment where the model still has the whole conversation in front
       * of it. The plugin itself never appends raw conversation text — a
       * diary that the plugin wrote by itself would be a transcript, not a
       * memory, and would store everything including the parts nobody wants
       * kept.
       *
       * `autoCapture: false` disables the whole arm, so with it off nothing is
       * ever written automatically.
       */
      providerFlushPlanResolver: () =>
        config.autoCapture
          ? {
              prompt: FLUSH_PROMPT,
              systemPrompt:
                "You persist durable memories and the day's diary. Use memory_remember for each fact worth keeping, and memory_diary_append once for a narrative of the day. Then stop.",
              persistenceToolNames: [TOOL_NAMES.remember, TOOL_NAMES.diaryAppend],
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
    // The diary is a parallel surface to the fact tree. Both tools are always
    // registered: reading a diary written earlier must work even when
    // automatic capture is off, and the owner may still ask for a diary entry
    // to be written explicitly. What `autoCapture` gates is the *automatic*
    // trigger — the flush plan — not the capability.
    api.registerTool(createDiaryAppendTool({ config, getBackend }));
    api.registerTool(createDiaryReadTool({ config, getBackend }));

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
      const diary = await backend.diary.count("default");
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
        defaultAgentDiaryEntries: diary,
      };
    });
  },
});
