import { parseArgs } from "node:util";
import { isPackageName } from "./registry.ts";

export interface Options {
  name: string;
  requested: string;
  lockfile: string | undefined;
  registry: string;
  cacheDir: string | undefined;
  offline: boolean;
  json: boolean;
  color: boolean | undefined;
}

export type Command =
  { kind: "help" } | { kind: "version" } | { kind: "run"; options: Options };

export class UsageError extends Error {}

export const HELP = `Usage: whatblocks <package>[@<version|range|tag>] [flags]

Lists the installed packages whose peer range rejects that version, and the lowest
release of each that accepts it. "node@24" checks engines.node instead.

  whatblocks react@19
  whatblocks eslint@10 --lockfile web/pnpm-lock.yaml
  whatblocks node@24 --json

Flags:
  --lockfile <file>   lockfile to read, "-" for stdin (default: the one in this folder)
  --registry <url>    registry to query (default: npm_config_registry, then npmjs.org)
  --cache-dir <dir>   where registry metadata is kept
  --offline           use only the cache
  --json              print the JSON report
  --no-color          disable colour
  -h, --help          show this help
  -v, --version       show the version

Exit codes: 0 nothing blocks, 1 blockers found, 2 usage or runtime error,
3 no blocker found but some packages could not be checked.
`;

export function parseCommand(argv: string[], env: NodeJS.ProcessEnv): Command {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const { values, positionals } = parsed;
  if (values.help) return { kind: "help" };
  if (values.version) return { kind: "version" };

  const [spec, extra] = positionals;
  if (spec === undefined)
    throw new UsageError("name the package to upgrade, for example react@19");
  if (extra !== undefined)
    throw new UsageError(`one package at a time; unexpected "${extra}"`);
  const at = spec.indexOf("@", 1);
  const name = at === -1 ? spec : spec.slice(0, at);
  const requested = at === -1 ? "" : spec.slice(at + 1).trim();
  if (!isPackageName(name))
    throw new UsageError(`"${name}" is not a package name`);
  if (at !== -1 && requested === "")
    throw new UsageError(`"${spec}" has no version after the "@"`);

  return {
    kind: "run",
    options: {
      name,
      requested,
      lockfile: values.lockfile,
      registry:
        values.registry ??
        (env.npm_config_registry || "https://registry.npmjs.org"),
      cacheDir: values["cache-dir"],
      offline: values.offline,
      json: values.json,
      color:
        values["no-color"] || env.NO_COLOR
          ? false
          : env.FORCE_COLOR === "1" || undefined,
    },
  };
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      lockfile: { type: "string" },
      registry: { type: "string" },
      "cache-dir": { type: "string" },
      offline: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      "no-color": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });
}
