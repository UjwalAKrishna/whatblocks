import {
  addPackage,
  addRequest,
  type Dict,
  dict,
  isDict,
  LockfileError,
  type LockGraph,
  type LockPackage,
  newGraph,
  nodeEngineOf,
  optionalPeerNames,
  sourceFromUrl,
  stringMap,
} from "./graph.ts";

const MARKER = "node_modules/";

export function parseNpmLock(text: string): LockGraph {
  let lock: unknown;
  try {
    lock = JSON.parse(text);
  } catch (error) {
    throw new LockfileError(
      `the npm lockfile is not valid JSON: ${(error as Error).message}`,
    );
  }
  if (!isDict(lock))
    throw new LockfileError("the npm lockfile is not a JSON object");
  if (isDict(lock.packages)) return parsePackages(lock.packages);
  if (isDict(lock.dependencies)) return parseTree(lock.dependencies);
  if (typeof lock.lockfileVersion === "number") return newGraph("npm");
  throw new LockfileError(
    "the JSON file is not an npm lockfile (no packages or dependencies)",
  );
}

/** Lockfile versions 2 and 3: a flat map from install path to package. */
function parsePackages(entries: Dict): LockGraph {
  const graph = newGraph("npm");
  const byPath = new Map<string, LockPackage>();

  for (const [path, value] of Object.entries(entries)) {
    const entry = dict(value);
    if (entry.link === true) continue;
    const at = path.lastIndexOf(MARKER);
    if (at === -1) {
      graph.workspaces.push({
        name: typeof entry.name === "string" ? entry.name : path || "(root)",
        path: path || ".",
        peers: stringMap(entry.peerDependencies),
        nodeEngine: nodeEngineOf(entry.engines),
      });
      continue;
    }
    if (typeof entry.version !== "string") continue;
    const folder = path.slice(at + MARKER.length);
    const added = addPackage(graph, {
      name: typeof entry.name === "string" ? entry.name : folder,
      version: entry.version,
      peers: stringMap(entry.peerDependencies),
      optionalPeers: optionalPeerNames(entry.peerDependenciesMeta),
      nodeEngine: nodeEngineOf(entry.engines),
      source: sourceFromUrl(
        typeof entry.resolved === "string" ? entry.resolved : undefined,
      ),
    });
    if (folder !== added.name) added.aliases.add(folder);
    byPath.set(path, added);
  }

  for (const [path, value] of Object.entries(entries)) {
    const entry = dict(value);
    if (entry.link === true) continue;
    const parent = byPath.get(path);
    const inRepository = parent === undefined && !path.includes(MARKER);
    if (!parent && !inRepository) continue;
    const requests = {
      ...(inRepository ? stringMap(entry.devDependencies) : {}),
      ...stringMap(entry.dependencies),
      ...stringMap(entry.optionalDependencies),
    };
    for (const [name, range] of Object.entries(requests)) {
      const target = resolveFrom(path, name, byPath);
      if (!target) continue;
      addRequest(target, name, {
        parent: parent?.id ?? (path || "."),
        direct: inRepository,
        range: withoutAlias(range),
      });
    }
  }
  return graph;
}

/** Node's lookup: the nearest node_modules on the way up from the requesting package. */
function resolveFrom(
  from: string,
  name: string,
  byPath: Map<string, LockPackage>,
): LockPackage | undefined {
  let folder = from;
  for (;;) {
    const found = byPath.get(`${folder ? `${folder}/` : ""}${MARKER}${name}`);
    if (found) return found;
    if (folder === "") return undefined;
    const cut = folder.lastIndexOf("/");
    folder = cut === -1 ? "" : folder.slice(0, cut);
    if (folder === "node_modules") folder = "";
    else if (folder.endsWith("/node_modules"))
      folder = folder.slice(0, -"/node_modules".length);
  }
}

interface Level {
  packages: Map<string, LockPackage>;
  parent: Level | undefined;
}

/** Lockfile version 1: nested trees without peers, engines or the names of direct dependencies. */
function parseTree(root: Dict): LockGraph {
  const graph = newGraph("npm");
  const top = addLevel(graph, root, undefined);
  graph.findDirect = (name) => top.packages.get(name);
  return graph;
}

function addLevel(
  graph: LockGraph,
  tree: Dict,
  parent: Level | undefined,
): Level {
  const level: Level = { packages: new Map(), parent };
  const children: { entry: Dict; added: LockPackage }[] = [];
  for (const [key, value] of Object.entries(tree)) {
    const entry = dict(value);
    if (typeof entry.version !== "string") continue;
    const alias = /^npm:(.+)@([^@]+)$/.exec(entry.version);
    // Anything that is not a version is a git, file or tarball reference.
    const reference = !alias && !/^\d/.test(entry.version);
    const resolved =
      typeof entry.resolved === "string" ? entry.resolved : undefined;
    const added = addPackage(graph, {
      name: alias?.[1] ?? key,
      version: alias?.[2] ?? entry.version,
      peers: undefined,
      optionalPeers: new Set(),
      nodeEngine: undefined,
      source: sourceFromUrl(reference ? entry.version : resolved),
    });
    if (alias) added.aliases.add(key);
    level.packages.set(key, added);
    children.push({ entry, added });
  }
  for (const { entry, added } of children) {
    const own = isDict(entry.dependencies)
      ? addLevel(graph, entry.dependencies, level)
      : level;
    for (const [name, range] of Object.entries(stringMap(entry.requires))) {
      const target = findUpwards(own, name);
      if (target) {
        addRequest(target, name, {
          parent: added.id,
          direct: false,
          range: withoutAlias(range),
        });
      }
    }
  }
  return level;
}

function findUpwards(from: Level, name: string): LockPackage | undefined {
  for (let at: Level | undefined = from; at; at = at.parent) {
    const found = at.packages.get(name);
    if (found) return found;
  }
  return undefined;
}

/** "npm:react@^17" asks for react ^17 under another name. */
export function withoutAlias(range: string): string {
  if (!range.startsWith("npm:")) return range;
  const rest = range.slice("npm:".length);
  const at = rest.indexOf("@", 1);
  if (at !== -1) return rest.slice(at + 1);
  return /^[\d^~<>=*xX]/.test(rest) ? rest : "*";
}
