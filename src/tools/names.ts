/**
 * The names of the agent-facing tools this plugin registers.
 *
 * They live in one place because three different surfaces have to agree on
 * them exactly: the tool registrations themselves, the prompt section that
 * hints at them, and the plugin manifest's `contracts.tools` list. A typo in
 * one of them is invisible until the host stops offering the tool, so the
 * names are constants rather than string literals scattered across files.
 */
export const TOOL_NAMES = {
  /** Lexical search over the agent's memory. */
  search: "memory_search",
  /** Fetch one memory by id. */
  get: "memory_get",
  /** Browse the memory tree (episode -> page -> fact). */
  tree: "memory_tree",
  /** Store a durable fact. */
  remember: "memory_remember",
  /** Retire a stored fact. */
  forget: "memory_forget",
  /** Read the audit ledger. */
  journal: "memory_journal",
  /** Append one diary entry. */
  diaryAppend: "memory_diary_append",
  /** Read diary entries, by date range or by id. */
  diaryRead: "memory_diary_read",
} as const;

/** Every tool name, in a stable order. */
export const ALL_TOOL_NAMES: readonly string[] = Object.values(TOOL_NAMES);
