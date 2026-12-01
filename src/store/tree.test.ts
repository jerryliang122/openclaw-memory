import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { SqliteBackend } from "./sqlite-backend.js";
import {
  attachAtom,
  buildTree,
  getNode,
  pathOf,
  regeneratePages,
  UNFILED_EPISODE_ID,
  UNFILED_EPISODE_KEY,
} from "./tree.js";
import { createInMemoryBackend } from "./in-memory-backend.js";
import { makeAtom, makeEpisode, makePage } from "./fixtures.js";
import type { MemoryNode } from "../model/types.js";
import type { MemoryBackend } from "./repositories.js";
import type { TreeEntry } from "./tree-types.js";

/**
 * Tree projection tests (issue #13).
 *
 * The invariant that matters most: the tree is a **view**. Facts live in the
 * atoms; deleting the projection must never lose a fact.
 */

const AGENT = "agent-a";

async function withBackend(fn: (backend: MemoryBackend) => Promise<void>): Promise<void> {
  const backend = createInMemoryBackend();
  try {
    await fn(backend);
  } finally {
    await backend.close();
  }
}

/** Flatten a tree into `path` strings for easy assertions. */
function paths(entries: TreeEntry[]): string[] {
  const result: string[] = [];
  const walk = (nodes: TreeEntry[]): void => {
    for (const entry of nodes) {
      result.push(entry.node.path.join(" › "));
      walk(entry.children);
    }
  };
  walk(entries);
  return result;
}

/** Flatten the leaf nodes of a tree for coverage assertions. */
function leaves(entries: TreeEntry[]): MemoryNode[] {
  const result: MemoryNode[] = [];
  const walk = (nodes: TreeEntry[]): void => {
    for (const entry of nodes) {
      if (entry.node.kind === "leaf") result.push(entry.node);
      walk(entry.children);
    }
  };
  walk(entries);
  return result;
}

test("the tree shows root -> branch -> leaf with readable paths", async () => {
  await withBackend(async (backend) => {
    await backend.episodes.insert(makeEpisode({ id: "ep-1", title: "订餐厅" }));
    await backend.pages.upsert({
      ...makePage({ id: "page-1", key: "忌口", title: "忌口", episodeId: "ep-1" }),
      atomIds: ["atom-1"],
    });
    await backend.atoms.insertAtom(
      makeAtom({ id: "atom-1", text: "jerry 不吃辣", episodeId: undefined } as never),
    );

    const tree = await buildTree(backend, { agentId: AGENT });

    assert.equal(tree.length, 1);
    assert.equal(tree[0]?.node.kind, "root");
    assert.equal(tree[0]?.node.title, "订餐厅");
    assert.equal(tree[0]?.children.length, 1);
    assert.equal(tree[0]?.children[0]?.node.kind, "branch");
    assert.equal(tree[0]?.children[0]?.node.title, "忌口");
    assert.equal(tree[0]?.children[0]?.children.length, 1);
    assert.equal(tree[0]?.children[0]?.children[0]?.node.kind, "leaf");
    assert.equal(tree[0]?.children[0]?.children[0]?.node.atom?.id, "atom-1");

    assert.ok(paths(tree).includes("订餐厅 › 忌口 › jerry 不吃辣"));
  });
});

test("a fact with no episode is filed under the unfiled root, not dropped", async () => {
  await withBackend(async (backend) => {
    await backend.atoms.insertAtom(makeAtom({ id: "atom-1", text: "jerry 不吃辣" }));

    const tree = await buildTree(backend, { agentId: AGENT });
    const flat = paths(tree);

    assert.ok(flat.some((path) => path.includes("jerry 不吃辣")));
    // The fact is reachable — a fact you cannot find is a fact you lost.
    const leaf = tree[0]?.children[0]?.children[0]?.node;
    assert.equal(leaf?.kind, "leaf");
    assert.equal(leaf?.atom?.id, "atom-1");
  });
});

test("the tree is a projection: deleting the pages keeps the facts", async () => {
  await withBackend(async (backend) => {
    await backend.episodes.insert(makeEpisode({ id: "ep-1", title: "订餐厅" }));
    await backend.pages.upsert({
      ...makePage({ id: "page-1", key: "忌口", episodeId: "ep-1" }),
      atomIds: ["atom-1"],
    });
    await backend.atoms.insertAtom(makeAtom({ id: "atom-1", text: "jerry 不吃辣" }));

    // Rebuild the pages from the atoms alone.
    const written = await regeneratePages(backend, AGENT);
    assert.ok(written >= 1);

    // The fact is still there, and still reachable.
    const atom = await backend.atoms.getAtom(AGENT, "atom-1");
    assert.equal(atom?.text, "jerry 不吃辣");
    const tree = await buildTree(backend, { agentId: AGENT });
    assert.ok(paths(tree).some((path) => path.includes("jerry 不吃辣")));
  });
});

test("superseded atoms leave the tree unless inactive atoms are requested", async () => {
  await withBackend(async (backend) => {
    await backend.atoms.insertAtom(makeAtom({ id: "atom-1", text: "leo 不吃辣" }));
    await backend.atoms.insertAtom(
      makeAtom({ id: "atom-2", text: "leo 吃辣", status: "superseded" }),
    );

    const active = await buildTree(backend, { agentId: AGENT });
    const activePaths = paths(active).join("|");
    assert.ok(activePaths.includes("leo 不吃辣"));
    assert.ok(!activePaths.includes("leo 吃辣"));

    const withInactive = await buildTree(backend, { agentId: AGENT, includeInactive: true });
    assert.ok(paths(withInactive).join("|").includes("leo 吃辣"));
  });
});

test("a missing node resolves to null, never a fabricated empty node", async () => {
  await withBackend(async (backend) => {
    await backend.atoms.insertAtom(makeAtom({ id: "atom-1", text: "jerry 不吃辣" }));

    assert.equal(await getNode(backend, { agentId: AGENT }, "nope"), null);
    const found = await getNode(backend, { agentId: AGENT }, "atom-1");
    assert.equal(found?.kind, "leaf");
  });
});

test("pathOf returns the path of a leaf", async () => {
  await withBackend(async (backend) => {
    await backend.episodes.insert(makeEpisode({ id: "ep-1", title: "订餐厅" }));
    await backend.pages.upsert({
      ...makePage({ id: "page-1", key: "忌口", title: "忌口", episodeId: "ep-1" }),
      atomIds: ["atom-1"],
    });
    await backend.atoms.insertAtom(makeAtom({ id: "atom-1", text: "jerry 不吃辣" }));

    const path = await pathOf(backend, { agentId: AGENT }, "atom-1");
    assert.deepEqual(path, ["订餐厅", "忌口", "jerry 不吃辣"]);
    assert.deepEqual(await pathOf(backend, { agentId: AGENT }, "nope"), []);
  });
});

test("attachAtom puts a fact under a page so it always has a home", async () => {
  await withBackend(async (backend) => {
    const episode = makeEpisode({ id: "ep-1", title: "订餐厅" });
    await backend.episodes.insert(episode);
    const atom = makeAtom({ id: "atom-1", text: "jerry 不吃辣", projectKeys: ["忌口"] });
    await backend.atoms.insertAtom(atom);

    const result = await attachAtom(backend, atom, episode);
    assert.ok(result.page.atomIds.includes("atom-1"));

    const tree = await buildTree(backend, { agentId: AGENT });
    assert.ok(paths(tree).some((path) => path.includes("jerry 不吃辣")));
  });
});

test("the tree never crosses the agent boundary", async () => {
  await withBackend(async (backend) => {
    await backend.atoms.insertAtom(makeAtom({ id: "atom-a", agentId: "agent-a", text: "a 的事实" }));
    await backend.atoms.insertAtom(makeAtom({ id: "atom-b", agentId: "agent-b", text: "b 的事实" }));

    const treeA = await buildTree(backend, { agentId: "agent-a" });
    const flatA = paths(treeA).join("|");
    assert.ok(flatA.includes("a 的事实"));
    assert.ok(!flatA.includes("b 的事实"));
  });
});

test("a page with no episode files its atom under the unfiled root", async () => {
  await withBackend(async (backend) => {
    await backend.pages.upsert(
      makePage({ id: "page-1", key: "忌口", title: "忌口", atomIds: ["atom-1"] }),
    );
    await backend.atoms.insertAtom(makeAtom({ id: "atom-1", text: "jerry 不吃辣" }));

    const tree = await buildTree(backend, { agentId: AGENT });
    const unfiledRoot = tree.find((entry) => entry.node.id === UNFILED_EPISODE_ID);
    assert.ok(unfiledRoot, "the unfiled root is emitted for an unscoped page");
    assert.equal(unfiledRoot.children.length, 1);
    const branch = unfiledRoot.children[0];
    assert.equal(branch?.node.id, "page-1");
    assert.equal(branch?.node.title, "忌口");
    assert.equal(branch?.node.parentId, UNFILED_EPISODE_ID);
    assert.deepEqual(branch?.node.path, [UNFILED_EPISODE_KEY, "忌口"]);
    assert.equal(leaves(tree).filter((leaf) => leaf.id === "atom-1").length, 1);
    assert.deepEqual(await pathOf(backend, { agentId: AGENT }, "atom-1"), [
      UNFILED_EPISODE_KEY,
      "忌口",
      "jerry 不吃辣",
    ]);
    assert.ok((await pathOf(backend, { agentId: AGENT }, "atom-1")).length > 0);
  });
});

test("a page whose episode does not exist still files its atom under the unfiled root", async () => {
  await withBackend(async (backend) => {
    await backend.pages.upsert(
      makePage({
        id: "page-1",
        key: "忌口",
        title: "忌口",
        episodeId: "ep-missing",
        atomIds: ["atom-1"],
      }),
    );
    await backend.atoms.insertAtom(makeAtom({ id: "atom-1", text: "jerry 不吃辣" }));

    const tree = await buildTree(backend, { agentId: AGENT });
    const unfiledRoot = tree.find((entry) => entry.node.id === UNFILED_EPISODE_ID);
    assert.ok(unfiledRoot, "a dangling episode id must not drop the fact");
    assert.equal(leaves(tree).filter((leaf) => leaf.id === "atom-1").length, 1);
    assert.deepEqual(await pathOf(backend, { agentId: AGENT }, "atom-1"), [
      UNFILED_EPISODE_KEY,
      "忌口",
      "jerry 不吃辣",
    ]);
    assert.ok((await pathOf(backend, { agentId: AGENT }, "atom-1")).length > 0);
  });
});

test("an atom owned by two pages is rendered exactly once", async () => {
  await withBackend(async (backend) => {
    await backend.episodes.insert(makeEpisode({ id: "ep-1", title: "订餐厅" }));
    await backend.pages.upsert(makePage({ id: "page-z", key: "z", title: "z", atomIds: ["atom-1"] }));
    await backend.pages.upsert(
      makePage({ id: "page-e", key: "e", title: "e", episodeId: "ep-1", atomIds: ["atom-1"] }),
    );
    await backend.atoms.insertAtom(makeAtom({ id: "atom-1", text: "jerry 不吃辣" }));

    const tree = await buildTree(backend, { agentId: AGENT });
    const matches = leaves(tree).filter((leaf) => leaf.id === "atom-1");
    assert.equal(matches.length, 1);
    // The page with a resolvable episode wins the tie.
    assert.deepEqual(matches[0]?.path, ["订餐厅", "e", "jerry 不吃辣"]);
  });
});

test("when no owning page has an episode, the lowest page id wins", async () => {
  await withBackend(async (backend) => {
    await backend.pages.upsert(makePage({ id: "page-z", key: "z", title: "z", atomIds: ["atom-1"] }));
    await backend.pages.upsert(makePage({ id: "page-a", key: "a", title: "a", atomIds: ["atom-1"] }));
    await backend.atoms.insertAtom(makeAtom({ id: "atom-1", text: "jerry 不吃辣" }));

    const tree = await buildTree(backend, { agentId: AGENT });
    const matches = leaves(tree).filter((leaf) => leaf.id === "atom-1");
    assert.equal(matches.length, 1);
    assert.deepEqual(matches[0]?.path, [UNFILED_EPISODE_KEY, "a", "jerry 不吃辣"]);
  });
});

test("after regeneratePages the atoms are still reachable in the tree", async () => {
  await withBackend(async (backend) => {
    await backend.atoms.insertAtom(
      makeAtom({ id: "atom-1", text: "jerry 不吃辣", projectKeys: ["忌口"] }),
    );
    await backend.atoms.insertAtom(makeAtom({ id: "atom-2", text: "jerry 的工位在 3 楼" }));

    // Consolidation never creates an Episode, so the regenerated pages have
    // no episodeId. This is the state that used to produce an empty tree.
    const written = await regeneratePages(backend, AGENT);
    assert.ok(written >= 1);
    const pages = await backend.pages.list(AGENT);
    assert.ok(pages.every((page) => page.episodeId === undefined));

    const tree = await buildTree(backend, { agentId: AGENT });
    assert.deepEqual(
      leaves(tree)
        .map((leaf) => leaf.id)
        .sort(),
      ["atom-1", "atom-2"],
    );
    const unfiledRoot = tree.find((entry) => entry.node.id === UNFILED_EPISODE_ID);
    assert.ok(unfiledRoot);
    assert.ok(unfiledRoot.children.length >= 1);
    assert.deepEqual(await pathOf(backend, { agentId: AGENT }, "atom-1"), [
      UNFILED_EPISODE_KEY,
      "忌口",
      "jerry 不吃辣",
    ]);
    assert.ok((await pathOf(backend, { agentId: AGENT }, "atom-2")).length > 0);
  });
});

test("the real SQLite backend keeps regenerated facts in the tree", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jerry-memory-tree-coverage-"));
  const backend = new SqliteBackend(dataDir);
  try {
    await backend.atoms.insertAtom(makeAtom({ id: "atom-1", text: "jerry 不吃辣" }));
    await backend.atoms.insertAtom(makeAtom({ id: "atom-2", text: "jerry 的工位在 3 楼" }));

    // Consolidation regenerates pages with no episode; previously this made
    // buildTree return [] against the real backend.
    const written = await regeneratePages(backend, AGENT);
    assert.ok(written >= 1);

    const tree = await buildTree(backend, { agentId: AGENT });
    assert.deepEqual(
      leaves(tree)
        .map((leaf) => leaf.id)
        .sort(),
      ["atom-1", "atom-2"],
    );
    assert.ok(tree.some((entry) => entry.node.id === UNFILED_EPISODE_ID));
    assert.ok((await pathOf(backend, { agentId: AGENT }, "atom-1")).length > 0);
    assert.ok((await pathOf(backend, { agentId: AGENT }, "atom-2")).length > 0);
  } finally {
    await backend.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("a view narrowed to one episode does not show another episode's facts", async () => {
  await withBackend(async (backend) => {
    await backend.episodes.insert(makeEpisode({ id: "ep-1", title: "订餐厅" }));
    await backend.episodes.insert(makeEpisode({ id: "ep-2", title: "写周报" }));
    await backend.pages.upsert(
      makePage({ id: "page-1", key: "忌口", title: "忌口", episodeId: "ep-1", atomIds: ["atom-1"] }),
    );
    await backend.pages.upsert(
      makePage({ id: "page-2", key: "进度", title: "进度", episodeId: "ep-2", atomIds: ["atom-2"] }),
    );
    await backend.atoms.insertAtom(makeAtom({ id: "atom-1", text: "jerry 不吃辣" }));
    await backend.atoms.insertAtom(makeAtom({ id: "atom-2", text: "jerry 周报交了" }));

    const scoped = await buildTree(backend, { agentId: AGENT, episodeId: "ep-1" });
    const scopedLeaves = leaves(scoped).map((leaf) => leaf.id);
    assert.deepEqual(scopedLeaves, ["atom-1"]);
    assert.ok(
      !paths(scoped).some((path) => path.includes("周报")),
      "another episode's facts must not leak into a narrowed view",
    );

    // The unfiltered view still shows both.
    const all = await buildTree(backend, { agentId: AGENT });
    assert.deepEqual(leaves(all).map((leaf) => leaf.id).sort(), ["atom-1", "atom-2"]);
  });
});

test("a fact keyed to another episode is hidden from a narrowed view", async () => {
  await withBackend(async (backend) => {
    await backend.episodes.insert(
      makeEpisode({ id: "ep-1", title: "订餐厅", projectKeys: ["dining"] }),
    );
    await backend.episodes.insert(
      makeEpisode({ id: "ep-2", title: "写周报", projectKeys: ["weekly"] }),
    );
    // No page claims this fact: it is routed by its project key alone.
    await backend.atoms.insertAtom(
      makeAtom({ id: "atom-1", text: "jerry 不吃辣", projectKeys: ["weekly"] }),
    );

    const scoped = await buildTree(backend, { agentId: AGENT, episodeId: "ep-1" });
    assert.equal(leaves(scoped).length, 0);

    const all = await buildTree(backend, { agentId: AGENT });
    assert.deepEqual(leaves(all).map((leaf) => leaf.id), ["atom-1"]);
  });
});
