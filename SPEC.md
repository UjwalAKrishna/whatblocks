# whatblocks: product specification

## 1. Problem and scope
You want to move a project to React 19, ESLint 10 or Node 24. The package manager stops at the first peer conflict, or
prints a wall of them, and does not say which conflicts are already solved by a newer release and which are not.

`whatblocks react@19` reads the lockfile and the registry and answers one question: **which installed packages declare a
peer or engine range that rejects this version, what is the lowest release of each that accepts it, and which have none.**

Out of scope: changing any file, installing anything, solving the whole dependency tree, codemods, checking that a
package really works with the target, bun and deno lockfiles, registry credentials, engines other than Node.

## 2. Stack
- TypeScript compiled with `tsc` to ESM in `dist/`. Node `>=22`.
- One runtime dependency: `semver`. Peer ranges must be read exactly as npm, pnpm and yarn read them, and all three use
  this package. It has no dependencies of its own. A second implementation could only add disagreements.
- Dev dependencies: `typescript`, `@types/node`, `@types/semver`, `@biomejs/biome`, and `yaml`, which is used only in tests
  to check the in-repo YAML reader against a complete one.
- Tests: `node:test` on the TypeScript sources through Node's type stripping.

## 3. CLI contract
`whatblocks <package>[@<version|range|tag>] [flags]`

The target is resolved to one published version: the `latest` tag if it satisfies the range, otherwise the highest
stable match. `node@24` is special: it checks `engines.node`, using the version list of the `node` package on npm.

| Flag | Meaning |
| :-- | :-- |
| `--lockfile <file>` | Lockfile to read. `-` reads stdin. Default: the only lockfile in the current directory, or the one `packageManager` in `package.json` selects. |
| `--registry <url>` | Registry to query. Default `npm_config_registry` from the environment, then `https://registry.npmjs.org`. |
| `--cache-dir <dir>` | Where registry metadata is kept. Default: the user cache directory. |
| `--offline` | Use only the cache. What is not cached is reported as unchecked. |
| `--json` | Print the JSON report to stdout, nothing else. |
| `--no-color` | Disable colour. `NO_COLOR` and `FORCE_COLOR=1` are honoured; `NO_COLOR` wins. |
| `-h, --help`, `-v, --version` | Usual meaning. |

Exit codes: `0` nothing blocks, `1` at least one blocker, or an own package or override that does not allow the target, `2` usage or runtime error, `3` no blocker found but something
could not be checked, so "nothing blocks" would be a guess.

### Lockfiles
- npm: `package-lock.json` and `npm-shrinkwrap.json`, versions 1, 2 and 3.
- pnpm: `pnpm-lock.yaml`, versions 5.3 to 9. pnpm 11 and later put a second document in the file; the last one is read.
- yarn: `yarn.lock` from yarn 1 and from yarn 2 and later.

The format is detected from the content. Where a lockfile does not record peers or engines (npm v1, yarn 1; engines in
yarn 2 and later), the manifest of each locked version is fetched from the registry.

### Rules
- A package blocks when its range for the target does not include the resolved version. Ranges are evaluated with
  `semver.satisfies` in loose mode, without `includePrerelease`, as npm does.
- An optional peer blocks as well, because npm rejects an installed optional peer outside its range. It is marked.
- A blocker that already rejects every installed version of the target is marked: that conflict exists today.
- A compatible release is a stable, non-deprecated version above the installed one whose range includes the target, or
  that no longer declares one. The lowest and the highest are reported. Only-prerelease and only-deprecated cases are
  named but do not count as a compatible release.
- For each fix the report says whether every range that pulled the blocker in already admits a compatible release
  (refresh the lockfile), or a `package.json` or a parent package has to move first.
- A transitive blocker is marked when the suggested upgrade of every parent no longer depends on it.
- A package installed through an `npm:` alias is reported under its real name, with the alias beside it. When the alias is the name
  of the target, the package is listed as what is installed there, and its version decides whether a conflict exists today.
- Overrides are read from `overrides` (npm), `pnpm.overrides` and the `overrides` of `pnpm-lock.yaml` (pnpm), and `resolutions` (yarn).
  A package whose range rejects the target is listed as overridden, not as a blocker, when an override of that range admits it. An
  override that rejects the target as well is named on the blocker. An override that decides the version of a blocker is named as the
  line to change. In yarn only a resolution for every copy of the target counts for peers.
- An override of the target itself that does not admit the version is reported and makes the exit code 1.
- Packages are linked to the direct dependencies that bring them in.
- Workspace packages in the lockfile that declare a rejecting range themselves are listed separately.
- A package that the lockfile resolved from another host is never looked up by name in the configured registry. It is unchecked.

### JSON output
One object, `version: 1`: `target`, `lockfile`, `summary`, `blockers`, `overridden`, `heldBackBy`, `workspace`, `unchecked`. Documented in the README.

## 4. Network
Anonymous `GET` requests for package metadata to the configured registry, with a generic user agent. At most 16 at a
time, 20 s timeout, two retries on 429, 5xx and network errors. Cached packuments are reused for one hour and then
revalidated with their ETag. Manifests of exact versions are immutable and are kept.

## 5. Folder structure
```
src/cli.ts         wiring, exit codes (bin entry)
src/args.ts        argument parsing
src/lockfile.ts    lockfile discovery and format detection
src/npm.ts, pnpm.ts, yarn.ts   parsers, text in, install graph out
src/yaml.ts        reader for the YAML subset the lockfiles use
src/graph.ts       shared graph model
src/registry.ts    registry client and disk cache
src/overrides.ts   overrides and resolutions, and which packages they cover
src/analyze.ts     target resolution, blockers, fixes
src/report.ts      text and JSON rendering
test/              unit tests, fake registry, CLI tests, separate live test
examples/shop/     sample project used by the docs and the demo
website/, scripts/demo/, assets/, MARKETING/
```

## 6. Test plan
- Parsers against small lockfiles for every supported version, including aliases, workspaces, links, patches and git sources.
- Overrides against one small project per package manager and the case of Gutenberg.
- The YAML reader against `yaml` on the same files, and on real lockfiles locally.
- Registry client and CLI against a fake registry on fixed ports 19080-19099: retries, timeouts, 404, bad JSON, ETag,
  offline, corrupt cache.
- `npm run test:live` queries the public registry. It is not part of `npm test`.

## 7. Release and site
npm package `whatblocks` from `release.yml` on `v*` tags with provenance. Static site in `website/` for Cloudflare Pages
project `whatblocks`.

## 8. Left out of the first version
Bun and deno lockfiles; pnpm's opt-in v13 lockfile format, which is refused with a message; `.npmrc` and credentials; `peerDependencyRules` and `packageExtensions`; checking the
peers of the suggested release; npm, pnpm and yarn as engines; opening pull requests.
