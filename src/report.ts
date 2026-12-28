import { styleText } from "node:util";
import type { Analysis, Blocker, OverrideInfo } from "./analyze.ts";

export interface LockInfo {
  kind: string;
  path: string;
  packages: number;
}

const MAX_RANGE = 26;
const MAX_NAMES = 6;

export function jsonReport(
  analysis: Analysis,
  lockfile: LockInfo,
  registry: string,
): string {
  const {
    target,
    installed,
    aliased,
    declaring,
    accepting,
    blockers,
    overridden,
    heldBackBy,
    workspace,
    unchecked,
  } = analysis;
  const count = (status: Blocker["status"]): number =>
    blockers.filter((item) => item.status === status).length;
  const report = {
    version: 1,
    target: {
      name: target.name,
      requested: target.requested,
      version: target.version,
      kind: target.kind,
      installed,
      aliased,
    },
    lockfile,
    registry,
    summary: {
      declaring,
      accepting,
      blocking: blockers.length,
      overridden: overridden.length,
      upgrade: count("upgrade"),
      none: count("none"),
      uncheckedUpgrade: count("unchecked"),
      workspace: workspace.length,
      unchecked: unchecked.length,
    },
    blockers,
    overridden,
    heldBackBy,
    workspace,
    unchecked,
  };
  return `${JSON.stringify(report, null, 2)}\n`;
}

type Style = Parameters<typeof styleText>[0];

export function textReport(
  analysis: Analysis,
  lockfile: LockInfo,
  color: boolean,
): string {
  const paint = (style: Style, text: string): string =>
    color ? styleText(style, text, { validateStream: false }) : text;
  const {
    target,
    installed,
    aliased,
    blockers,
    overridden,
    heldBackBy,
    workspace,
    unchecked,
  } = printable(analysis);
  const field = target.kind === "engine" ? "engines.node" : "a peer range";
  const lines: string[] = [];

  const present = [
    ...installed,
    ...aliased.map(
      ({ name, version }) => `${name}@${version} as ${target.name}`,
    ),
  ];
  const from =
    target.kind === "engine"
      ? ""
      : ` (installed: ${present.join(", ") || "not installed"})`;
  lines.push(`${paint("bold", `${target.name} ${target.version}`)}${from}`);
  lines.push(paint("dim", `${lockfile.path}: ${lockfile.packages} packages`));

  const everyBroken =
    blockers.length > 1 && blockers.every((item) => item.alreadyBroken);
  const note = (item: Blocker): string[] => {
    // An override of the target itself has a section of its own.
    const isSaid = item.override?.entry === heldBackBy?.entry;
    return notes(isSaid ? { ...item, override: null } : item, everyBroken);
  };
  const upgradable = blockers.filter((item) => item.status === "upgrade");
  if (upgradable.length > 0) {
    lines.push(
      "",
      paint(
        "yellow",
        `Blocked, a newer release accepts it (${upgradable.length})`,
      ),
    );
    lines.push(
      ...table(
        ["PACKAGE", "INSTALLED", "ACCEPTS", "UPGRADE TO", "HOW"],
        upgradable.map((item) => [
          item.name,
          item.version,
          shorten(item.range),
          item.upgrade?.lowest ?? "",
          how(item),
        ]),
        upgradable.map(note),
        paint,
      ),
    );
  }

  const stuck = blockers.filter((item) => item.status === "none");
  if (stuck.length > 0) {
    lines.push(
      "",
      paint("red", `Blocked, no release accepts it (${stuck.length})`),
    );
    lines.push(
      ...table(
        ["PACKAGE", "INSTALLED", "ACCEPTS", "NEWEST", "PULLED IN BY"],
        stuck.map((item) => [
          item.name,
          item.version,
          shorten(item.range),
          item.newest ?? "-",
          parents(item),
        ]),
        stuck.map(note),
        paint,
      ),
    );
  }

  const unknown = blockers.filter((item) => item.status === "unchecked");
  if (unknown.length > 0) {
    lines.push(
      "",
      paint(
        "red",
        `Blocked, releases could not be checked (${unknown.length})`,
      ),
    );
    lines.push(
      ...table(
        ["PACKAGE", "INSTALLED", "ACCEPTS", "REASON"],
        unknown.map((item) => [
          item.name,
          item.version,
          shorten(item.range),
          item.reason ?? "",
        ]),
        unknown.map(note),
        paint,
      ),
    );
  }

  if (heldBackBy) {
    lines.push(
      "",
      paint("red", "Your own override keeps it at another version"),
      `  ${describe(heldBackBy)}`,
    );
  }

  if (overridden.length > 0) {
    lines.push(
      "",
      paint(
        "green",
        `Rejects it, but overridden by your project (${overridden.length})`,
      ),
    );
    lines.push(
      ...table(
        ["PACKAGE", "INSTALLED", "ACCEPTS", "OVERRIDE"],
        overridden.map((item) => [
          item.name,
          item.version,
          shorten(item.range),
          describe(item.override),
        ]),
        overridden.map((item) => (item.optional ? ["optional peer"] : [])),
        paint,
      ),
    );
  }

  if (workspace.length > 0) {
    lines.push(
      "",
      paint("yellow", `Your own packages that declare ${field} without it`),
    );
    for (const own of workspace)
      lines.push(`  ${own.name}  ${own.range}  (${own.path})`);
  }

  if (unchecked.length > 0) {
    lines.push("", paint("yellow", `Not checked (${unchecked.length})`));
    const byReason = Map.groupBy(unchecked, (item) => item.reason);
    for (const [reason, items] of byReason) {
      const names = items
        .slice(0, MAX_NAMES)
        .map((item) => `${item.name}@${item.version}`);
      const more =
        items.length > MAX_NAMES ? ` +${items.length - MAX_NAMES} more` : "";
      lines.push(`  ${reason}: ${names.join(", ")}${more}`);
    }
  }

  // Said once instead of on every row when the project already runs with these conflicts.
  if (everyBroken) {
    lines.push(
      "",
      paint("dim", "All of them already reject the installed version."),
    );
  }

  lines.push("", summary(analysis, field, paint));
  return `${lines.join("\n")}\n`;
}

function summary(
  analysis: Analysis,
  field: string,
  paint: (style: Style, text: string) => string,
): string {
  const {
    declaring,
    accepting,
    blockers,
    overridden,
    heldBackBy,
    unchecked,
    target,
  } = analysis;
  if (declaring === 0 && unchecked.length === 0 && !heldBackBy) {
    const what =
      target.kind === "engine"
        ? "engines.node"
        : `a peer range for ${target.name}`;
    return paint(
      "green",
      `No installed package declares ${what}, so none blocks it.`,
    );
  }
  const counted = `${accepting} of ${declaring} packages that declare ${field} accept it${
    overridden.length > 0 ? `, ${overridden.length} overridden` : ""
  }`;
  if (blockers.length > 0) {
    return `${paint("red", `${blockers.length} ${blockers.length === 1 ? "blocker" : "blockers"}`)}, ${counted}`;
  }
  if (heldBackBy)
    return paint("red", `Only your override blocks it: ${counted}`);
  if (unchecked.length > 0) {
    return paint(
      "yellow",
      `No blocker found, but ${unchecked.length} not checked; ${counted}`,
    );
  }
  return paint("green", `Nothing blocks it: ${counted}`);
}

function describe({ entry, value }: OverrideInfo): string {
  return `"${entry}": "${value}"`;
}

function parents(item: Blocker): string {
  return item.direct ? "package.json" : ancestors(item);
}

function ancestors(item: Blocker): string {
  const [first, ...rest] = item.via;
  if (first === undefined) return "-";
  return rest.length > 0 ? `${first} +${rest.length} more` : first;
}

function how(item: Blocker): string {
  const { inRange } = item.upgrade ?? {};
  if (inRange) return "refresh the lockfile";
  if (item.pinnedBy) return `change the override ${describe(item.pinnedBy)}`;
  if (item.direct) {
    const also = item.via.length > 0 ? `, also via ${ancestors(item)}` : "";
    return `${inRange === false ? "edit" : "see"} package.json${also}`;
  }
  if (item.via.length === 0) return "-";
  return `${inRange === false ? "needs a newer parent, " : ""}via ${ancestors(item)}`;
}

function notes(item: Blocker, everyBroken: boolean): string[] {
  const list: string[] = [];
  if (item.alreadyBroken && !everyBroken)
    list.push("already rejects the installed version");
  if (item.aliases.length > 0)
    list.push(`installed as ${item.aliases.join(", ")}`);
  if (item.override)
    list.push(`the override ${describe(item.override)} rejects it too`);
  if (item.optional) list.push("optional peer");
  if (item.droppedBy.length > 0) {
    list.push(`goes away with ${item.droppedBy.join(", ")}`);
  }
  if (item.acceptedTarget) list.push(`accepts ${item.acceptedTarget}`);
  if (item.upgrade && item.upgrade.range === null)
    list.push("the newer release declares no range");
  if (item.status === "none") {
    if (item.prerelease) list.push(`prerelease ${item.prerelease} accepts it`);
    if (item.deprecated)
      list.push(`deprecated release ${item.deprecated} accepts it`);
  }
  return list;
}

function table(
  header: string[],
  rows: string[][],
  extra: string[][],
  paint: (style: Style, text: string) => string,
): string[] {
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column]?.length ?? 0)),
  );
  const format = (cells: string[]): string[] =>
    cells.map((cell, column) =>
      column === cells.length - 1 ? cell : cell.padEnd(widths[column] ?? 0),
    );
  const lines = [`  ${paint("dim", format(header).join("  "))}`];
  rows.forEach((row, index) => {
    const [name = "", ...rest] = format(row);
    lines.push(`  ${paint("bold", name)}  ${rest.join("  ")}`);
    const note = extra[index] ?? [];
    if (note.length > 0) lines.push(paint("dim", `    ${note.join("; ")}`));
  });
  return lines;
}

/** Keeps the end of a long range, which is where the newest accepted major is. */
function shorten(range: string): string {
  if (range === "") return "*";
  if (range.length <= MAX_RANGE) return range;
  const parts = range.split("||").map((part) => part.trim());
  let text = parts.pop() ?? "";
  if (text.length > MAX_RANGE - 4) return `${range.slice(0, MAX_RANGE - 3)}...`;
  for (let part = parts.pop(); part !== undefined; part = parts.pop()) {
    if (part.length + text.length + 8 > MAX_RANGE) break;
    text = `${part} || ${text}`;
  }
  return `... ${text}`;
}

/** Lockfile and registry text must not be able to drive the terminal. */
function printable<T>(data: T): T {
  return JSON.parse(JSON.stringify(data), (_key, value) =>
    typeof value === "string" ? value.replace(/\p{Cc}/gu, "") : value,
  ) as T;
}
