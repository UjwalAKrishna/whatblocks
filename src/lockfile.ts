import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  addRequest,
  type Dict,
  dict,
  LockfileError,
  type LockGraph,
  nodeEngineOf,
  stringMap,
} from "./graph.ts";
import { parseNpmLock, withoutAlias } from "./npm.ts";
import { addOverrides } from "./overrides.ts";
import { parsePnpmLock } from "./pnpm.ts";
import { YamlError } from "./yaml.ts";
import { parseYarnBerry, parseYarnClassic } from "./yarn.ts";

const LOCKFILES: Record<string, string[]> = {
  npm: ["npm-shrinkwrap.json", "package-lock.json"],
  pnpm: ["pnpm-lock.yaml"],
  yarn: ["yarn.lock"],
};

/** Finds the lockfile of the project in a folder. */
export async function findLockfile(cwd: string): Promise<string> {
  const names = new Set(await readdir(cwd));
  const present = Object.entries(LOCKFILES).flatMap(([manager, files]) => {
    const file = files.find((name) => names.has(name));
    return file ? [{ manager, file }] : [];
  });
  if (present.length === 1 && present[0])
    return path.join(cwd, present[0].file);
  if (present.length === 0) {
    const bun = [...names].find((name) => /^bun\.lockb?$/.test(name));
    throw new LockfileError(
      bun
        ? `${bun} is not supported; whatblocks reads npm, pnpm and yarn lockfiles`
        : `no package-lock.json, pnpm-lock.yaml or yarn.lock in ${cwd} (use --lockfile)`,
    );
  }
  const manifest = await readManifest(cwd);
  const manager = /^(npm|pnpm|yarn)@/.exec(
    String(manifest?.packageManager ?? ""),
  )?.[1];
  const chosen = present.find((item) => item.manager === manager);
  if (chosen) return path.join(cwd, chosen.file);
  const list = present.map((item) => item.file).join(" and ");
  throw new LockfileError(`found ${list}; choose one with --lockfile`);
}

export function parseLockfile(text: string): LockGraph {
  // npm writes this number without quotes. pnpm's opt-in "v13" format is JSON with trailing commas.
  const next = /^\s*"lockfileVersion": "(\d+)/m.exec(text)?.[1];
  if (next) {
    throw new LockfileError(
      `pnpm lockfile version ${next} is not supported; versions 5.3 to 9 are (pnpm setting lockfile.format)`,
    );
  }
  try {
    if (/^\s*\{/.test(text)) return parseNpmLock(text);
    if (/^lockfileVersion:/m.test(text)) return parsePnpmLock(text);
    if (/^__metadata:/m.test(text)) return parseYarnBerry(text);
    if (/^# yarn lockfile v1/m.test(text)) return parseYarnClassic(text);
  } catch (error) {
    if (error instanceof YamlError) {
      throw new LockfileError(`cannot read the lockfile: ${error.message}`);
    }
    throw error;
  }
  throw new LockfileError("the file is not an npm, pnpm or yarn lockfile");
}

/**
 * Completes the graph from the project's package.json files. npm v1 and yarn 1 lockfiles do not say which dependencies
 * are direct; pnpm and yarn lockfiles do not record every range the project's own packages declare. Overrides are
 * only written in package.json, except for pnpm.
 */
export async function addProjectManifests(
  graph: LockGraph,
  root: string,
): Promise<void> {
  const manifest = await readManifest(root);
  if (manifest) addOverrides(graph, manifest);
  if (graph.kind === "npm" && !graph.findDirect) return;
  if (graph.findDirect && manifest) {
    const folders = [
      ".",
      ...(await expandWorkspaces(root, manifest.workspaces)),
    ];
    graph.workspaces = folders.map((folder) => ({
      name: folder,
      path: folder,
      peers: {},
      nodeEngine: null,
    }));
  }
  for (const workspace of graph.workspaces) {
    const own = await readManifest(path.join(root, workspace.path));
    if (!own) continue;
    if (typeof own.name === "string") workspace.name = own.name;
    workspace.peers = stringMap(own.peerDependencies);
    workspace.nodeEngine = nodeEngineOf(own.engines);
    if (graph.findDirect) addDirect(graph, workspace.path, own);
  }
  graph.workspaces = graph.workspaces.filter(
    (item) => Object.keys(item.peers).length > 0 || item.nodeEngine !== null,
  );
}

function addDirect(graph: LockGraph, folder: string, manifest: Dict): void {
  const requests = {
    ...stringMap(manifest.devDependencies),
    ...stringMap(manifest.dependencies),
    ...stringMap(manifest.optionalDependencies),
  };
  for (const [name, written] of Object.entries(requests)) {
    const target = graph.findDirect?.(name, written);
    if (target)
      addRequest(target, name, {
        parent: folder,
        direct: true,
        range: withoutAlias(written),
      });
  }
}

async function readManifest(folder: string): Promise<Dict | undefined> {
  try {
    const text = await readFile(path.join(folder, "package.json"), "utf8");
    return dict(JSON.parse(text.replace(/^\uFEFF/, "")));
  } catch {
    // The report is still correct without it, only less precise about direct dependencies.
    return undefined;
  }
}

/** Folders matched by the "workspaces" globs of yarn 1. */
async function expandWorkspaces(
  root: string,
  field: unknown,
): Promise<string[]> {
  const list = Array.isArray(field) ? field : dict(field).packages;
  if (!Array.isArray(list)) return [];
  const patterns = list.filter(
    (item): item is string => typeof item === "string",
  );
  const expand = async (pattern: string): Promise<string[]> =>
    matchFolders(
      root,
      "",
      pattern.split("/").filter((part) => part !== "" && part !== "."),
    );
  const found = new Set<string>();
  for (const pattern of patterns) {
    const excluded = pattern.startsWith("!");
    for (const folder of await expand(excluded ? pattern.slice(1) : pattern)) {
      if (excluded) found.delete(folder);
      else found.add(folder);
    }
  }
  return [...found].sort();
}

async function matchFolders(
  root: string,
  base: string,
  parts: string[],
): Promise<string[]> {
  const [part, ...rest] = parts;
  if (part === undefined) return base === "" ? [] : [base];
  if (part === "..") return [];
  if (!part.includes("*"))
    return matchFolders(root, path.posix.join(base, part), rest);
  const children = await readdir(path.join(root, base), {
    withFileTypes: true,
  }).catch(() => []);
  const names = children
    .filter(
      (child) =>
        child.isDirectory() && !/^(node_modules|\..*)$/.test(child.name),
    )
    .map((child) => child.name);
  const matched = part === "**" ? await matchFolders(root, base, rest) : [];
  const source = part
    .split("*")
    .map((text) => text.replace(/[\\^$.|?+()[\]{}]/g, "\\$&"));
  const pattern = new RegExp(`^${source.join(".*")}$`);
  for (const name of names) {
    if (!pattern.test(name)) continue;
    const next = path.posix.join(base, name);
    matched.push(
      ...(await matchFolders(root, next, part === "**" ? parts : rest)),
    );
  }
  return matched;
}
