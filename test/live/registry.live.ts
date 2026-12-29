// Queries the public npm registry. Run with "npm run test:live"; it is not part of "npm test".
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import semver from "semver";
import { analyze, resolveTarget } from "../../src/analyze.ts";
import { parseLockfile } from "../../src/lockfile.ts";
import { Registry } from "../../src/registry.ts";

let cacheDir = "";
let registry: Registry;
before(async () => {
  cacheDir = await mkdtemp(path.join(os.tmpdir(), "whatblocks-live-"));
  registry = new Registry({
    url: "https://registry.npmjs.org",
    cacheDir,
    offline: false,
  });
});
after(() => rm(cacheDir, { recursive: true, force: true }));

// Releases cannot be changed after publication, so these versions stay true.
test("the sample project's blockers and their lowest compatible releases", async () => {
  const file = new URL(
    "../../examples/shop/package-lock.json",
    import.meta.url,
  );
  const graph = parseLockfile(await readFile(file, "utf8"));
  const target = await resolveTarget("react", "19.0.0", registry);
  const { blockers, unchecked } = await analyze(graph, target, registry);
  assert.deepEqual(unchecked, []);
  const lowest = Object.fromEntries(
    blockers.map((item) => [item.name, item.upgrade?.lowest]),
  );
  assert.equal(lowest["react-dom"], "19.0.0");
  assert.equal(lowest["react-hook-form"], "7.52.0");
  assert.equal(lowest["react-redux"], "9.2.0");
  assert.equal(lowest["react-select"], "5.9.0");
  assert.ok("react-beautiful-dnd" in lowest);
});

test("the node package lists real Node.js versions", async () => {
  const target = await resolveTarget("node", "24", registry);
  assert.equal(semver.major(target.version), 24);
});

test("manifests of exact versions, scoped and not", async () => {
  const dom = await registry.manifest("react-dom", "18.2.0");
  assert.ok(dom.ok);
  assert.deepEqual(dom.value.peers, { react: "^18.2.0" });
  const kit = await registry.manifest("@testing-library/react", "14.0.0");
  assert.ok(kit.ok);
  assert.equal(kit.value.peers.react, "^18.0.0");
  const absent = await registry.manifest("react", "0.0.0-does-not-exist");
  assert.deepEqual(absent, { ok: false, reason: "not found in the registry" });
});
