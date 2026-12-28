import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import {
  type Analysis,
  accepts,
  analyze,
  type Blocker,
  resolveTarget,
} from "../src/analyze.ts";
import {
  addPackage,
  addRequest,
  type LockGraph,
  newGraph,
} from "../src/graph.ts";
import { parseLockfile } from "../src/lockfile.ts";
import { Registry } from "../src/registry.ts";
import {
  type FakePackage,
  FakeRegistry,
  type FakeRelease,
} from "./fake-registry.ts";

const react = (range: string, extra: FakeRelease = {}): FakeRelease => ({
  peerDependencies: { react: range },
  ...extra,
});

const packages: Record<string, FakePackage> = {
  react: {
    latest: "19.2.0",
    versions: {
      "17.0.2": {},
      "18.2.0": {},
      "18.3.1": {},
      "19.0.0-rc.1": {},
      "19.0.0": {},
      "19.1.0": {},
      "19.2.0": {},
      "19.3.0": {},
      "20.0.0-beta.1": {},
    },
  },
  node: {
    latest: "25.0.0-alpha.1",
    versions: {
      "20.0.0": {},
      "22.5.0": {},
      "24.0.0": {},
      "24.3.0": {},
      "25.0.0-alpha.1": {},
    },
  },
  widget: {
    latest: "3.0.0",
    versions: {
      "1.0.0": react("^18"),
      "1.1.0": react("^18 || ^19", { deprecated: "broken" }),
      "1.2.0": react("^18 || ^19"),
      "1.3.0-beta.1": react("^19"),
      "2.0.0": react("^18"),
      "3.0.0": react("^19"),
    },
  },
  stuck: {
    latest: "1.4.0",
    versions: { "1.0.0": react("^18"), "1.4.0": react("^18") },
  },
  soon: {
    latest: "1.0.0",
    versions: {
      "1.0.0": react("^18"),
      "2.0.0-beta.1": react("^19"),
      "2.0.0-beta.2": react("^19"),
    },
  },
  gone: {
    latest: "1.0.0",
    versions: {
      "1.0.0": react("^18"),
      "1.0.1": react("^19", { deprecated: "wrong build" }),
    },
  },
  dropped: {
    latest: "2.0.0",
    versions: { "1.0.0": react("^18"), "2.0.0": {} },
  },
  pinned: {
    latest: "2.0.0",
    versions: { "1.0.0": react("19.1.0"), "2.0.0": react("19.2.0") },
  },
  parent: {
    latest: "1.0.0",
    versions: { "1.0.0": { dependencies: { widget: "~1.0.0" } } },
  },
  relaxed: {
    latest: "1.0.0",
    versions: { "1.0.0": { dependencies: { widget: "^1.0.0" } } },
  },
  old: {
    latest: "2.0.0",
    versions: {
      "1.0.0": { engines: { node: "<=22" } },
      "2.0.0": { engines: { node: ">=22" } },
    },
  },
};

const fake = new FakeRegistry(19082, packages);
let cacheDir = "";
before(async () => {
  cacheDir = await mkdtemp(path.join(os.tmpdir(), "whatblocks-analyze-"));
  await fake.start();
});
after(async () => {
  await fake.stop();
  await rm(cacheDir, { recursive: true, force: true });
});
beforeEach(() => fake.reset());

const client = (): Registry =>
  new Registry({ url: fake.url, cacheDir, offline: false, retryDelayMs: 1 });

/** Installs packages as direct dependencies, with the ranges they declare in the fake registry. */
function graphOf(...specs: string[]): LockGraph {
  const graph = newGraph("npm");
  for (const spec of specs) {
    const [id = "", range = ""] = spec.split(" as ");
    const at = id.indexOf("@", 1);
    const name = id.slice(0, at);
    const version = id.slice(at + 1);
    const release = packages[name]?.versions[version];
    const engines = release?.engines as { node?: string } | undefined;
    const added = addPackage(graph, {
      name,
      version,
      peers: release?.peerDependencies ?? {},
      optionalPeers: new Set(),
      nodeEngine: engines?.node ?? null,
      source: { kind: "registry", host: null },
    });
    if (range) addRequest(added, name, { parent: ".", direct: true, range });
  }
  return graph;
}

async function check(
  graph: LockGraph,
  requested = "19",
  name = "react",
): Promise<Analysis> {
  const registry = client();
  return analyze(
    graph,
    await resolveTarget(name, requested, registry),
    registry,
  );
}

function only(analysis: Analysis): Blocker {
  assert.equal(analysis.blockers.length, 1);
  return analysis.blockers[0] as Blocker;
}

describe("target", () => {
  const cases: [string, string, string][] = [
    ["react", "19", "19.2.0"], // latest wins over the higher 19.3.0
    ["react", "18", "18.3.1"],
    ["react", "", "19.2.0"],
    ["react", "latest", "19.2.0"],
    ["react", ">=17 <19", "18.3.1"],
    ["react", "19.0.0-rc.1", "19.0.0-rc.1"],
    ["node", "24", "24.3.0"],
    ["node", "", "24.3.0"], // latest is a prerelease
    ["node", "22", "22.5.0"],
  ];
  for (const [name, requested, version] of cases) {
    test(`${name}@${requested} is ${version}`, async () => {
      assert.equal(
        (await resolveTarget(name, requested, client())).version,
        version,
      );
    });
  }

  test("problems are named", async () => {
    const registry = client();
    await assert.rejects(
      resolveTarget("react", "99", registry),
      /no published version .* 99/,
    );
    await assert.rejects(
      resolveTarget("react", "next", registry),
      /not a version, a range or a tag/,
    );
    await assert.rejects(
      resolveTarget("absent", "1", registry),
      /absent: not found/,
    );
  });
});

test("ranges are read the way npm reads them", () => {
  const cases: [string, string, boolean | undefined][] = [
    ["^18 || ^19", "19.2.0", true],
    ["^18.0.0||^19.0.0", "19.2.0", true],
    ["16 || 17 || 18", "19.2.0", false],
    [">=16.8", "19.2.0", true],
    ["*", "19.2.0", true],
    ["", "19.2.0", true],
    ["x", "19.2.0", true],
    ["0.14.x - 18.x", "18.3.1", true],
    ["0.14.x - 18.x", "19.0.0", false],
    ["^19.0.0", "19.0.0-rc.1", false],
    ["^19.0.0-rc.0", "19.0.0-rc.1", true],
    ["^19.0.0-rc.0", "19.1.0-rc.1", false],
    [">= 16.8.0 < 19", "19.0.0", false],
    ["~18.2", "18.3.1", false],
    ["^18.0.0-0 || ^19.0.0-0", "19.2.0", true],
    ["v19.2.0", "19.2.0", true],
    ["workspace:^", "19.2.0", undefined],
    ["next", "19.2.0", undefined],
  ];
  for (const [range, version, expected] of cases) {
    assert.equal(accepts(range, version), expected, `${range} with ${version}`);
  }
});

describe("fixes", () => {
  test("the lowest release skips deprecated and prerelease ones", async () => {
    const blocker = only(
      await check(graphOf("react@18.2.0", "widget@1.0.0 as ^1.0.0")),
    );
    assert.equal(blocker.status, "upgrade");
    assert.deepEqual(blocker.upgrade, {
      lowest: "1.2.0",
      highest: "3.0.0",
      range: "^18 || ^19",
      inRange: true,
    });
    assert.equal(blocker.alreadyBroken, false);
  });

  test("a release that satisfies the range today does not mean an older one is suggested", async () => {
    const blocker = only(await check(graphOf("widget@2.0.0 as ^2.0.0")));
    assert.equal(blocker.upgrade?.lowest, "3.0.0");
    assert.equal(blocker.upgrade?.inRange, false);
  });

  test("no compatible release", async () => {
    const blocker = only(await check(graphOf("stuck@1.0.0 as ^1.0.0")));
    assert.equal(blocker.status, "none");
    assert.equal(blocker.newest, "1.4.0");
    assert.equal(blocker.upgrade, null);
  });

  test("only a prerelease, or only a deprecated release, is named but is not a fix", async () => {
    const analysis = await check(
      graphOf("gone@1.0.0 as ^1.0.0", "soon@1.0.0 as ^1.0.0"),
    );
    const [gone, soon] = analysis.blockers;
    assert.deepEqual(
      [gone?.status, gone?.deprecated, gone?.prerelease],
      ["none", "1.0.1", null],
    );
    assert.deepEqual(
      [soon?.status, soon?.deprecated, soon?.prerelease],
      ["none", null, "2.0.0-beta.2"],
    );
  });

  test("a release that no longer declares the peer counts, and says so", async () => {
    const blocker = only(await check(graphOf("dropped@1.0.0 as ^1.0.0")));
    assert.equal(blocker.upgrade?.lowest, "2.0.0");
    assert.equal(blocker.upgrade?.range, null);
  });

  test("a pin on another version of the requested major is pointed out", async () => {
    const blocker = only(await check(graphOf("pinned@1.0.0 as ^1.0.0")));
    assert.equal(blocker.acceptedTarget, "19.1.0");
  });

  test("a package missing from the registry still blocks, without a verdict on releases", async () => {
    const graph = graphOf("react@18.2.0");
    const added = addPackage(graph, {
      name: "private-kit",
      version: "1.0.0",
      peers: { react: "^18" },
      optionalPeers: new Set(["react"]),
      nodeEngine: null,
      source: { kind: "registry", host: null },
    });
    addRequest(added, added.name, {
      parent: ".",
      direct: true,
      range: "^1.0.0",
    });
    const blocker = only(await check(graph));
    assert.equal(blocker.status, "unchecked");
    assert.equal(blocker.reason, "not found in the registry");
    assert.equal(blocker.optional, true);
  });
});

describe("how a blocker got in", () => {
  const nested = (parent: string): LockGraph => {
    const graph = graphOf(
      "react@18.2.0",
      "widget@1.0.0",
      `${parent}@1.0.0 as ^1.0.0`,
    );
    const widget = graph.packages.get("widget@1.0.0");
    assert.ok(widget);
    // As in a pnpm lockfile: the range the parent wrote is not recorded.
    addRequest(widget, "widget", {
      parent: `${parent}@1.0.0`,
      direct: false,
      range: null,
    });
    return graph;
  };

  test("a parent that pins the blocker is found through its manifest", async () => {
    const blocker = only(await check(nested("parent")));
    assert.equal(blocker.direct, false);
    assert.deepEqual(blocker.via, ["parent"]);
    assert.equal(blocker.upgrade?.inRange, false);
    assert.ok(fake.paths.includes("/parent/1.0.0"));
  });

  test("a parent whose range admits the fix only needs a lockfile refresh", async () => {
    assert.equal(only(await check(nested("relaxed"))).upgrade?.inRange, true);
  });

  test("a blocker that every upgraded parent drops is marked", async () => {
    const graph = graphOf(
      "react@18.2.0",
      "stuck@1.0.0",
      "dropped@1.0.0 as ^1.0.0",
    );
    const stuck = graph.packages.get("stuck@1.0.0");
    assert.ok(stuck);
    addRequest(stuck, "stuck", {
      parent: "dropped@1.0.0",
      direct: false,
      range: "^1.0.0",
    });
    const find = async (): Promise<Blocker | undefined> =>
      (await check(graph)).blockers.find((item) => item.name === "stuck");
    assert.deepEqual((await find())?.droppedBy, ["dropped@2.0.0"]);
    // A second parent without an upgrade keeps it installed.
    addRequest(stuck, "stuck", {
      parent: "react@18.2.0",
      direct: false,
      range: "^1.0.0",
    });
    assert.deepEqual((await find())?.droppedBy, []);
  });

  test("cycles between packages end", async () => {
    const graph = nested("relaxed");
    const relaxed = graph.packages.get("relaxed@1.0.0");
    assert.ok(relaxed);
    addRequest(relaxed, "relaxed", {
      parent: "widget@1.0.0",
      direct: false,
      range: "*",
    });
    assert.deepEqual(only(await check(graph)).via, ["relaxed"]);
  });
});

describe("what is counted", () => {
  test("accepting packages, existing conflicts and unreadable ranges", async () => {
    const graph = graphOf(
      "react@17.0.2",
      "widget@1.2.0",
      "stuck@1.0.0 as ^1.0.0",
    );
    addPackage(graph, {
      name: "odd",
      version: "1.0.0",
      peers: { react: "workspace:^" },
      optionalPeers: new Set(),
      nodeEngine: null,
      source: { kind: "registry", host: null },
    });
    const analysis = await check(graph);
    assert.deepEqual([analysis.declaring, analysis.accepting], [3, 1]);
    assert.equal(only(analysis).alreadyBroken, true);
    assert.deepEqual(analysis.unchecked, [
      {
        name: "odd",
        version: "1.0.0",
        reason: 'cannot read its range "workspace:^"',
      },
    ]);
  });

  test("node engines", async () => {
    const analysis = await check(
      graphOf("old@1.0.0 as ^1.0.0", "widget@1.0.0"),
      "24",
      "node",
    );
    const blocker = only(analysis);
    assert.equal(analysis.declaring, 1);
    assert.equal(blocker.range, "<=22");
    assert.equal(blocker.upgrade?.lowest, "2.0.0");
    assert.equal(blocker.alreadyBroken, false);
  });

  test("the project's own packages are listed apart", async () => {
    const text = await readFile(
      new URL("fixtures/npm-v3.json", import.meta.url),
      "utf8",
    );
    const analysis = await check(parseLockfile(text));
    assert.deepEqual(analysis.workspace, [
      { name: "@shop/ui", path: "packages/ui", range: "^18" },
    ]);
    assert.deepEqual(
      analysis.blockers.map((item) => `${item.name}@${item.version}`),
      ["widget@1.0.0"],
    );
  });
});

describe("aliases", () => {
  const lock = (packages: object): LockGraph =>
    parseLockfile(JSON.stringify({ lockfileVersion: 3, packages }));

  test("another package under the target's name is reported as that package", async () => {
    const analysis = await check(
      lock({
        "": { dependencies: { react: "npm:other-react@^18.0.0" } },
        "node_modules/react": { name: "other-react", version: "18.5.0" },
        "node_modules/widget": {
          version: "1.0.0",
          peerDependencies: { react: "^17" },
        },
      }),
    );
    assert.deepEqual(analysis.installed, []);
    assert.deepEqual(analysis.aliased, [
      { name: "other-react", version: "18.5.0" },
    ]);
    assert.equal(only(analysis).alreadyBroken, true);
  });

  test("the target under another name counts as installed", async () => {
    const analysis = await check(
      lock({
        "": { dependencies: { "react-17": "npm:react@^17.0.0" } },
        "node_modules/react-17": { name: "react", version: "17.0.2" },
      }),
    );
    assert.deepEqual(analysis.installed, ["17.0.2"]);
    assert.deepEqual(analysis.aliased, []);
  });

  test("a blocker is named after its package, with the alias beside it", async () => {
    const blocker = only(
      await check(
        lock({
          "": { dependencies: { gadget: "npm:widget@^1.0.0" } },
          "node_modules/gadget": {
            name: "widget",
            version: "1.0.0",
            peerDependencies: { react: "^18" },
          },
        }),
      ),
    );
    assert.deepEqual(
      [blocker.name, blocker.aliases, blocker.upgrade?.lowest],
      ["widget", ["gadget"], "1.2.0"],
    );
  });
});

describe("packages from elsewhere", () => {
  test("yarn 1 peers come from the registry, but not for packages of another host", async () => {
    const text = await readFile(
      new URL("fixtures/yarn-v1.lock", import.meta.url),
      "utf8",
    );
    const analysis = await check(parseLockfile(text));
    assert.ok(fake.paths.includes("/widget/1.0.0"));
    assert.ok(
      !fake.paths.some(
        (item) => item.startsWith("/deep") || item.startsWith("/tool"),
      ),
    );
    assert.deepEqual(
      analysis.unchecked.map((item) => `${item.name}: ${item.reason}`),
      [
        "@scope/kit: not found in the registry",
        "any-widget: not found in the registry",
        "deep: resolved from another registry (npm.example.test)",
        "old-widget: not found in the registry",
        "tool: not from a registry (git+ssh://github.com/example/tool.git)",
      ],
    );
    assert.equal(only(analysis).name, "widget");
  });
});
