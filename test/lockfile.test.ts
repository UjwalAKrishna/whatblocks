import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import {
  LockfileError,
  type LockGraph,
  type LockPackage,
} from "../src/graph.ts";
import {
  addProjectManifests,
  findLockfile,
  parseLockfile,
} from "../src/lockfile.ts";

const fixture = (name: string): Promise<string> =>
  readFile(new URL(`fixtures/${name}`, import.meta.url), "utf8");

const load = async (name: string): Promise<LockGraph> =>
  parseLockfile(await fixture(name));

function get(graph: LockGraph, id: string): LockPackage {
  const found = graph.packages.get(id);
  assert.ok(found, `${id} is not in ${[...graph.packages.keys()].join(", ")}`);
  return found;
}

const requests = (item: LockPackage): string[] =>
  item.requestedBy
    .map(
      (request) =>
        `${request.direct ? "direct " : ""}${request.parent} ${request.range}`,
    )
    .sort();

describe("npm lockfile v3", () => {
  test("lists every installed copy once, under its real name", async () => {
    const graph = await load("npm-v3.json");
    assert.equal(graph.kind, "npm");
    assert.deepEqual([...graph.packages.keys()].sort(), [
      "deep@1.1.0",
      "deep@3.0.0",
      "old-widget@2.1.0",
      "react@18.2.0",
      "tool@1.0.0",
      "widget@1.0.0",
      "widget@2.0.0",
    ]);
  });

  test("reads peers, optional peers and both forms of engines", async () => {
    const graph = await load("npm-v3.json");
    const widget = get(graph, "widget@1.0.0");
    assert.deepEqual(widget.peers, { react: "^18" });
    assert.deepEqual([...widget.optionalPeers], ["react"]);
    assert.equal(widget.nodeEngine, null);
    assert.equal(get(graph, "react@18.2.0").nodeEngine, ">=0.10.0");
    assert.equal(get(graph, "deep@1.1.0").nodeEngine, ">= 0.6");
  });

  test("links a request to the copy Node would load", async () => {
    const graph = await load("npm-v3.json");
    assert.deepEqual(requests(get(graph, "deep@1.1.0")), [
      "widget@1.0.0 ~1.1.0",
    ]);
    assert.deepEqual(requests(get(graph, "deep@3.0.0")), [
      "old-widget@2.1.0 ^3.0.0",
    ]);
    assert.deepEqual(requests(get(graph, "widget@1.0.0")), ["direct . ^1.0.0"]);
    assert.deepEqual(requests(get(graph, "widget@2.0.0")), [
      "direct packages/ui ^2.0.0",
    ]);
    assert.deepEqual(requests(get(graph, "old-widget@2.1.0")), [
      "direct . ^2.0.0",
    ]);
    assert.deepEqual(requests(get(graph, "tool@1.0.0")), ["direct . ^1.0.0"]);
  });

  test("records workspaces and where packages came from", async () => {
    const graph = await load("npm-v3.json");
    assert.deepEqual(graph.workspaces, [
      { name: "shop", path: ".", peers: {}, nodeEngine: "^20" },
      {
        name: "@shop/ui",
        path: "packages/ui",
        peers: { react: "^18" },
        nodeEngine: null,
      },
    ]);
    assert.deepEqual(get(graph, "deep@1.1.0").source, {
      kind: "registry",
      host: "npm.example.test",
    });
    assert.deepEqual(get(graph, "tool@1.0.0").source, {
      kind: "other",
      detail: "git+ssh://github.com/example/tool.git",
    });
  });
});

describe("npm lockfile v1", () => {
  test("walks nested trees and leaves peers unknown", async () => {
    const graph = await load("npm-v1.json");
    assert.equal(get(graph, "widget@1.0.0").peers, undefined);
    assert.equal(get(graph, "widget@1.0.0").nodeEngine, undefined);
    assert.deepEqual(requests(get(graph, "deep@1.1.0")), [
      "widget@1.0.0 ^1.0.0",
    ]);
    assert.deepEqual(requests(get(graph, "deep@3.0.0")), [
      "old-widget@2.1.0 ^3.0.0",
    ]);
    assert.deepEqual(requests(get(graph, "react@17.0.2")), [
      "widget@1.0.0 ^17.0.0",
    ]);
  });

  test("keeps credentials in a git URL out of the graph", async () => {
    const graph = await load("npm-v1.json");
    const tool = [...graph.packages.values()].find(
      (item) => item.name === "tool",
    );
    assert.deepEqual(tool?.source, {
      kind: "other",
      detail: "git+https://github.com/example/tool.git",
    });
  });
});

describe("pnpm lockfiles", () => {
  test("version 5.4", async () => {
    const graph = await load("pnpm-v5.yaml");
    assert.deepEqual([...graph.packages.keys()].sort(), [
      "@scope/kit@1.2.0",
      "react@17.0.2",
      "widget@1.0.0",
    ]);
    assert.equal(get(graph, "@scope/kit@1.2.0").nodeEngine, ">=12");
    assert.deepEqual(get(graph, "@scope/kit@1.2.0").peers, {
      react: "^16 || ^17",
    });
    assert.deepEqual(requests(get(graph, "widget@1.0.0")), [
      "@scope/kit@1.2.0 null",
      "direct . ^1.0.0",
    ]);
  });

  test("version 6.0", async () => {
    const graph = await load("pnpm-v6.yaml");
    assert.deepEqual(requests(get(graph, "widget@1.0.0")), ["direct . ^1.0.0"]);
    assert.deepEqual(requests(get(graph, "old-widget@2.1.0")), [
      "direct packages/ui ^2.0.0",
    ]);
    assert.deepEqual(requests(get(graph, "react@18.2.0")), [
      "direct . ^18.0.0",
      "widget@1.0.0 null",
    ]);
  });

  test("version 9, with a leading document about pnpm itself", async () => {
    const graph = await load("pnpm-v9.yaml");
    assert.deepEqual([...graph.packages.keys()].sort(), [
      "@scope/kit@3.1.0",
      "old-widget@2.1.0",
      "patched@0.4.0",
      "react@18.2.0",
      "widget@1.0.0",
    ]);
    assert.equal(get(graph, "@scope/kit@3.1.0").nodeEngine, "^18.18.0 || >=20");
    assert.deepEqual(
      [...get(graph, "widget@1.0.0").optionalPeers],
      ["@types/react"],
    );
    assert.equal(get(graph, "patched@0.4.0").source.kind, "other");
  });

  test("version 9 resolves catalogs and aliases", async () => {
    const graph = await load("pnpm-v9.yaml");
    assert.ok(
      requests(get(graph, "react@18.2.0")).includes("direct . ^18.2.0"),
    );
    assert.deepEqual(requests(get(graph, "widget@1.0.0")), [
      "@scope/kit@3.1.0 null",
      "direct packages/ui ^1.0.0",
    ]);
    assert.deepEqual(requests(get(graph, "old-widget@2.1.0")), [
      "direct packages/ui ^2.0.0",
    ]);
  });

  test("versions outside 5.3 to 9 are refused by name", () => {
    assert.throws(
      () => parseLockfile("lockfileVersion: 5.1\n"),
      /version 5.1 is not supported/,
    );
    const next =
      '---\n{\n\t"lockfileVersion": "13.0",\n\t"packages": {\n\t},\n}\n';
    assert.throws(
      () => parseLockfile(next),
      /pnpm lockfile version 13 is not supported/,
    );
  });
});

describe("yarn lockfiles", () => {
  test("yarn 1", async () => {
    const graph = await load("yarn-v1.lock");
    assert.equal(graph.kind, "yarn");
    assert.deepEqual([...graph.packages.keys()].sort(), [
      "@scope/kit@3.1.0",
      "any-widget@4.0.0",
      "deep@1.1.0",
      "old-widget@2.1.0",
      "react@17.0.2",
      "tool@1.0.0",
      "widget@1.0.0",
    ]);
    assert.equal(get(graph, "widget@1.0.0").peers, undefined);
    assert.deepEqual(requests(get(graph, "deep@1.1.0")), [
      "@scope/kit@3.1.0 ~1.1.0",
    ]);
    assert.equal(get(graph, "tool@1.0.0").source.kind, "other");
  });

  test("yarn 1 with a merge conflict is an error", async () => {
    const text = (await fixture("yarn-v1.lock")).replace(
      "react@^17",
      "<<<<<<< HEAD\nreact@^17",
    );
    assert.throws(() => parseLockfile(text), /merge conflict at line 26/);
  });

  test("yarn 2 and later", async () => {
    const graph = await load("yarn-v8.lock");
    assert.equal(graph.kind, "yarn-berry");
    const widget = get(graph, "widget@1.0.0");
    assert.deepEqual(widget.peers, { react: "^18" });
    assert.deepEqual([...widget.optionalPeers], ["react"]);
    assert.deepEqual(widget.source, { kind: "registry", host: null });
    assert.deepEqual(requests(widget), [
      "@scope/kit@3.1.0 ^1.0.0",
      "direct . null",
    ]);
    assert.deepEqual(requests(get(graph, "old-widget@2.1.0")), [
      "direct packages/ui ^2.0.0",
    ]);
    assert.equal(get(graph, "tool@1.0.0").source.kind, "other");
  });

  test("yarn 2 links a dependency rewritten by resolutions to the only installed copy", async () => {
    const graph = await load("yarn-v8.lock");
    assert.deepEqual(requests(get(graph, "deep@1.1.0")), [
      "@scope/kit@3.1.0 ^1.0.0",
    ]);
    assert.deepEqual(get(graph, "deep@1.1.0").source, {
      kind: "registry",
      host: "npm.example.test",
    });
  });
});

test("other content is refused", () => {
  assert.throws(
    () => parseLockfile("hello"),
    /not an npm, pnpm or yarn lockfile/,
  );
  assert.throws(() => parseLockfile("{"), /not valid JSON/);
  assert.throws(() => parseLockfile('{"name":"x"}'), /not an npm lockfile/);
  assert.throws(
    () => parseLockfile("lockfileVersion: '9.0'\npackages: &a\n"),
    LockfileError,
  );
});

test("every lockfile format records the name a package is installed under", async () => {
  for (const [file, id] of [
    ["npm-v3.json", "old-widget@2.1.0"],
    ["npm-v1.json", "old-widget@2.1.0"],
    ["pnpm-v6.yaml", "old-widget@2.1.0"],
    ["pnpm-v9.yaml", "old-widget@2.1.0"],
    ["yarn-v1.lock", "old-widget@2.1.0"],
    ["yarn-v8.lock", "old-widget@2.1.0"],
  ] as const) {
    const graph = await load(file);
    assert.deepEqual([...get(graph, id).aliases], ["legacy"], file);
  }
  const pnpm5 = parseLockfile(`lockfileVersion: 5.4
specifiers:
  legacy: npm:old-widget@^2.0.0
dependencies:
  legacy: /old-widget/2.1.0
packages:
  /old-widget/2.1.0:
    resolution: { integrity: sha512-aaaa== }
`);
  assert.deepEqual([...get(pnpm5, "old-widget@2.1.0").aliases], ["legacy"]);
});

describe("project folder", () => {
  let root = "";
  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "whatblocks-lock-"));
  });
  after(() => rm(root, { recursive: true, force: true }));

  const project = async (
    name: string,
    files: Record<string, string>,
  ): Promise<string> => {
    const folder = path.join(root, name);
    for (const [file, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(folder, file)), { recursive: true });
      await writeFile(path.join(folder, file), text);
    }
    return folder;
  };

  test("finds the only lockfile", async () => {
    const folder = await project("one", { "yarn.lock": "" });
    assert.equal(await findLockfile(folder), path.join(folder, "yarn.lock"));
  });

  test("uses packageManager to choose between two, and asks otherwise", async () => {
    const files = { "yarn.lock": "", "pnpm-lock.yaml": "" };
    const manifest = JSON.stringify({ packageManager: "pnpm@11.0.0" });
    const chosen = await project("two", { ...files, "package.json": manifest });
    assert.equal(
      await findLockfile(chosen),
      path.join(chosen, "pnpm-lock.yaml"),
    );
    const unclear = await project("unclear", files);
    await assert.rejects(
      findLockfile(unclear),
      /pnpm-lock.yaml and yarn.lock; choose one/,
    );
  });

  test("names bun, and says when there is no lockfile", async () => {
    await assert.rejects(
      findLockfile(await project("bun", { "bun.lock": "" })),
      /bun.lock is not/,
    );
    await assert.rejects(
      findLockfile(await project("none", { "a.txt": "" })),
      /no package-lock/,
    );
  });

  test("yarn 1: direct dependencies come from package.json and its workspaces", async () => {
    const folder = await project("classic", {
      "package.json": JSON.stringify({
        name: "shop",
        workspaces: { packages: ["packages/*", "tools/**", "!packages/skip"] },
        dependencies: { "@scope/kit": "^3.0.0", missing: "^1.0.0" },
      }),
      "packages/ui/package.json": JSON.stringify({
        name: "ui",
        peerDependencies: { react: "^17" },
        devDependencies: { legacy: "npm:old-widget@^2.0.0" },
      }),
      "packages/skip/package.json": JSON.stringify({
        dependencies: { deep: "^1.0.0" },
      }),
      "tools/a/b/package.json": JSON.stringify({
        dependencies: { widget: "^1.0.0" },
      }),
      "tools/node_modules/x/package.json": JSON.stringify({
        dependencies: { deep: "^1.0.0" },
      }),
    });
    const graph = await load("yarn-v1.lock");
    await addProjectManifests(graph, folder);
    assert.deepEqual(requests(get(graph, "@scope/kit@3.1.0")), [
      "direct . ^3.0.0",
    ]);
    assert.deepEqual(requests(get(graph, "old-widget@2.1.0")), [
      "direct packages/ui ^2.0.0",
    ]);
    assert.deepEqual([...get(graph, "old-widget@2.1.0").aliases], ["legacy"]);
    assert.ok(
      requests(get(graph, "widget@1.0.0")).includes("direct tools/a/b ^1.0.0"),
    );
    assert.deepEqual(requests(get(graph, "deep@1.1.0")), [
      "@scope/kit@3.1.0 ~1.1.0",
    ]);
    assert.deepEqual(graph.workspaces, [
      {
        name: "ui",
        path: "packages/ui",
        peers: { react: "^17" },
        nodeEngine: null,
      },
    ]);
  });

  test("npm v1: direct dependencies come from package.json", async () => {
    const folder = await project("npm1", {
      "package.json": JSON.stringify({ dependencies: { deep: "^3.0.0" } }),
    });
    const graph = await load("npm-v1.json");
    await addProjectManifests(graph, folder);
    assert.ok(requests(get(graph, "deep@3.0.0")).includes("direct . ^3.0.0"));
    assert.ok(
      !requests(get(graph, "deep@1.1.0")).some((item) =>
        item.startsWith("direct"),
      ),
    );
  });

  test("pnpm: ranges of the project's own packages come from their package.json", async () => {
    const folder = await project("pnpm", {
      "package.json": JSON.stringify({
        name: "shop",
        engines: { node: "^20" },
      }),
      "packages/ui/package.json": JSON.stringify({
        name: "ui",
        peerDependencies: { react: "18" },
      }),
    });
    const graph = await load("pnpm-v9.yaml");
    await addProjectManifests(graph, folder);
    assert.deepEqual(graph.workspaces, [
      { name: "shop", path: ".", peers: {}, nodeEngine: "^20" },
      {
        name: "ui",
        path: "packages/ui",
        peers: { react: "18" },
        nodeEngine: null,
      },
    ]);
  });
});
