import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type Dict,
  dict,
  isDict,
  nodeEngineOf,
  optionalPeerNames,
  stringMap,
} from "./graph.ts";

/** What one release declares. */
export interface Release {
  peers: Record<string, string>;
  optionalPeers: string[];
  nodeEngine: string | null;
  deprecated: boolean;
  dependencies: Record<string, string>;
}

export interface Packument {
  tags: Record<string, string>;
  versions: Record<string, Release>;
}

export type Lookup<T> = { ok: true; value: T } | { ok: false; reason: string };

export interface RegistryOptions {
  url: string;
  cacheDir: string;
  offline: boolean;
  timeoutMs?: number;
  retryDelayMs?: number;
}

interface CacheEntry {
  key: string;
  etag: string | null;
  fetchedAt: number;
  value: unknown;
}

const FRESH_MS = 60 * 60 * 1000;
const MAX_PARALLEL = 16;
const ATTEMPTS = 3;
const MAX_RETRY_AFTER_MS = 10_000;
const PACKAGE_NAME = /^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/;

export class RegistryUrlError extends Error {}

export function isPackageName(name: string): boolean {
  return name.length <= 214 && PACKAGE_NAME.test(name);
}

export function normalizeRegistryUrl(text: string): string {
  if (!URL.canParse(text))
    throw new RegistryUrlError(`"${text}" is not a registry URL`);
  const url = new URL(text);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new RegistryUrlError(
      `the registry URL must start with https:// or http://`,
    );
  }
  if (url.username || url.password) {
    throw new RegistryUrlError("registry credentials are not supported");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function defaultCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.XDG_CACHE_HOME) return path.join(env.XDG_CACHE_HOME, "whatblocks");
  if (process.platform === "win32" && env.LOCALAPPDATA) {
    return path.join(env.LOCALAPPDATA, "whatblocks", "cache");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Caches", "whatblocks");
  }
  return path.join(os.homedir(), ".cache", "whatblocks");
}

export class Registry {
  readonly url: string;
  private readonly options: Required<RegistryOptions>;
  private readonly pending = new Map<string, Promise<Lookup<unknown>>>();
  private readonly waiting: (() => void)[] = [];
  private running = 0;

  constructor(options: RegistryOptions) {
    this.options = { timeoutMs: 20_000, retryDelayMs: 400, ...options };
    this.url = normalizeRegistryUrl(options.url);
  }

  /** Every release of a package. */
  packument(name: string): Promise<Lookup<Packument>> {
    return this.once(name, name, readPackument, FRESH_MS);
  }

  /** One exact release. Published releases do not change, so a cached one is always used. */
  manifest(name: string, version: string): Promise<Lookup<Release>> {
    return this.once(
      name,
      `${name}/${version}`,
      readRelease,
      Number.POSITIVE_INFINITY,
    );
  }

  private once<T>(
    name: string,
    key: string,
    read: (body: Dict) => T | undefined,
    freshMs: number,
  ): Promise<Lookup<T>> {
    let lookup = this.pending.get(key) as Promise<Lookup<T>> | undefined;
    if (!lookup) {
      lookup = isPackageName(name)
        ? this.limited(() => this.load(key, read, freshMs))
        : Promise.resolve({ ok: false, reason: "not a registry package name" });
      this.pending.set(key, lookup);
    }
    return lookup;
  }

  private async limited<T>(task: () => Promise<T>): Promise<T> {
    if (this.running >= MAX_PARALLEL) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else this.running++;
    try {
      return await task();
    } finally {
      // A waiting task takes over this slot, so the count only drops when nobody waits.
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }

  private async load<T>(
    key: string,
    read: (body: Dict) => T | undefined,
    freshMs: number,
  ): Promise<Lookup<T>> {
    const cached = await this.readCache(key);
    if (this.options.offline) {
      return cached
        ? { ok: true, value: cached.value as T }
        : { ok: false, reason: "not in the cache (--offline)" };
    }
    const age = cached
      ? Date.now() - cached.fetchedAt
      : Number.POSITIVE_INFINITY;
    if (cached && age >= 0 && age < freshMs)
      return { ok: true, value: cached.value as T };

    let failure = "";
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      let wait = this.options.retryDelayMs * 3 ** (attempt - 1);
      try {
        const response = await fetch(`${this.url}/${encodeKey(key)}`, {
          headers: {
            accept:
              "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8",
            "user-agent": "whatblocks",
            ...(cached?.etag ? { "if-none-match": cached.etag } : {}),
          },
          signal: AbortSignal.timeout(this.options.timeoutMs),
        });
        if (response.status === 304 && cached) {
          await this.writeCache({ ...cached, fetchedAt: Date.now() });
          return { ok: true, value: cached.value as T };
        }
        if (response.ok) {
          const body: unknown = await response.json();
          const value = isDict(body) ? read(body) : undefined;
          if (value === undefined) {
            return {
              ok: false,
              reason: "the registry sent an unexpected answer",
            };
          }
          const etag = response.headers.get("etag");
          await this.writeCache({
            key: this.cacheKey(key),
            etag,
            fetchedAt: Date.now(),
            value,
          });
          return { ok: true, value };
        }
        await response.body?.cancel();
        if (response.status === 404)
          return { ok: false, reason: "not found in the registry" };
        failure = `the registry answered ${response.status}`;
        if (response.status !== 429 && response.status < 500)
          return { ok: false, reason: failure };
        const after = Number(response.headers.get("retry-after"));
        if (after > 0) wait = Math.min(after * 1000, MAX_RETRY_AFTER_MS);
      } catch (error) {
        failure = describe(error);
      }
      if (attempt < ATTEMPTS) await sleep(wait);
    }
    return { ok: false, reason: failure };
  }

  private cacheKey(key: string): string {
    return `${this.url}/${key}`;
  }

  private cacheFile(key: string): string {
    // Hashed, because names can differ only by case and Windows file names cannot.
    const hash = createHash("sha256").update(this.cacheKey(key)).digest("hex");
    return path.join(
      this.options.cacheDir,
      "v1",
      hash.slice(0, 2),
      `${hash.slice(2)}.json`,
    );
  }

  private async readCache(key: string): Promise<CacheEntry | undefined> {
    try {
      const entry: unknown = JSON.parse(
        await readFile(this.cacheFile(key), "utf8"),
      );
      if (
        !isDict(entry) ||
        entry.key !== this.cacheKey(key) ||
        !isDict(entry.value)
      )
        return undefined;
      if (typeof entry.fetchedAt !== "number") return undefined;
      return entry as unknown as CacheEntry;
    } catch {
      return undefined;
    }
  }

  /** Best effort: a read-only or full disk must not stop the report. */
  private async writeCache(entry: CacheEntry): Promise<void> {
    const file = this.cacheFile(entry.key.slice(this.url.length + 1));
    const draft = `${file}.${process.pid}.tmp`;
    try {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(draft, JSON.stringify(entry));
      await rename(draft, file);
    } catch {
      await rm(draft, { force: true }).catch(() => {});
    }
  }
}

/** "@scope/name/1.0.0" becomes "@scope%2fname/1.0.0": the slash inside a scoped name is part of the name. */
function encodeKey(key: string): string {
  const path = key.split("/").map(encodeURIComponent).join("/");
  return key.startsWith("@")
    ? path.replace("%40", "@").replace("/", "%2f")
    : path;
}

function describe(error: unknown): string {
  if (error instanceof SyntaxError) return "the registry sent invalid JSON";
  if (error instanceof Error && error.name === "TimeoutError")
    return "the registry timed out";
  const cause =
    error instanceof Error
      ? (error.cause as { code?: string } | undefined)
      : undefined;
  return `cannot reach the registry${cause?.code ? ` (${cause.code})` : ""}`;
}

function readRelease(body: Dict): Release | undefined {
  if (typeof body.version !== "string") return undefined;
  return {
    peers: stringMap(body.peerDependencies),
    optionalPeers: [...optionalPeerNames(body.peerDependenciesMeta)],
    nodeEngine: nodeEngineOf(body.engines),
    deprecated: Boolean(body.deprecated),
    dependencies: {
      ...stringMap(body.dependencies),
      ...stringMap(body.optionalDependencies),
    },
  };
}

function readPackument(body: Dict): Packument | undefined {
  if (!isDict(body.versions)) return undefined;
  const versions: Record<string, Release> = {};
  for (const [version, value] of Object.entries(body.versions)) {
    const release = readRelease({ version, ...dict(value) });
    // The dependencies of every release are most of the size and are never read from here.
    if (release) versions[version] = { ...release, dependencies: {} };
  }
  return { tags: stringMap(body["dist-tags"]), versions };
}
