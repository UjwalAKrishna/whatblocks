#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";
import { text } from "node:stream/consumers";
import { analyze, resolveTarget, TargetError } from "./analyze.ts";
import { HELP, type Options, parseCommand, UsageError } from "./args.ts";
import { LockfileError } from "./graph.ts";
import {
  addProjectManifests,
  findLockfile,
  parseLockfile,
} from "./lockfile.ts";
import { defaultCacheDir, Registry, RegistryUrlError } from "./registry.ts";
import { jsonReport, textReport } from "./report.ts";

async function main(argv: string[]): Promise<number> {
  const command = parseCommand(argv, process.env);
  if (command.kind === "help") {
    process.stdout.write(HELP);
    return 0;
  }
  if (command.kind === "version") {
    const manifest = await readFile(
      new URL("../package.json", import.meta.url),
      "utf8",
    );
    process.stdout.write(
      `${(JSON.parse(manifest) as { version: string }).version}\n`,
    );
    return 0;
  }
  return run(command.options);
}

async function run(options: Options): Promise<number> {
  const registry = new Registry({
    url: options.registry,
    cacheDir: path.resolve(options.cacheDir ?? defaultCacheDir()),
    offline: options.offline,
  });
  const fromStdin = options.lockfile === "-";
  const file = fromStdin
    ? "stdin"
    : path.resolve(options.lockfile ?? (await findLockfile(process.cwd())));
  const source = fromStdin
    ? await text(process.stdin)
    : await readLockfile(file);
  const graph = parseLockfile(source);
  if (!fromStdin) await addProjectManifests(graph, path.dirname(file));

  const target = await resolveTarget(options.name, options.requested, registry);
  const progress = process.stderr.isTTY && !options.json;
  const analysis = await analyze(graph, target, registry, (done, total) => {
    if (progress && (done % 25 === 0 || done === total)) {
      process.stderr.write(
        done === total ? "\r\x1b[K" : `\rreading manifests ${done}/${total}`,
      );
    }
  });

  const shown = fromStdin ? file : path.relative(process.cwd(), file) || file;
  const info = {
    kind: graph.kind,
    path: shown.split(path.sep).join("/"),
    packages: graph.packages.size,
  };
  const color = options.color ?? process.stdout.isTTY === true;
  process.stdout.write(
    options.json
      ? jsonReport(analysis, info, registry.url)
      : textReport(analysis, info, color),
  );
  if (
    analysis.blockers.length > 0 ||
    analysis.workspace.length > 0 ||
    analysis.heldBackBy
  )
    return 1;
  return analysis.unchecked.length > 0 ? 3 : 0;
}

async function readLockfile(file: string): Promise<string> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    throw new LockfileError(
      `cannot read ${file}: ${(error as NodeJS.ErrnoException).code}`,
    );
  }
}

process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  // The reader went away, for example "whatblocks react | head".
  if (error.code === "EPIPE") process.exit(process.exitCode ?? 0);
  throw error;
});

const EXPECTED = [UsageError, LockfileError, TargetError, RegistryUrlError];

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    const expected = EXPECTED.some((type) => error instanceof type);
    const message = expected
      ? (error as Error).message.replace(/\p{Cc}/gu, "")
      : ((error as Error).stack ?? String(error));
    process.stderr.write(`whatblocks: ${message}\n`);
    if (error instanceof UsageError)
      process.stderr.write(`Run "whatblocks --help" for usage.\n`);
    process.exitCode = 2;
  },
);
