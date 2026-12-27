import assert from "node:assert/strict";
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import {
  isPackageName,
  normalizeRegistryUrl,
  Registry,
} from "../src/registry.ts";
import { FakeRegistry } from "./fake-registry.ts";

const fake = new FakeRegistry(19080, {
  widget: {
    latest: "2.0.0",
    versions: {
      "1.0.0": { peerDependencies: { react: "^18" }, deprecated: "old" },
      "2.0.0": {
        peerDependencies: { react: "^19" },
        peerDependenciesMeta: { react: { optional: true } },
        engines: { node: ">=20" },
      },
    },
  },
  "@scope/kit": {
    latest: "1.0.0",
    versions: { "1.0.0": { dependencies: { widget: "^1.0.0" } } },
  },
  "@scope/widget": { latest: "1.0.0", versions: { "1.0.0": {} } },
});

let cacheDir = "";
before(() => fake.start());
after(async () => {
  await fake.stop();
  await rm(cacheDir, { recursive: true, force: true });
});
beforeEach(async () => {
  fake.reset();
  if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
  cacheDir = await mkdtemp(path.join(os.tmpdir(), "whatblocks-cache-"));
});

const client = (options = {}): Registry =>
  new Registry({
    url: fake.url,
    cacheDir,
    offline: false,
    retryDelayMs: 1,
    ...options,
  });

async function cacheFiles(): Promise<string[]> {
  const entries = await readdir(cacheDir, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/** Rewrites the age of the only cache entry. */
async function age(ms: number): Promise<void> {
  const [file = ""] = await cacheFiles();
  const entry = JSON.parse(await readFile(file, "utf8"));
  entry.fetchedAt -= ms;
  await writeFile(file, JSON.stringify(entry));
}

describe("requests", () => {
  test("reads what each release declares", async () => {
    const found = await client().packument("widget");
    assert.ok(found.ok);
    assert.deepEqual(found.value.tags, { latest: "2.0.0" });
    assert.deepEqual(found.value.versions["1.0.0"], {
      peers: { react: "^18" },
      optionalPeers: [],
      nodeEngine: null,
      deprecated: true,
      dependencies: {},
    });
    assert.deepEqual(found.value.versions["2.0.0"]?.optionalPeers, ["react"]);
    assert.equal(found.value.versions["2.0.0"]?.nodeEngine, ">=20");
  });

  test("escapes the slash of a scoped name and nothing else", async () => {
    const registry = client();
    assert.ok((await registry.packument("@scope/kit")).ok);
    const release = await registry.manifest("@scope/kit", "1.0.0");
    assert.ok(release.ok);
    assert.deepEqual(release.value.dependencies, { widget: "^1.0.0" });
    assert.deepEqual(fake.paths, ["/@scope%2fkit", "/@scope%2fkit/1.0.0"]);
  });

  test("sends a generic user agent and no cookies or credentials", async () => {
    await client().packument("widget");
    const headers = fake.requests[0]?.headers ?? {};
    assert.equal(headers["user-agent"], "whatblocks");
    assert.equal(headers.authorization, undefined);
    assert.equal(headers.cookie, undefined);
  });

  test("asks once for the same package", async () => {
    const registry = client();
    await Promise.all([
      registry.packument("widget"),
      registry.packument("widget"),
    ]);
    assert.equal(fake.requests.length, 1);
  });

  test("never has more than 16 requests open", async () => {
    let open = 0;
    let most = 0;
    fake.intercept = (_request, response) => {
      open++;
      most = Math.max(most, open);
      setTimeout(() => {
        open--;
        response.writeHead(404).end();
      }, 5);
      return true;
    };
    const registry = client();
    const names = Array.from({ length: 100 }, (_, index) => `p${index}`);
    await Promise.all(names.map((name) => registry.packument(name)));
    assert.equal(fake.requests.length, 100);
    assert.equal(most, 16);
  });

  test("does not send a name that is not a package name", async () => {
    const found = await client().packument("../../secret");
    assert.deepEqual(found, {
      ok: false,
      reason: "not a registry package name",
    });
    assert.equal(fake.requests.length, 0);
  });
});

describe("failures", () => {
  test("404 is reported without a retry", async () => {
    const found = await client().packument("absent");
    assert.deepEqual(found, { ok: false, reason: "not found in the registry" });
    assert.equal(fake.requests.length, 1);
  });

  test("a server error is retried", async () => {
    let failures = 2;
    fake.intercept = (_request, response) => {
      if (failures-- <= 0) return false;
      response.writeHead(503).end();
      return true;
    };
    assert.ok((await client().packument("widget")).ok);
    assert.equal(fake.requests.length, 3);
  });

  test("a lasting server error is reported after three attempts", async () => {
    fake.intercept = (_request, response) => {
      response.writeHead(500).end();
      return true;
    };
    const found = await client().packument("widget");
    assert.deepEqual(found, { ok: false, reason: "the registry answered 500" });
    assert.equal(fake.requests.length, 3);
  });

  test("429 waits as long as Retry-After says", async () => {
    let first = true;
    fake.intercept = (_request, response) => {
      if (!first) return false;
      first = false;
      response.writeHead(429, { "retry-after": "1" }).end();
      return true;
    };
    const start = Date.now();
    assert.ok((await client().packument("widget")).ok);
    assert.ok(Date.now() - start >= 950);
  });

  test("403 is not retried", async () => {
    fake.intercept = (_request, response) => {
      response.writeHead(403).end();
      return true;
    };
    const found = await client().packument("widget");
    assert.deepEqual(found, { ok: false, reason: "the registry answered 403" });
    assert.equal(fake.requests.length, 1);
  });

  test("a registry that never answers times out", async () => {
    fake.intercept = () => true;
    const found = await client({ timeoutMs: 60 }).packument("widget");
    assert.deepEqual(found, { ok: false, reason: "the registry timed out" });
  });

  test("a body that is not JSON, or not a package, is reported", async () => {
    let body = "<html>";
    fake.intercept = (_request, response) => {
      response.writeHead(200).end(body);
      return true;
    };
    assert.deepEqual(await client().packument("widget"), {
      ok: false,
      reason: "the registry sent invalid JSON",
    });
    body = '{"hello":1}';
    assert.deepEqual(await client().packument("widget"), {
      ok: false,
      reason: "the registry sent an unexpected answer",
    });
    assert.deepEqual(await cacheFiles(), []);
  });

  test("a registry that is not there is reported with the reason", async () => {
    // Nothing listens on this port of the range reserved for these tests.
    const found = await client({ url: "http://127.0.0.1:19099" }).packument(
      "widget",
    );
    assert.deepEqual(found, {
      ok: false,
      reason: "cannot reach the registry (ECONNREFUSED)",
    });
  });
});

describe("cache", () => {
  test("a second run within the hour sends nothing", async () => {
    await client().packument("widget");
    assert.ok((await client().packument("widget")).ok);
    assert.equal(fake.requests.length, 1);
  });

  test("an older entry is revalidated with its ETag", async () => {
    await client().packument("widget");
    await age(2 * 60 * 60 * 1000);
    const found = await client().packument("widget");
    assert.ok(found.ok && found.value.versions["2.0.0"]);
    assert.equal(fake.requests[1]?.headers["if-none-match"], '"widget-1"');
    await client().packument("widget");
    assert.equal(fake.requests.length, 2);
  });

  test("an exact release never expires", async () => {
    await client().manifest("widget", "1.0.0");
    await age(365 * 24 * 60 * 60 * 1000);
    assert.ok((await client().manifest("widget", "1.0.0")).ok);
    assert.equal(fake.requests.length, 1);
  });

  test("offline uses entries of any age and never connects", async () => {
    await client().packument("widget");
    await age(365 * 24 * 60 * 60 * 1000);
    fake.reset();
    const registry = client({ offline: true });
    assert.ok((await registry.packument("widget")).ok);
    assert.deepEqual(await registry.packument("@scope/kit"), {
      ok: false,
      reason: "not in the cache (--offline)",
    });
    assert.equal(fake.requests.length, 0);
  });

  test("a damaged entry is fetched again", async () => {
    await client().packument("widget");
    const [file = ""] = await cacheFiles();
    await writeFile(file, '{"key":');
    assert.ok((await client().packument("widget")).ok);
    assert.equal(fake.requests.length, 2);
  });

  test("entries of another registry are not used", async () => {
    await client().packument("widget");
    const other = client({
      url: "http://127.0.0.1:19080/mirror",
      offline: true,
    });
    assert.equal((await other.packument("widget")).ok, false);
  });

  test("a cache folder that cannot be created does not stop the lookup", async () => {
    const file = path.join(cacheDir, "file");
    await writeFile(file, "");
    await utimes(file, 0, 0);
    assert.ok(
      (await client({ cacheDir: path.join(file, "below") }).packument("widget"))
        .ok,
    );
  });
});

test("registry URLs are checked", () => {
  assert.equal(
    normalizeRegistryUrl("https://r.example.test/npm/"),
    "https://r.example.test/npm",
  );
  assert.throws(() => normalizeRegistryUrl("nonsense"), /not a registry URL/);
  assert.throws(
    () => normalizeRegistryUrl("file:///etc"),
    /must start with https/,
  );
  assert.throws(
    () => normalizeRegistryUrl("https://u:p@r.example.test"),
    /credentials/,
  );
});

test("package names", () => {
  for (const name of [
    "react",
    "@scope/kit",
    "JSONStream",
    "a.b_c-d",
    "@a/b.c",
  ]) {
    assert.ok(isPackageName(name), name);
  }
  for (const name of [
    "",
    "..",
    ".x",
    "a/b",
    "@scope",
    "@scope/",
    "a b",
    "a?b",
    "@a/../b",
  ]) {
    assert.ok(!isPackageName(name), name);
  }
});
