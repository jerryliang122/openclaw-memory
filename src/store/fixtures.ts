import type { AtomCard, Candidate, DiaryEntry, Episode, EntityPage, JournalEntry, RawEvent } from "../model/types.js";

/**
 * Shared fixtures for unit tests.
 *
 * Every layer's tests use these shapes so a change to the data model surfaces
 * as one coordinated failure instead of a dozen drifting copies.
 */

let counter = 0;

/** Unique id with a readable prefix, so failures are easy to trace. */
export function testId(prefix: string): string {
  counter += 1;
  return `${prefix}-${counter}`;
}

/** Fixed ISO timestamp; tests must not depend on wall-clock time. */
export const T0 = "2026-01-01T00:00:00.000Z";
export const T1 = "2026-01-02T00:00:00.000Z";
export const T2 = "2026-01-03T00:00:00.000Z";

export function makeRawEvent(overrides: Partial<RawEvent> = {}): RawEvent {
  return {
    id: testId("evt"),
    agentId: "agent-a",
    sessionKey: "session-1",
    role: "user",
    text: "我不吃辣",
    createdAt: T0,
    ...overrides,
  };
}

export function makeCandidate(overrides: Partial<Candidate> = {}): Candidate {
  return {
    id: testId("cand"),
    agentId: "agent-a",
    text: "jerry 不吃辣",
    kind: "Preference",
    evidence: [],
    aliases: [],
    triggers: [],
    importance: 0.5,
    origin: "owner",
    state: "pending",
    createdAt: T0,
    ...overrides,
  };
}

export function makeAtom(overrides: Partial<AtomCard> = {}): AtomCard {
  return {
    id: testId("atom"),
    agentId: "agent-a",
    text: "jerry 不吃辣",
    kind: "Preference",
    origin: "owner",
    importance: 0.6,
    aliases: [],
    triggers: ["辣"],
    projectKeys: [],
    status: "active",
    evidence: [],
    revision: "rev-1",
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

export function makeEpisode(overrides: Partial<Episode> = {}): Episode {
  return {
    id: testId("ep"),
    agentId: "agent-a",
    title: "订餐厅",
    state: "open",
    projectKeys: [],
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

export function makePage(overrides: Partial<EntityPage> = {}): EntityPage {
  return {
    id: testId("page"),
    agentId: "agent-a",
    key: "忌口",
    title: "忌口",
    atomIds: [],
    version: 1,
    generatedAt: T0,
    ...overrides,
  };
}

export function makeJournalEntry(overrides: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id: testId("jrn"),
    agentId: "agent-a",
    action: "promote",
    subjectId: testId("subject"),
    createdAt: T0,
    ...overrides,
  };
}

export function makeDiaryEntry(overrides: Partial<DiaryEntry> = {}): DiaryEntry {
  return {
    id: testId("diary"),
    agentId: "agent-a",
    date: "2026-01-01",
    text: "今天把记忆插件的存储层跑通了。",
    origin: "owner",
    source: "flush",
    evidence: [],
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}
