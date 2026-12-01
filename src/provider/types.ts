import type { MemoryPluginCapability } from "openclaw/plugin-sdk/memory-host-core";

/**
 * Every provider-facing type is derived from the public `MemoryPluginCapability`
 * contract instead of being imported from a private module. That keeps the
 * plugin compilable against any host in the supported window
 * (>= 2026.11.10) without depending on internal type names.
 */
export type MemoryProviderRuntime = NonNullable<MemoryPluginCapability["providerRuntime"]>;
export type MemoryProviderOpenParams = Parameters<MemoryProviderRuntime["open"]>[0];
export type MemoryProviderOpenResult = Awaited<ReturnType<MemoryProviderRuntime["open"]>>;
export type MemoryProviderHandle = NonNullable<MemoryProviderOpenResult["provider"]>;
export type MemoryProviderCapabilities = MemoryProviderHandle["capabilities"];
export type MemorySearchRequest = Parameters<MemoryProviderHandle["search"]>[0];
export type MemorySearchPage = Awaited<ReturnType<MemoryProviderHandle["search"]>>;
export type MemorySearchHit = MemorySearchPage["hits"][number];
export type MemoryGetRequest = Parameters<MemoryProviderHandle["get"]>[0];
export type MemoryGetResult = Awaited<ReturnType<MemoryProviderHandle["get"]>>;
export type MemoryHealth = Awaited<ReturnType<MemoryProviderHandle["health"]>>;
export type MemoryCandidateRequest = Parameters<NonNullable<MemoryProviderHandle["candidates"]>>[0];
export type MemoryCallerContext = MemoryProviderOpenParams["context"];
export type MemoryAudience = Extract<MemoryCallerContext["authority"], { kind: "session" }>["audience"];
export type MemoryPluginFlushResolver = NonNullable<MemoryPluginCapability["providerFlushPlanResolver"]>;
export type MemoryFlushPlanDraft = ReturnType<MemoryPluginFlushResolver>;
export type MemoryPromptSectionBuilder = NonNullable<MemoryPluginCapability["promptBuilder"]>;
export type MemoryPromptSectionParams = Parameters<MemoryPromptSectionBuilder>[0];
