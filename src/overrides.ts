/** `overrides` (npm), `pnpm.overrides` and `resolutions` (yarn): what the project replaces in other packages. */
import semver from "semver";
import {
  type Dict,
  dict,
  type LockGraph,
  type LockKind,
  type LockPackage,
  type Request,
  stringMap,
} from "./graph.ts";
import { withoutAlias } from "./npm.ts";
import { aliasedName, splitDescriptor } from "./yarn.ts";

const LOOSE = { loose: true };

interface Selector {
  name: string;
  /** undefined when the rule holds for every version. */
  range: string | undefined;
}

export interface Override {
  /** Packages the rule is limited to, outermost first. Empty when it holds everywhere. */
  path: Selector[];
  /** Whether the rule also holds further down, below the last package of the path. */
  deep: boolean;
  target: Selector;
  /** For the report, such as "widget > react". */
  label: string;
  /** The value as written. */
  value: string;
  /** The value with a "$name" reference resolved. */
  resolved: string;
  /** The version range it puts in place, or null when it is something else, such as another package. */
  range: string | null;
  /** The package whose range in package.json it repeats ("$react"), so that it moves along with that. */
  follows: string | null;
}

export function readOverrides(kind: LockKind, manifest: Dict): Override[] {
  const own = {
    ...stringMap(manifest.peerDependencies),
    ...stringMap(manifest.devDependencies),
    ...stringMap(manifest.optionalDependencies),
    ...stringMap(manifest.dependencies),
  };
  if (kind === "npm") return npmRules(dict(manifest.overrides), [], own);
  if (kind === "pnpm")
    return pnpmRules(dict(dict(manifest.pnpm).overrides), own);
  return Object.entries(stringMap(manifest.resolutions)).flatMap(
    ([key, value]) => yarnRule(key, value) ?? [],
  );
}

/**
 * Adds the overrides of package.json. A pnpm lockfile has its own copy, also of those in pnpm-workspace.yaml; the
 * entry in package.json is preferred because it still says "$react". Catalog references are only resolved in the copy.
 */
export function addOverrides(graph: LockGraph, manifest: Dict): void {
  const written = readOverrides(graph.kind, manifest).filter(
    ({ value }) => !value.startsWith("catalog:"),
  );
  const labels = new Set(written.map(({ label }) => label));
  graph.overrides = [
    ...written,
    ...graph.overrides.filter(({ label }) => !labels.has(label)),
  ];
}

/** Nested objects limit a rule to what is below a package; "." is the package itself. */
function npmRules(
  rules: Dict,
  path: Selector[],
  own: Record<string, string>,
): Override[] {
  return Object.entries(rules).flatMap(([key, value]) => {
    if (key === ".") return [];
    const target = selector(key);
    const itself = typeof value === "string" ? value : dict(value)["."];
    return [
      ...(typeof itself === "string"
        ? [rule(path, true, target, itself, own)]
        : []),
      ...npmRules(dict(value), [...path, target], own),
    ];
  });
}

/** "react", "react@17", "widget>react" and "widget@1>react@17". */
export function pnpmRules(
  rules: Dict,
  own: Record<string, string> = {},
): Override[] {
  return Object.entries(stringMap(rules)).map(([key, value]) => {
    // The ">" of a range such as "react@>=17" follows an "@", a space or a "|".
    const at = key.search(/[^ |@]>/);
    const path = at === -1 ? [] : [selector(key.slice(0, at + 1))];
    const target = selector(at === -1 ? key : key.slice(at + 2));
    return rule(path, false, target, value, own);
  });
}

/** Names separated by "/", with "**" for any depth. yarn 2 and later also accept a range: "react@npm:^17". */
function yarnRule(key: string, value: string): Override | undefined {
  const parts: string[] =
    key.match(/\*\*|(?:@[^/@]+\/)?[^/@]+(?:@[^/]+)?/g) ?? [];
  const names = parts.filter((part) => part !== "**").map(selector);
  const target = names.pop();
  if (!target) return undefined;
  const deep = parts.lastIndexOf("**") > 0;
  return rule(names, deep, target, value, {});
}

function selector(text: string): Selector {
  const split = splitDescriptor(text);
  return split
    ? { name: split.name, range: withoutAlias(split.range) }
    : { name: text, range: undefined };
}

function rule(
  path: Selector[],
  deep: boolean,
  target: Selector,
  value: string,
  own: Record<string, string>,
): Override {
  const follows = value.startsWith("$") ? value.slice(1) : null;
  const resolved = (follows !== null && own[follows]) || value;
  return {
    path,
    deep,
    target,
    label: [...path, target].map(nameOf).join(" > "),
    value,
    resolved,
    range: rangeOf(target.name, resolved),
    follows,
  };
}

function nameOf({ name, range }: Selector): string {
  return range === undefined ? name : `${name}@${range}`;
}

function rangeOf(name: string, value: string): string | null {
  // yarn: "patch:react@npm%3A19.0.0#~/.yarn/patches/react.patch" is react 19.0.0 with changes.
  const patched = /^patch:.+@npm(?::|%3A)([^#]+)/i.exec(value)?.[1];
  const text = patched ? decodeURIComponent(patched) : value;
  if ((aliasedName(text) ?? name) !== name) return null;
  const range = withoutAlias(text);
  return semver.validRange(range, LOOSE) === null ? null : range;
}

/** Whether the version may be used with the override in place. */
export function admits(
  override: Override,
  name: string,
  version: string,
): boolean {
  if (override.follows === name || override.range === null) return true;
  return semver.satisfies(version, override.range, LOOSE);
}

/** The rules, most specific first, that replace the peer `name` of a package in every place it is installed. */
export function peerOverrides(
  graph: LockGraph,
  item: LockPackage,
  name: string,
): Override[] {
  return graph.overrides
    .filter(({ path, deep, target }) => {
      if (target.name !== name) return false;
      // yarn replaces dependencies, not peers. Only a rule for every copy of the target settles a peer as well.
      if (isYarn(graph.kind))
        return path.length === 0 && target.range === undefined;
      return path.length === 0 || isBelow(graph, item, path, deep);
    })
    .sort((a, b) => b.path.length - a.path.length);
}

/** The rule that keeps every copy of the target at a version the project did not ask about. */
export function holdsBack(
  graph: LockGraph,
  name: string,
  version: string,
): Override | undefined {
  return graph.overrides.find(
    (override) =>
      override.target.name === name &&
      override.target.range === undefined &&
      override.path.length === 0 &&
      !admits(override, name, version),
  );
}

/** Whether a rule for "react@^17" is about a dependency written with this range. */
export function concerns(
  { target }: Override,
  range: string | null,
  kind: LockKind,
): boolean {
  if (target.range === undefined) return true;
  if (range === null) return false;
  if (isYarn(kind)) return target.range === range;
  return (
    semver.validRange(range, LOOSE) !== null &&
    semver.validRange(target.range, LOOSE) !== null &&
    semver.intersects(range, target.range, LOOSE)
  );
}

/** The rule that decides which version a dependency gets, instead of the range its parent wrote. */
export function requestOverride(
  graph: LockGraph,
  item: LockPackage,
  request: Request,
  range: string | null,
): Override | undefined {
  return graph.overrides
    .filter((override) => {
      const { path, deep, target } = override;
      if (target.name !== item.name && !item.aliases.has(target.name))
        return false;
      if (!concerns(override, range, graph.kind)) return false;
      if (path.length === 0) return true;
      const parent = graph.packages.get(request.parent);
      return !!parent && !request.direct && isBelow(graph, parent, path, deep);
    })
    .sort((a, b) => b.path.length - a.path.length)[0];
}

function isYarn(kind: LockKind): boolean {
  return kind === "yarn" || kind === "yarn-berry";
}

/**
 * Whether every way to this package leads through the path. The graph holds one entry for all copies of a version, so
 * a copy outside the path means that the rule does not cover it.
 */
function isBelow(
  graph: LockGraph,
  item: LockPackage,
  path: Selector[],
  deep: boolean,
): boolean {
  const known = new Set<string>();
  const check = (at: LockPackage, left: number): boolean => {
    const key = `${left} ${at.id}`;
    // A cycle adds no other way in.
    if (known.has(key)) return true;
    known.add(key);
    const above = (rest: number): boolean =>
      at.requestedBy.length > 0 &&
      at.requestedBy.every((request) => {
        const parent = graph.packages.get(request.parent);
        return !request.direct && !!parent && check(parent, rest);
      });
    const wanted = path[left];
    if (wanted && matches(at, wanted) && (left === 0 || above(left - 1)))
      return true;
    return deep && above(left);
  };
  return check(item, path.length - 1);
}

function matches(item: LockPackage, { name, range }: Selector): boolean {
  return (
    (item.name === name || item.aliases.has(name)) &&
    (range === undefined || semver.satisfies(item.version, range, LOOSE))
  );
}
