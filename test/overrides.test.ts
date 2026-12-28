import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Analysis, analyze, resolveTarget } from "../src/analyze.ts";
import { newGraph } from "../src/graph.ts";
import {
  addProjectManifests,
  findLockfile,
  parseLockfile,
} from "../src/lockfile.ts";
import { pnpmRules, readOverrides } from "../src/overrides.ts";
import { Registry } from "../src/registry.ts";
import { type FakePackage, FakeRegistry } from "./fake-registry.ts";

const FIXTURES = fileURLToPath(new URL("fixtures/overrides/", import.meta.url));

/** Every package has a 1.0.0 with this React range, and a 2.0.0 that accepts 19. */
const widget = (react: string): FakePackage => ({
  latest: "2.0.0",
  versions: {
    "1.0.0": { peerDependencies: { react } },
    "2.0.0": { peerDependencies: { react: "^19" } },
  },
});
const plugin = (version: string, eslint: string): FakePackage => ({
  latest: version,
  versions: { [version]: { peerDependencies: { eslint } } },
});

const fake = new FakeRegistry(19083, {
  react: { latest: "19.2.0", versions: { "18.2.0": {}, "19.2.0": {} } },
  node: { latest: "24.3.0", versions: { "24.3.0": {} } },
  eslint: { latest: "10.1.0", versions: { "9.0.0": {}, "10.1.0": {} } },
  "eslint-plugin-import": plugin("2.32.0", "^8 || ^9"),
  "eslint-plugin-jsx-a11y": plugin("6.10.2", "^8 || ^9"),
  "eslint-plugin-react": plugin("7.37.5", "^8 || ^9.7"),
  "eslint-plugin-other": plugin("1.0.0", "^9"),
  wide: widget("^18 || ^19"),
  held: widget("^17"),
  ...Object.fromEntries(
    [
      "below",
      "follows",
      "kit",
      "loose",
      "pinned",
      "scoped",
      "shared",
      "versioned",
      "workspace-file",
    ].map((name) => [name, widget("^18")]),
  ),
});

let cacheDir = "";
before(async () => {
  cacheDir = await mkdtemp(path.join(os.tmpdir(), "whatblocks-overrides-"));
  await fake.start();
});
after(async () => {
  await fake.stop();
  await rm(cacheDir, { recursive: true, force: true });
});

async function check(folder: string, name = "react"): Promise<Analysis> {
  const root = path.join(FIXTURES, folder);
  const graph = parseLockfile(await readFile(await findLockfile(root), "utf8"));
  await addProjectManifests(graph, root);
  const registry = new Registry({
    url: fake.url,
    cacheDir,
    offline: false,
    retryDelayMs: 1,
  });
  return analyze(
    graph,
    await resolveTarget(name, name === "react" ? "19" : "10", registry),
    registry,
  );
}

const names = (list: { name: string }[]): string[] =>
  list.map(({ name }) => name);

test("Gutenberg: plugins with an overridden eslint peer are no blockers", async () => {
  const analysis = await check("gutenberg", "eslint");
  assert.deepEqual(analysis.overridden, [
    {
      name: "eslint-plugin-import",
      version: "2.32.0",
      range: "^8 || ^9",
      optional: false,
      override: { entry: "eslint-plugin-import > eslint", value: "^10.0.0" },
    },
    {
      name: "eslint-plugin-jsx-a11y",
      version: "6.10.2",
      range: "^8 || ^9",
      optional: false,
      override: { entry: "eslint-plugin-jsx-a11y > eslint", value: "^10.0.0" },
    },
    {
      name: "eslint-plugin-react",
      version: "7.37.5",
      range: "^8 || ^9.7",
      optional: false,
      override: { entry: "eslint-plugin-react > eslint", value: "^10.0.0" },
    },
  ]);
  assert.deepEqual(names(analysis.blockers), ["eslint-plugin-other"]);
  assert.equal(analysis.blockers[0]?.alreadyBroken, true);
});

describe("npm overrides", () => {
  test("cover the package, what only it brings in, and a repeated range", async () => {
    const analysis = await check("npm");
    assert.deepEqual(
      analysis.overridden.map(({ name, override }) => [
        name,
        override.entry,
        override.value,
      ]),
      [
        ["below", "kit > react", "^19.0.0"],
        ["follows", "follows@^1 > react", "$react"],
        ["kit", "kit > react", "^19.0.0"],
        ["pinned", "kit > react", "^19.0.0"],
      ],
    );
  });

  test("leave other versions, other ranges and shared copies blocked", async () => {
    const { blockers } = await check("npm");
    assert.deepEqual(names(blockers).sort(), [
      "held",
      "loose",
      "shared",
      "versioned",
    ]);
  });

  test("an override that rejects the target is named, and settles today's conflict", async () => {
    const { blockers } = await check("npm");
    const held = blockers.find(({ name }) => name === "held");
    assert.deepEqual(held?.override, {
      entry: "held > react",
      value: "^18.2.0",
    });
    assert.equal(held?.alreadyBroken, false);
  });
});

describe("pnpm overrides", () => {
  test("the package's own range is shown, not the replaced one in the lockfile", async () => {
    const analysis = await check("pnpm");
    assert.deepEqual(
      analysis.overridden.map(({ name, range, override }) => [
        name,
        range,
        override.value,
      ]),
      [
        ["follows", "^18", "$react"],
        ["kit", "^18", ">=18"],
        ["workspace-file", "^18", "^19.0.0"],
      ],
    );
  });

  test("a replaced range that rejects the target does not make a blocker", async () => {
    const analysis = await check("pnpm");
    assert.deepEqual(names(analysis.blockers), ["held"]);
    assert.equal(analysis.blockers[0]?.range, "^17");
    // "wide" accepts 19 by itself.
    assert.equal(analysis.accepting, 1);
  });

  test("keys with a parent, versions and comparison signs", () => {
    const labels = pnpmRules({
      react: "19",
      "react@>=17 <18": "19",
      "kit>react": "19",
      "@a/b@1>@c/d@>=2": "-",
    }).map(({ label, range }) => [label, range]);
    assert.deepEqual(labels, [
      ["react", "19"],
      ["react@>=17 <18", "19"],
      ["kit > react", "19"],
      ["@a/b@1 > @c/d@>=2", null],
    ]);
  });
});

describe("yarn resolutions", () => {
  for (const folder of ["yarn-classic", "yarn-berry"]) {
    test(`${folder}: a resolution of the target settles every peer`, async () => {
      const analysis = await check(folder);
      assert.deepEqual(names(analysis.overridden), ["kit", "pinned", "scoped"]);
      assert.deepEqual(analysis.blockers, []);
      assert.equal(analysis.heldBackBy, null);
    });

    test(`${folder}: one below a single package does not change its peers`, async () => {
      const { blockers, overridden } = await check(`${folder}-scoped`);
      assert.deepEqual(overridden, []);
      assert.deepEqual(names(blockers), ["kit", "scoped", "pinned"]);
    });

    test(`${folder}: a blocker held by a resolution names it`, async () => {
      const { blockers } = await check(`${folder}-scoped`);
      const pinned = blockers.find(({ name }) => name === "pinned");
      assert.deepEqual(pinned?.pinnedBy, {
        entry: "kit > pinned",
        value: "1.0.0",
      });
      assert.equal(pinned?.upgrade?.inRange, false);
    });
  }

  test("keys with scopes, any depth, ranges and patches", () => {
    const rules = readOverrides("yarn-berry", {
      resolutions: {
        "**/react": "19.0.0",
        "@a/b/**/@c/d": "1.0.0",
        "axios@npm:^1.6.1": "1.20.0",
        "css-loader@npm:6.11.0/postcss": "8.5.26",
        react: "patch:react@npm%3A19.2.0#~/.yarn/patches/react.patch",
        yjs: "npm:@y/y@^14.0.0",
      },
    });
    assert.deepEqual(
      rules.map(({ label, deep, range }) => [label, deep, range]),
      [
        ["react", false, "19.0.0"],
        ["@a/b > @c/d", true, "1.0.0"],
        ["axios@^1.6.1", false, "1.20.0"],
        ["css-loader@6.11.0 > postcss", false, "8.5.26"],
        ["react", false, "19.2.0"],
        ["yjs", false, null],
      ],
    );
  });
});

test("an override of the target itself holds the project back", async () => {
  const graph = newGraph("npm");
  graph.overrides = readOverrides("npm", { overrides: { react: "18.2.0" } });
  const registry = new Registry({ url: fake.url, cacheDir, offline: false });
  const at = async (version: string): Promise<Analysis> =>
    analyze(graph, await resolveTarget("react", version, registry), registry);
  assert.deepEqual((await at("19")).heldBackBy, {
    entry: "react",
    value: "18.2.0",
  });
  assert.equal((await at("18")).heldBackBy, null);

  // node@24 is about engines, not about the npm package of that name.
  graph.overrides = readOverrides("npm", { overrides: { node: "20.0.0" } });
  const node = await resolveTarget("node", "24", registry);
  assert.equal((await analyze(graph, node, registry)).heldBackBy, null);
});
