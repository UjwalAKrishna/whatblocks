/** What a lockfile says about the installed packages, in one shape for every package manager. */
import type { Override } from "./overrides.ts";

export interface LockPackage {
  id: string;
  name: string;
  version: string;
  /** undefined when the lockfile does not record peers. */
  peers: Record<string, string> | undefined;
  optionalPeers: Set<string>;
  /** undefined when the lockfile does not record engines; null when it records that there is none. */
  nodeEngine: string | null | undefined;
  /** Set when the package did not come from a registry, or came from a registry on another host. */
  source: PackageSource;
  /** Other names it is installed under, as in `"vite": "npm:rolldown-vite@7"`. */
  aliases: Set<string>;
  requestedBy: Request[];
}

export type PackageSource =
  { kind: "registry"; host: string | null } | { kind: "other"; detail: string };

export interface Request {
  /** Package id, or the workspace name for a dependency written in one of the project's package.json files. */
  parent: string;
  direct: boolean;
  /** null when the lockfile only records the resolved version. */
  range: string | null;
}

/** A package that lives in the repository itself. */
export interface WorkspacePackage {
  name: string;
  path: string;
  peers: Record<string, string>;
  nodeEngine: string | null;
}

export type LockKind = "npm" | "pnpm" | "yarn" | "yarn-berry";

export interface LockGraph {
  kind: LockKind;
  packages: Map<string, LockPackage>;
  workspaces: WorkspacePackage[];
  overrides: Override[];
  /**
   * Set when the lockfile does not name the direct dependencies, so they have to come from package.json. Finds the
   * package installed for a dependency as written there.
   */
  findDirect:
    | ((name: string, written: string) => LockPackage | undefined)
    | undefined;
}

export class LockfileError extends Error {}

export function newGraph(kind: LockKind): LockGraph {
  return {
    kind,
    packages: new Map(),
    workspaces: [],
    overrides: [],
    findDirect: undefined,
  };
}

/** Adds a package, or returns the one already recorded under the same name and version. */
export function addPackage(
  graph: LockGraph,
  entry: Omit<LockPackage, "id" | "aliases" | "requestedBy">,
): LockPackage {
  const id = `${entry.name}@${entry.version}`;
  const existing = graph.packages.get(id);
  if (existing) {
    // A patched copy sits next to the registry copy it was made from; the registry copy has the useful source.
    if (existing.source.kind === "other" && entry.source.kind === "registry") {
      existing.source = entry.source;
    }
    return existing;
  }
  const created: LockPackage = {
    id,
    ...entry,
    aliases: new Set(),
    requestedBy: [],
  };
  graph.packages.set(id, created);
  return created;
}

/** `name` is the name the parent asks for, which differs from the package's own when it is an alias. */
export function addRequest(
  target: LockPackage,
  name: string,
  request: Request,
): void {
  if (name !== target.name) target.aliases.add(name);
  const known = target.requestedBy.some(
    (other) =>
      other.parent === request.parent &&
      other.direct === request.direct &&
      other.range === request.range,
  );
  if (!known) target.requestedBy.push(request);
}

export type Dict = Record<string, unknown>;

export function isDict(value: unknown): value is Dict {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function dict(value: unknown): Dict {
  return isDict(value) ? value : {};
}

/** Keeps the string entries of an object. */
export function stringMap(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(dict(value))) {
    if (typeof item === "string") result[key] = item;
    else if (typeof item === "number") result[key] = String(item);
  }
  return result;
}

export function optionalPeerNames(meta: unknown): Set<string> {
  const names = Object.entries(dict(meta))
    .filter(([, value]) => dict(value).optional === true)
    .map(([name]) => name);
  return new Set(names);
}

/** engines is an object today; very old packages publish an array such as ["node >= 0.6"]. */
export function nodeEngineOf(engines: unknown): string | null {
  if (Array.isArray(engines)) {
    for (const item of engines) {
      const match =
        typeof item === "string" ? /^node\b\s*(.*)$/.exec(item.trim()) : null;
      if (match) return match[1] ?? "";
    }
    return null;
  }
  const value = dict(engines).node;
  return typeof value === "string" ? value : null;
}

export function sourceFromUrl(resolved: string | undefined): PackageSource {
  if (resolved === undefined) return { kind: "registry", host: null };
  let url: URL;
  try {
    url = new URL(resolved);
  } catch {
    return { kind: "other", detail: resolved };
  }
  const isRegistryTarball =
    /^https?:$/.test(url.protocol) && url.pathname.includes("/-/");
  if (isRegistryTarball) return { kind: "registry", host: url.host };
  // Credentials can be part of a git or tarball URL and must not reach the report.
  return {
    kind: "other",
    detail: `${url.protocol}//${url.host}${url.pathname}`,
  };
}
