import semver from "semver";
import {
  addPackage,
  addRequest,
  type Dict,
  dict,
  LockfileError,
  type LockGraph,
  type LockPackage,
  newGraph,
  optionalPeerNames,
  type PackageSource,
  sourceFromUrl,
  stringMap,
} from "./graph.ts";
import { withoutAlias } from "./npm.ts";
import { parseYamlDocuments } from "./yaml.ts";

/** Splits "name@range", where the name may start with "@". */
export function splitDescriptor(
  text: string,
): { name: string; range: string } | undefined {
  const at = text.indexOf("@", 1);
  return at === -1
    ? undefined
    : { name: text.slice(0, at), range: text.slice(at + 1) };
}

interface ClassicEntry {
  patterns: string[];
  fields: Record<string, string>;
  dependencies: Record<string, string>;
}

/** yarn 1: an indented format of its own, without peers, engines or the names of direct dependencies. */
export function parseYarnClassic(text: string): LockGraph {
  const graph = newGraph("yarn");
  const byPattern = new Map<string, LockPackage>();
  graph.findDirect = (name, written) => byPattern.get(`${name}@${written}`);
  const entries = readClassic(text);
  const parents: { entry: ClassicEntry; added: LockPackage }[] = [];
  for (const entry of entries) {
    const first = splitDescriptor(entry.patterns[0] ?? "");
    const version = entry.fields.version;
    if (!first || !version) continue;
    // A linked folder is part of the project, not an installed package.
    if (first.range.startsWith("link:")) continue;
    const alias = aliasedName(first.range);
    const added = addPackage(graph, {
      name: alias ?? first.name,
      version,
      peers: undefined,
      optionalPeers: new Set(),
      nodeEngine: undefined,
      source: entry.fields.resolved
        ? sourceFromUrl(entry.fields.resolved)
        : { kind: "other", detail: first.range },
    });
    if (alias && alias !== first.name) added.aliases.add(first.name);
    for (const pattern of entry.patterns) byPattern.set(pattern, added);
    parents.push({ entry, added });
  }
  for (const { entry, added } of parents) {
    for (const [name, range] of Object.entries(entry.dependencies)) {
      const target = byPattern.get(`${name}@${range}`);
      if (target) {
        addRequest(target, name, {
          parent: added.id,
          direct: false,
          range: withoutAlias(range),
        });
      }
    }
  }
  return graph;
}

/** "npm:react@^17" and "npm:react" install react under another name; "npm:^17" does not. */
export function aliasedName(range: string): string | undefined {
  if (!range.startsWith("npm:")) return undefined;
  const rest = range.slice("npm:".length);
  return splitDescriptor(rest)?.name ?? (isRange(rest) ? undefined : rest);
}

function isRange(text: string): boolean {
  return semver.validRange(text, { loose: true }) !== null;
}

function readClassic(text: string): ClassicEntry[] {
  const entries: ClassicEntry[] = [];
  let entry: ClassicEntry | undefined;
  let inDependencies = false;
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  lines.forEach((line, index) => {
    if (line.trim() === "" || line.trimStart().startsWith("#")) return;
    const indent = line.length - line.trimStart().length;
    const tokens = classicTokens(line.trim());
    if (/^(<{7}|={7}|>{7})/.test(line)) {
      throw new LockfileError(
        `yarn.lock has a merge conflict at line ${index + 1}`,
      );
    }
    if (indent === 0 && line.endsWith(":")) {
      entry = { patterns: tokens, fields: {}, dependencies: {} };
      entries.push(entry);
      inDependencies = false;
    } else if (entry && indent === 2 && line.endsWith(":")) {
      inDependencies = /^(optionalD|d)ependencies$/.test(tokens[0] ?? "");
    } else if (entry && tokens.length === 2 && (indent === 2 || indent === 4)) {
      const [key = "", value = ""] = tokens;
      if (indent === 2) entry.fields[key] = value;
      else if (inDependencies) entry.dependencies[key] = value;
    } else
      throw new LockfileError(`cannot read yarn.lock at line ${index + 1}`);
  });
  return entries;
}

function classicTokens(line: string): string[] {
  const text = line.endsWith(":") ? line.slice(0, -1) : line;
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[^\s,"]+/g) ?? [];
  return tokens.map((token) =>
    token.startsWith('"') ? (JSON.parse(token) as string) : token,
  );
}

/** yarn 2 and later: YAML with peers and workspaces, but without engines. */
export function parseYarnBerry(text: string): LockGraph {
  const lock = dict(parseYamlDocuments(text).at(-1));
  const graph = newGraph("yarn-berry");
  const byDescriptor = new Map<string, LockPackage>();
  const byName = new Map<string, Set<LockPackage>>();
  const parents: { entry: Dict; parent: string; direct: boolean }[] = [];

  for (const [key, value] of Object.entries(lock)) {
    if (key === "__metadata") continue;
    const entry = dict(value);
    const resolution = splitDescriptor(String(entry.resolution ?? ""));
    if (!resolution)
      throw new LockfileError(`yarn.lock entry "${key}" has no resolution`);
    if (resolution.range.startsWith("workspace:")) {
      const path = resolution.range.slice("workspace:".length);
      graph.workspaces.push({
        name: resolution.name,
        path,
        peers: berryRanges(entry.peerDependencies),
        nodeEngine: null,
      });
      parents.push({ entry, parent: path, direct: true });
      continue;
    }
    const source = berrySource(resolution.range);
    const added = addPackage(graph, {
      name: resolution.name,
      version: String(entry.version ?? ""),
      peers: berryRanges(entry.peerDependencies),
      optionalPeers: optionalPeerNames(entry.peerDependenciesMeta),
      nodeEngine: undefined,
      source,
    });
    for (const descriptor of key.split(/,\s*/))
      byDescriptor.set(descriptor, added);
    const sameName = byName.get(added.name) ?? new Set();
    byName.set(added.name, sameName.add(added));
    parents.push({ entry, parent: added.id, direct: false });
  }

  for (const { entry, parent, direct } of parents) {
    for (const [name, range] of Object.entries(stringMap(entry.dependencies))) {
      const target =
        byDescriptor.get(`${name}@${range}`) ??
        byDescriptor.get(`${name}@npm:${range}`);
      // "resolutions" rewrites a range, so the lockfile has no entry for the written one.
      const candidates = byName.get(name);
      const found =
        target ?? (candidates?.size === 1 ? [...candidates][0] : undefined);
      if (!found) continue;
      const isRange = range.startsWith("npm:") || !/^[a-z+]+:/.test(range);
      addRequest(found, name, {
        parent,
        direct,
        range: isRange ? withoutAlias(range) : null,
      });
    }
  }
  return graph;
}

function berryRanges(value: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries(stringMap(value)).map(([name, range]) => [
      name,
      withoutAlias(range),
    ]),
  );
}

function berrySource(reference: string): PackageSource {
  if (reference.startsWith("npm:")) {
    // yarn appends "::__archiveUrl=..." when a registry serves tarballs from a non-standard address.
    const archive = /::.*__archiveUrl=([^&]+)/.exec(reference)?.[1];
    if (!archive) return { kind: "registry", host: null };
    const url = decodeURIComponent(archive);
    return {
      kind: "registry",
      host: URL.canParse(url) ? new URL(url).host : null,
    };
  }
  // A patch of a registry package keeps that package's ranges.
  if (/^patch:.+@npm(%3A|:)/i.test(reference))
    return { kind: "registry", host: null };
  return sourceFromUrl(reference.split("#")[0] ?? reference);
}
