import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { FakeRegistry } from "./fake-registry.ts";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const FIXTURES = fileURLToPath(new URL("fixtures/", import.meta.url));

const fake = new FakeRegistry(19081, {
  react: {
    latest: "19.2.0",
    versions: { "17.0.2": {}, "18.2.0": {}, "19.2.0": {} },
  },
  widget: {
    latest: "2.0.0",
    versions: {
      "1.0.0": { peerDependencies: { react: "^18" } },
      "1.5.0": { peerDependencies: { react: "^18 || ^19" } },
      "2.0.0": { peerDependencies: { react: ">=17" } },
    },
  },
  "@scope/kit": {
    latest: "3.1.0",
    versions: {
      "3.1.0": {
        peerDependencies: { react: "^18.0.0" },
        dependencies: { widget: "1.0.0" },
      },
    },
  },
  "old-widget": { latest: "2.1.0", versions: { "2.1.0": {} } },
});

let root = "";
before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "whatblocks-cli-"));
  await fake.start();
});
after(async () => {
  await fake.stop();
  await rm(root, { recursive: true, force: true });
});
beforeEach(() => fake.reset());

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(
  args: string[],
  options: { cwd?: string; input?: string; env?: object } = {},
) {
  return new Promise<Result>((resolve, reject) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      XDG_CACHE_HOME: path.join(root, "cache"),
    };
    for (const name of ["NO_COLOR", "FORCE_COLOR", "npm_config_registry"])
      delete env[name];
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: options.cwd ?? root,
      env: { ...env, npm_config_registry: fake.url, ...options.env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(options.input ?? "");
  });
}

async function project(
  name: string,
  fixture: string,
  lockfile: string,
): Promise<string> {
  const folder = path.join(root, name);
  await mkdir(folder, { recursive: true });
  await copyFile(path.join(FIXTURES, fixture), path.join(folder, lockfile));
  return folder;
}

describe("reports", () => {
  test("pnpm project, text", async () => {
    const cwd = await project("pnpm", "pnpm-v9.yaml", "pnpm-lock.yaml");
    const result = await run(["react@19"], { cwd });
    assert.equal(result.stderr, "");
    assert.equal(
      result.stdout,
      `react 19.2.0 (installed: 18.2.0)
pnpm-lock.yaml: 5 packages

Blocked, a newer release accepts it (1)
  PACKAGE  INSTALLED  ACCEPTS  UPGRADE TO  HOW
  widget   1.0.0      ^18      1.5.0       edit package.json, also via @scope/kit

Blocked, no release accepts it (1)
  PACKAGE     INSTALLED  ACCEPTS  NEWEST  PULLED IN BY
  @scope/kit  3.1.0      ^18.0.0  3.1.0   package.json

Blocked, releases could not be checked (1)
  PACKAGE  INSTALLED  ACCEPTS  REASON
  patched  0.4.0      ^18      not from a registry (https://codeload.github.com/example/patched/tar.gz/0123456)

3 blockers, 0 of 3 packages that declare a peer range accept it
`,
    );
    assert.equal(result.code, 1);
  });

  test("npm project, JSON on stdout only", async () => {
    const cwd = await project("npm", "npm-v3.json", "package-lock.json");
    const result = await run(["react@19", "--json"], { cwd });
    assert.equal(result.code, 1);
    assert.equal(result.stderr, "");
    const report = JSON.parse(result.stdout);
    assert.equal(report.version, 1);
    assert.deepEqual(report.target, {
      name: "react",
      requested: "19",
      version: "19.2.0",
      kind: "peer",
      installed: ["18.2.0"],
      aliased: [],
    });
    assert.deepEqual(report.lockfile, {
      kind: "npm",
      path: "package-lock.json",
      packages: 7,
    });
    assert.deepEqual(report.summary, {
      declaring: 2,
      accepting: 1,
      blocking: 1,
      overridden: 0,
      upgrade: 1,
      none: 0,
      uncheckedUpgrade: 0,
      workspace: 1,
      unchecked: 0,
    });
    assert.deepEqual(report.blockers, [
      {
        name: "widget",
        version: "1.0.0",
        aliases: [],
        override: null,
        pinnedBy: null,
        range: "^18",
        optional: true,
        alreadyBroken: false,
        acceptedTarget: null,
        direct: true,
        via: [],
        droppedBy: [],
        status: "upgrade",
        upgrade: {
          lowest: "1.5.0",
          highest: "2.0.0",
          range: "^18 || ^19",
          inRange: true,
        },
        newest: "2.0.0",
        prerelease: null,
        deprecated: null,
        reason: null,
      },
    ]);
  });

  test("npm project, own packages in the text report", async () => {
    const cwd = await project("npm", "npm-v3.json", "package-lock.json");
    const { stdout } = await run(["react@19"], { cwd });
    assert.match(stdout, /refresh the lockfile\n {4}optional peer\n/);
    assert.match(
      stdout,
      /Your own packages[^\n]*\n {2}@shop\/ui {2}\^18 {2}\(packages\/ui\)/,
    );
  });

  test("conflicts that exist today are said once when they are all of that kind", async () => {
    const entry = (react: string) => ({
      version: "1.0.0",
      peerDependencies: { react },
    });
    const input = (third: string): string =>
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          "node_modules/react": { version: "18.2.0" },
          "node_modules/widget": entry("^17"),
          "node_modules/old-widget": entry(third),
        },
      });
    const args = ["react@19", "--lockfile", "-"];
    const all = await run(args, { input: input("^16") });
    assert.match(
      all.stdout,
      /All of them already reject the installed version/,
    );
    assert.equal(all.stdout.match(/already/g)?.length, 1);
    const some = await run(args, { input: input("^18") });
    assert.doesNotMatch(some.stdout, /All of them/);
    assert.match(
      some.stdout,
      /widget .*\n {4}already rejects the installed version/,
    );
  });

  test("a package installed under the target's name is shown as itself", async () => {
    const lock = {
      lockfileVersion: 3,
      packages: {
        "node_modules/react": { name: "old-widget", version: "2.1.0" },
        "node_modules/gadget": {
          name: "widget",
          version: "1.0.0",
          peerDependencies: { react: "^18" },
        },
      },
    };
    const result = await run(["react@19", "--lockfile", "-"], {
      input: JSON.stringify(lock),
    });
    assert.match(
      result.stdout,
      /^react 19\.2\.0 \(installed: old-widget@2\.1\.0 as react\)\n/,
    );
    assert.match(result.stdout, /\n {2}widget .*\n {4}.*installed as gadget/);
  });

  test("overrides: what they settle, what they hold back, and exit codes", async () => {
    const lock = {
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { widget: "^1.0.0" } },
        "node_modules/react": { version: "18.2.0" },
        "node_modules/widget": {
          version: "1.0.0",
          peerDependencies: { react: "^18" },
        },
      },
    };
    const cwd = path.join(root, "overrides");
    await mkdir(cwd);
    await writeFile(path.join(cwd, "package-lock.json"), JSON.stringify(lock));
    const withOverrides = async (overrides: object): Promise<Result> => {
      await writeFile(
        path.join(cwd, "package.json"),
        JSON.stringify({ dependencies: { widget: "^1.0.0" }, overrides }),
      );
      return run(["react@19"], { cwd });
    };

    const settled = await withOverrides({ widget: { react: "^19" } });
    assert.equal(settled.code, 0);
    assert.equal(
      settled.stdout,
      `react 19.2.0 (installed: 18.2.0)
package-lock.json: 2 packages

Rejects it, but overridden by your project (1)
  PACKAGE  INSTALLED  ACCEPTS  OVERRIDE
  widget   1.0.0      ^18      "widget > react": "^19"

Nothing blocks it: 0 of 1 packages that declare a peer range accept it, 1 overridden
`,
    );

    const scoped = await withOverrides({ widget: { react: "18" } });
    assert.equal(scoped.code, 1);
    assert.match(
      scoped.stdout,
      /\n {4}the override "widget > react": "18" rejects it too\n/,
    );

    const held = await withOverrides({ react: "18" });
    assert.equal(held.code, 1);
    assert.match(
      held.stdout,
      /Your own override keeps it at another version\n {2}"react": "18"\n/,
    );
    assert.doesNotMatch(held.stdout, /rejects it too/);

    const pinned = await withOverrides({ widget: "1.0.0" });
    assert.match(
      pinned.stdout,
      /1\.5\.0 +change the override "widget": "1\.0\.0"\n/,
    );
  });

  test("nothing blocks: exit 0", async () => {
    const cwd = await project("npm", "npm-v3.json", "package-lock.json");
    const result = await run(["react@18"], { cwd });
    assert.equal(result.code, 0);
    assert.match(result.stdout, /Nothing blocks it: 2 of 2 packages/);
    const none = await run(["old-widget"], { cwd });
    assert.equal(none.code, 0);
    assert.match(
      none.stdout,
      /No installed package declares a peer range for old-widget/,
    );
  });

  test("no blocker but something unchecked: exit 3", async () => {
    const lock = {
      lockfileVersion: 1,
      dependencies: {
        hidden: {
          version: "1.0.0",
          resolved: "https://x.example.test/hidden/-/hidden-1.0.0.tgz",
        },
      },
    };
    const cwd = path.join(root, "unchecked");
    await mkdir(cwd);
    await writeFile(path.join(cwd, "package-lock.json"), JSON.stringify(lock));
    const result = await run(["react@19"], { cwd });
    assert.equal(result.code, 3);
    assert.match(result.stdout, /No blocker found, but 1 not checked/);
    assert.match(
      result.stdout,
      /another registry \(x.example.test\): hidden@1.0.0/,
    );
  });

  test("lockfile from stdin", async () => {
    const input = await readFile(path.join(FIXTURES, "yarn-v8.lock"), "utf8");
    const result = await run(["react@19", "--lockfile", "-", "--json"], {
      input,
    });
    assert.equal(result.code, 1);
    const report = JSON.parse(result.stdout);
    assert.equal(report.lockfile.path, "stdin");
    assert.deepEqual(
      report.blockers.map((item: { name: string }) => item.name),
      ["widget", "@scope/kit"],
    );
    assert.deepEqual(report.workspace, [
      { name: "shop-ui", path: "packages/ui", range: "^18" },
    ]);
  });

  test("offline repeats a cached run without a request", async () => {
    const cwd = await project("npm", "npm-v3.json", "package-lock.json");
    const cache = ["--cache-dir", path.join(root, "offline")];
    const online = await run(["react@19", ...cache], { cwd });
    fake.reset();
    const offline = await run(["react@19", "--offline", ...cache], { cwd });
    assert.deepEqual(offline, online);
    assert.equal(fake.requests.length, 0);
  });

  test("control characters from the lockfile do not reach the terminal", async () => {
    const lock = {
      lockfileVersion: 3,
      packages: {
        "": {},
        "node_modules/evil": {
          version: "1.0.0",
          peerDependencies: { react: "^1\u001b[2J\u009b2J" },
        },
        "node_modules/widget": {
          version: "1.0.0",
          peerDependencies: { react: "^18" },
        },
      },
    };
    const input = JSON.stringify(lock);
    const result = await run(["react@19", "--lockfile", "-"], { input });
    assert.doesNotMatch(result.stdout, /[^\P{Cc}\n]/u);
  });

  test("colour only when asked for without a terminal", async () => {
    const cwd = await project("npm", "npm-v3.json", "package-lock.json");
    const forced = await run(["react@19"], { cwd, env: { FORCE_COLOR: "1" } });
    assert.ok(forced.stdout.includes("\u001b[1m"));
    const refused = await run(["react@19"], {
      cwd,
      env: { FORCE_COLOR: "1", NO_COLOR: "1" },
    });
    assert.ok(!refused.stdout.includes("\u001b["));
  });
});

describe("usage", () => {
  test("help and version", async () => {
    const help = await run(["--help"]);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /^Usage: whatblocks/);
    const version = await run(["-v"]);
    const manifest = await readFile(
      new URL("../package.json", import.meta.url),
      "utf8",
    );
    assert.equal(version.stdout.trim(), JSON.parse(manifest).version);
  });

  const mistakes: [string, string[], RegExp][] = [
    ["no package", [], /name the package/],
    ["two packages", ["react@19", "vue@3"], /one package at a time/],
    ["bad name", ["re act@19"], /not a package name/],
    ["empty version", ["react@"], /no version after/],
    ["unknown flag", ["react@19", "--nope"], /--nope/],
    ["no lockfile", ["react@19"], /no package-lock.json/],
    [
      "missing lockfile",
      ["react@19", "--lockfile", "absent.lock"],
      /cannot read .*absent.lock: ENOENT/,
    ],
    [
      "bad registry",
      ["react@19", "--registry", "ftp://x"],
      /must start with https/,
    ],
  ];
  for (const [name, args, message] of mistakes) {
    test(`${name}: exit 2`, async () => {
      const result = await run(args);
      assert.equal(result.code, 2);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, message);
      assert.doesNotMatch(result.stderr, /\n\s+at /);
    });
  }

  test("an unknown target or an unreachable registry: exit 2", async () => {
    const cwd = await project("npm", "npm-v3.json", "package-lock.json");
    const unknown = await run(["absent@1"], { cwd });
    assert.equal(unknown.code, 2);
    assert.match(
      unknown.stderr,
      /cannot look up absent: not found in the registry/,
    );
    const down = await run(
      ["react@19", "--registry", "http://127.0.0.1:19098"],
      { cwd },
    );
    assert.equal(down.code, 2);
    assert.match(down.stderr, /cannot reach the registry \(ECONNREFUSED\)/);
  });
});
