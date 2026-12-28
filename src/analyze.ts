import semver from "semver";
import type { LockGraph, LockPackage } from "./graph.ts";
import { withoutAlias } from "./npm.ts";
import type { Packument, Registry, Release } from "./registry.ts";

const LOOSE = { loose: true };
/** Hosts that serve the same packages as the public npm registry. */
const PUBLIC_HOSTS = ["registry.npmjs.org", "registry.yarnpkg.com"];

export interface Target {
  name: string;
  /** What the user typed after the "@", or "latest". */
  requested: string;
  version: string;
  /** Published versions that the request allows. */
  candidates: string[];
  kind: "peer" | "engine";
}

export interface Upgrade {
  lowest: string;
  highest: string;
  /** Range the lowest release declares, or null when it no longer declares one. */
  range: string | null;
  /** Whether the ranges that pulled the blocker in already admit a compatible release; null when unknown. */
  inRange: boolean | null;
}

export interface Blocker {
  name: string;
  version: string;
  /** Other names it is installed under. */
  aliases: string[];
  range: string;
  optional: boolean;
  /** The range rejects the installed versions of the target as well. */
  alreadyBroken: boolean;
  /** Highest other version the request allows that this package does accept. */
  acceptedTarget: string | null;
  direct: boolean | null;
  /** Direct dependencies that bring the package in. */
  via: string[];
  /** Parents whose own suggested upgrade no longer depends on this package, when that is true of every parent. */
  droppedBy: string[];
  status: "upgrade" | "none" | "unchecked";
  upgrade: Upgrade | null;
  /** Highest stable release, for blockers without a compatible one. */
  newest: string | null;
  prerelease: string | null;
  deprecated: string | null;
  reason: string | null;
}

export interface Unchecked {
  name: string;
  version: string;
  reason: string;
}

export interface Analysis {
  target: Target;
  installed: string[];
  /** Other packages installed under the name of the target. */
  aliased: { name: string; version: string }[];
  declaring: number;
  accepting: number;
  blockers: Blocker[];
  workspace: { name: string; path: string; range: string }[];
  unchecked: Unchecked[];
}

export class TargetError extends Error {}

export async function resolveTarget(
  name: string,
  requested: string,
  registry: Registry,
): Promise<Target> {
  const kind = name === "node" ? "engine" : "peer";
  const found = await registry.packument(name);
  if (!found.ok)
    throw new TargetError(`cannot look up ${name}: ${found.reason}`);
  const { tags, versions } = found.value;
  const published = Object.keys(versions).filter((version) =>
    semver.valid(version),
  );
  const stable = published.filter((version) => !semver.prerelease(version));

  const range = semver.validRange(requested, LOOSE);
  if (range === null || requested === "") {
    const tagged = tags[requested || "latest"];
    if (!tagged) {
      throw new TargetError(
        `"${requested}" is not a version, a range or a tag of ${name}`,
      );
    }
    // The node package tags prereleases as latest.
    const version =
      requested === "" && semver.prerelease(tagged)
        ? semver.maxSatisfying(stable, "*")
        : tagged;
    if (!version) throw new TargetError(`${name} has no published version`);
    return {
      name,
      requested: requested || "latest",
      version,
      candidates: [version],
      kind,
    };
  }

  const candidates = published.filter((version) =>
    semver.satisfies(version, range, LOOSE),
  );
  const latest = tags.latest;
  const version =
    latest && candidates.includes(latest)
      ? latest
      : semver.maxSatisfying(candidates, range, LOOSE);
  if (!version)
    throw new TargetError(
      `no published version of ${name} matches ${requested}`,
    );
  return { name, requested, version, candidates, kind };
}

export async function analyze(
  graph: LockGraph,
  target: Target,
  registry: Registry,
  onProgress: (done: number, total: number) => void = () => {},
): Promise<Analysis> {
  const installed = [...graph.packages.values()]
    .filter(
      (item) => item.name === target.name && semver.valid(item.version, LOOSE),
    )
    .map((item) => item.version)
    .sort(semver.compareLoose);
  const aliased = [...graph.packages.values()]
    .filter(({ aliases }) => aliases.has(target.name))
    .map(({ name, version }) => ({ name, version }))
    .sort(byName);
  // Package managers compare a peer range with the version found under that name.
  const present = [...installed, ...aliased.map(({ version }) => version)];
  const analysis: Analysis = {
    target,
    installed,
    aliased,
    declaring: 0,
    accepting: 0,
    blockers: [],
    workspace: [],
    unchecked: [],
  };

  const packages = [...graph.packages.values()].filter(
    (item) => item.name !== target.name,
  );
  const incomplete = packages.filter(
    (item) => !hasRanges(item, target.kind),
  ).length;
  let done = 0;
  const lookUp = async (
    item: LockPackage,
  ): Promise<Declared | { reason: string }> => {
    const declared = await declaredRange(item, target, registry);
    if (!hasRanges(item, target.kind)) onProgress(++done, incomplete);
    return declared;
  };

  const rejecting: { item: LockPackage; range: string; optional: boolean }[] =
    [];
  const results = await Promise.all(packages.map(lookUp));
  results.forEach((declared, index) => {
    const item = packages[index];
    if (!item) return;
    if ("reason" in declared) {
      analysis.unchecked.push({
        name: item.name,
        version: item.version,
        reason: declared.reason,
      });
      return;
    }
    if (declared.range === null) return;
    analysis.declaring++;
    const accepted = accepts(declared.range, target.version);
    if (accepted === undefined) {
      const reason = `cannot read its range "${declared.range}"`;
      analysis.unchecked.push({
        name: item.name,
        version: item.version,
        reason,
      });
    } else if (accepted) analysis.accepting++;
    else
      rejecting.push({
        item,
        range: declared.range,
        optional: declared.optional,
      });
  });

  const roots = directAncestors(graph);
  const hasDirect = packages.some((item) =>
    item.requestedBy.some((request) => request.direct),
  );
  analysis.blockers = await Promise.all(
    rejecting.map(async ({ item, range, optional }): Promise<Blocker> => {
      const direct = item.requestedBy.some((request) => request.direct);
      return {
        name: item.name,
        version: item.version,
        aliases: [...item.aliases].sort(),
        range,
        optional,
        alreadyBroken:
          present.length > 0 &&
          !present.some((version) => accepts(range, version)),
        acceptedTarget: semver.maxSatisfying(target.candidates, range, LOOSE),
        direct: hasDirect ? direct : null,
        via: roots(item),
        droppedBy: [],
        ...(await findUpgrade(item, target, graph, registry)),
      };
    }),
  );

  await findDropped(analysis.blockers, graph, registry);

  for (const own of graph.workspaces) {
    const range =
      target.kind === "engine" ? own.nodeEngine : own.peers[target.name];
    if (range != null && accepts(range, target.version) === false) {
      analysis.workspace.push({ name: own.name, path: own.path, range });
    }
  }

  const order = { upgrade: 0, none: 1, unchecked: 2 };
  analysis.blockers.sort(
    (a, b) =>
      order[a.status] - order[b.status] ||
      Number(b.direct) - Number(a.direct) ||
      byName(a, b),
  );
  analysis.unchecked.sort(byName);
  analysis.workspace.sort((a, b) => (a.path < b.path ? -1 : 1));
  return analysis;
}

function byName(
  a: { name: string; version: string },
  b: { name: string; version: string },
) {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.version < b.version ? -1 : 1;
}

/** undefined when the range cannot be read. */
export function accepts(range: string, version: string): boolean | undefined {
  if (semver.validRange(range, LOOSE) === null) return undefined;
  return semver.satisfies(version, range, LOOSE);
}

interface Declared {
  range: string | null;
  optional: boolean;
}

function hasRanges(item: LockPackage, kind: Target["kind"]): boolean {
  return (kind === "engine" ? item.nodeEngine : item.peers) !== undefined;
}

async function declaredRange(
  item: LockPackage,
  target: Target,
  registry: Registry,
): Promise<Declared | { reason: string }> {
  if (target.kind === "engine") {
    if (item.nodeEngine !== undefined)
      return { range: item.nodeEngine, optional: false };
  } else if (item.peers) {
    const range = item.peers[target.name] ?? null;
    return { range, optional: item.optionalPeers.has(target.name) };
  }
  const problem = notInRegistry(item, registry);
  if (problem) return { reason: problem };
  const release = await registry.manifest(item.name, item.version);
  if (!release.ok) return { reason: release.reason };
  return {
    range: rangeOf(release.value, target),
    optional:
      target.kind === "peer" &&
      release.value.optionalPeers.includes(target.name),
  };
}

function rangeOf(release: Release, target: Target): string | null {
  return target.kind === "engine"
    ? release.nodeEngine
    : (release.peers[target.name] ?? null);
}

/** A package from another host must not be looked up by name here: it could be a different package. */
function notInRegistry(
  item: LockPackage,
  registry: Registry,
): string | undefined {
  if (item.source.kind === "other")
    return `not from a registry (${item.source.detail})`;
  const { host } = item.source;
  if (
    host === null ||
    PUBLIC_HOSTS.includes(host) ||
    host === new URL(registry.url).host
  ) {
    return undefined;
  }
  return `resolved from another registry (${host})`;
}

type Fix = Pick<
  Blocker,
  "status" | "upgrade" | "newest" | "prerelease" | "deprecated" | "reason"
>;

async function findUpgrade(
  item: LockPackage,
  target: Target,
  graph: LockGraph,
  registry: Registry,
): Promise<Fix> {
  const none: Fix = {
    status: "none",
    upgrade: null,
    newest: null,
    prerelease: null,
    deprecated: null,
    reason: null,
  };
  const problem = notInRegistry(item, registry);
  if (problem) return { ...none, status: "unchecked", reason: problem };
  const found = await registry.packument(item.name);
  if (!found.ok) return { ...none, status: "unchecked", reason: found.reason };

  const { compatible, prerelease, deprecated, newest } = compatibleReleases(
    found.value,
    item.version,
    target,
  );
  const lowest = compatible[0];
  if (!lowest) return { ...none, newest, prerelease, deprecated };
  const release = found.value.versions[lowest];
  return {
    ...none,
    status: "upgrade",
    newest,
    upgrade: {
      lowest,
      highest: compatible.at(-1) ?? lowest,
      range: release ? rangeOf(release, target) : null,
      inRange: await reachable(item, compatible, graph, registry),
    },
  };
}

function compatibleReleases(
  packument: Packument,
  installed: string,
  target: Target,
) {
  const versions = Object.keys(packument.versions)
    .filter((version) => semver.valid(version))
    .sort(semver.compare);
  const newer = versions.filter((version) => {
    const release = packument.versions[version];
    if (!release || !semver.gt(version, installed, LOOSE)) return false;
    const range = rangeOf(release, target);
    return range === null || accepts(range, target.version) === true;
  });
  const isStable = (version: string): boolean =>
    semver.prerelease(version) === null;
  const isDeprecated = (version: string): boolean =>
    packument.versions[version]?.deprecated === true;
  return {
    compatible: newer.filter(
      (version) => isStable(version) && !isDeprecated(version),
    ),
    prerelease: newer.filter((version) => !isStable(version)).at(-1) ?? null,
    deprecated:
      newer
        .filter((version) => isStable(version) && isDeprecated(version))
        .at(-1) ?? null,
    newest: versions.filter(isStable).at(-1) ?? null,
  };
}

/** Whether every range that asks for this package admits one of the compatible releases. */
async function reachable(
  item: LockPackage,
  compatible: string[],
  graph: LockGraph,
  registry: Registry,
): Promise<boolean | null> {
  if (item.requestedBy.length === 0) return null;
  let unknown = false;
  for (const request of item.requestedBy) {
    const range =
      request.range ??
      (await rangeFromParent(item, request.parent, graph, registry));
    if (range === null || semver.validRange(range, LOOSE) === null)
      unknown = true;
    else if (
      !compatible.some((version) => semver.satisfies(version, range, LOOSE))
    )
      return false;
  }
  return unknown ? null : true;
}

/** pnpm records what a dependency resolved to, not the range the parent wrote. The parent's manifest has it. */
async function rangeFromParent(
  item: LockPackage,
  parentId: string,
  graph: LockGraph,
  registry: Registry,
): Promise<string | null> {
  const parent = graph.packages.get(parentId);
  if (!parent || notInRegistry(parent, registry)) return null;
  const release = await registry.manifest(parent.name, parent.version);
  const written = release.ok
    ? release.value.dependencies[item.name]
    : undefined;
  return written === undefined ? null : withoutAlias(written);
}

/** A transitive blocker is gone once every parent is upgraded to a release that no longer depends on it. */
async function findDropped(
  blockers: Blocker[],
  graph: LockGraph,
  registry: Registry,
): Promise<void> {
  const byId = new Map(
    blockers.map((item) => [`${item.name}@${item.version}`, item]),
  );
  for (const [id, blocker] of byId) {
    const requests = graph.packages.get(id)?.requestedBy ?? [];
    const parents = new Set<string>();
    for (const request of requests) {
      const parent = request.direct ? undefined : byId.get(request.parent);
      const lowest = parent?.upgrade?.lowest;
      if (!parent || !lowest) {
        parents.clear();
        break;
      }
      const release = await registry.manifest(parent.name, lowest);
      if (!release.ok || blocker.name in release.value.dependencies) {
        parents.clear();
        break;
      }
      parents.add(`${parent.name}@${lowest}`);
    }
    blocker.droppedBy = [...parents].sort();
  }
}

/** Returns a function that lists the direct dependencies above a package. */
function directAncestors(graph: LockGraph): (item: LockPackage) => string[] {
  return (item) => {
    const seen = new Set<string>([item.id]);
    const queue = [item];
    const names = new Set<string>();
    for (let current = queue.pop(); current; current = queue.pop()) {
      for (const request of current.requestedBy) {
        if (request.direct) {
          if (current !== item) names.add(current.name);
          continue;
        }
        const parent = graph.packages.get(request.parent);
        if (!parent || seen.has(parent.id)) continue;
        seen.add(parent.id);
        queue.push(parent);
      }
    }
    return [...names].sort();
  };
}
