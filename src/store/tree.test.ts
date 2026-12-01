import assert from "node:assert/strict";
import { test } from "node:test";

import { attachAtom, buildTree, getNode, pathOf, regeneratePages } from "./tree.js";
import { createInMemoryBackend } from "./in-memory-backend.js";
import { makeAtom, makeEpisode, makePage } from "./fixtures.js";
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
