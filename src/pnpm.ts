import {
  addPackage,
  addRequest,
  type Dict,
  dict,
  LockfileError,
  type LockGraph,
  type LockPackage,
  newGraph,
  nodeEngineOf,
  optionalPeerNames,
  type PackageSource,
  sourceFromUrl,
  stringMap,
} from "./graph.ts";
import { withoutAlias } from "./npm.ts";
import { pnpmRules } from "./overrides.ts";
import { parseYamlDocuments } from "./yaml.ts";

const DIRECT_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
];

export function parsePnpmLock(text: string): LockGraph {
  // pnpm 11 and later write a first document about pnpm itself; the project's lockfile is the last one.
  const lock = dict(parseYamlDocuments(text).at(-1));
  const format = Number.parseFloat(String(lock.lockfileVersion));
  if (!Number.isFinite(format))
    throw new LockfileError("the pnpm lockfile has no lockfileVersion");
  if (format < 5.3 || format >= 10) {
    throw new LockfileError(
      `pnpm lockfile version ${format} is not supported (5.3 to 9 are)`,
    );
  }

  const graph = newGraph("pnpm");
  graph.overrides = pnpmRules(dict(lock.overrides));
  const byKey = new Map<string, LockPackage>();
  for (const [key, value] of Object.entries(dict(lock.packages))) {
    const entry = dict(value);
    const parsed = parseKey(key, format);
    const name = typeof entry.name === "string" ? entry.name : parsed?.name;
    const version =
      typeof entry.version === "string" ? entry.version : parsed?.version;
    if (!name || !version) continue;
    const added = addPackage(graph, {
      name,
      version,
      peers: stringMap(entry.peerDependencies),
      optionalPeers: optionalPeerNames(entry.peerDependenciesMeta),
      nodeEngine: nodeEngineOf(entry.engines),
      source: sourceOf(dict(entry.resolution)),
    });
    byKey.set(key, added);
  }

  // From version 9 on, "packages" describes releases and "snapshots" holds what each installed copy depends on.
  const copies = format >= 9 ? dict(lock.snapshots) : dict(lock.packages);
  const find = (key: string): LockPackage | undefined =>
    byKey.get(key) ?? byKey.get(bare(key));
  for (const [key, value] of Object.entries(copies)) {
    const parent = find(key);
    if (!parent) continue;
    const entry = dict(value);
    const requests = {
      ...stringMap(entry.dependencies),
      ...stringMap(entry.optionalDependencies),
    };
    for (const [name, reference] of Object.entries(requests)) {
      const target = findReference(name, reference, format, find);
      if (target)
        addRequest(target, name, {
          parent: parent.id,
          direct: false,
          range: null,
        });
    }
  }

  const catalogs = dict(lock.catalogs);
  const importers =
    lock.importers === undefined ? { ".": lock } : dict(lock.importers);
  for (const [path, value] of Object.entries(importers)) {
    const importer = dict(value);
    graph.workspaces.push({
      name: path === "." ? "(root)" : path,
      path,
      peers: {},
      nodeEngine: null,
    });
    const specifiers = stringMap(importer.specifiers);
    for (const field of DIRECT_FIELDS) {
      for (const [name, item] of Object.entries(dict(importer[field]))) {
        const reference = typeof item === "string" ? item : dict(item).version;
        const written =
          typeof item === "string" ? specifiers[name] : dict(item).specifier;
        if (typeof reference !== "string") continue;
        const target = findReference(name, reference, format, find);
        if (!target) continue;
        const range =
          typeof written === "string"
            ? fromCatalog(name, written, catalogs)
            : null;
        addRequest(target, name, {
          parent: path,
          direct: true,
          range: range === null ? null : withoutAlias(range),
        });
      }
    }
  }
  return graph;
}

function fromCatalog(
  name: string,
  specifier: string,
  catalogs: Dict,
): string | null {
  if (!specifier.startsWith("catalog:")) return specifier;
  const catalog = dict(
    catalogs[specifier.slice("catalog:".length) || "default"],
  );
  const written = dict(catalog[name]).specifier;
  return typeof written === "string" ? written : null;
}

/** Drops the peer suffix: "a@1.0.0(b@2.0.0)" becomes "a@1.0.0". */
function bare(key: string): string {
  const cut = key.indexOf("(");
  return cut === -1 ? key : key.slice(0, cut);
}

function parseKey(
  key: string,
  format: number,
): { name: string; version: string } | undefined {
  if (format < 6) {
    // "/name/1.0.0", "/@scope/name/1.0.0_peers@1.0.0", or "host/name/1.0.0" for another registry.
    const match = /^[^/]*\/((?:@[^/]+\/)?[^/]+)\/([^/_]+)(?:_.*)?$/.exec(key);
    return match?.[1] && match[2] && /^\d/.test(match[2])
      ? { name: match[1], version: match[2] }
      : undefined;
  }
  const text = bare(key).replace(/^\//, "");
  const at = text.indexOf("@", 1);
  if (at === -1) return undefined;
  return { name: text.slice(0, at), version: text.slice(at + 1) };
}

/** A reference is a version ("1.0.0", "1.0.0(peer@2.0.0)") or, for aliases and non-registry sources, a whole key. */
function findReference(
  name: string,
  reference: string,
  format: number,
  find: (key: string) => LockPackage | undefined,
): LockPackage | undefined {
  if (reference.startsWith("link:")) return undefined;
  if (format < 6) return find(reference) ?? find(`/${name}/${reference}`);
  if (format < 9) return find(reference) ?? find(`/${name}@${reference}`);
  return find(`${name}@${reference}`) ?? find(reference);
}

function sourceOf(resolution: Dict): PackageSource {
  if (typeof resolution.tarball === "string")
    return sourceFromUrl(resolution.tarball);
  if (typeof resolution.repo === "string")
    return sourceFromUrl(resolution.repo);
  if (typeof resolution.directory === "string") {
    return { kind: "other", detail: `directory ${resolution.directory}` };
  }
  return { kind: "registry", host: null };
}
