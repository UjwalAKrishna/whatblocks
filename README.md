<img src="assets/logo.svg" alt="" width="240">

# whatblocks

Lists the installed packages whose peer or engine ranges block a major upgrade, the lowest release of each that unblocks it, and the ones that have none.

[![CI](https://img.shields.io/github/actions/workflow/status/UjwalAKrishna/whatblocks/ci.yml?branch=main&label=CI)](https://github.com/UjwalAKrishna/whatblocks/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/whatblocks)](https://www.npmjs.com/package/whatblocks)
[![licence: MIT](https://img.shields.io/badge/licence-MIT-green)](LICENSE)

```sh
npx whatblocks react@19
```

[![whatblocks listing eight blockers that have a compatible release and four that do not](assets/demo.gif)](assets/demo.mp4)

## Quick start

Needs Node.js 22 or later. In a project with a `package-lock.json`, `pnpm-lock.yaml` or `yarn.lock`:

```sh
npx whatblocks react@19
npx whatblocks eslint@10
npx whatblocks node@24      # checks engines.node instead of peers
```

Nothing is installed and no file in your project is changed. To try it on the sample project in this repository:

```sh
git clone https://github.com/UjwalAKrishna/whatblocks.git
cd whatblocks
npm ci
npm run build
cd examples/shop
node ../../dist/cli.js react@19
```

Output on 2026-12-28 (newer releases may change it):

```text
react 19.3.1 (installed: 18.3.1)
package-lock.json: 176 packages

Blocked, a newer release accepts it (8)
  PACKAGE                 INSTALLED  ACCEPTS                 UPGRADE TO  HOW
  @headlessui/react       1.7.19     ^16 || ^17 || ^18       2.2.0       edit package.json
  @testing-library/react  14.3.1     ^18.0.0                 16.1.0      edit package.json
  react-datepicker        4.25.0     ^16.9.0 || ^17 || ^18   7.6.0       edit package.json
  react-dom               18.3.1     ^18.3.1                 19.0.0      edit package.json
  react-helmet-async      1.3.0      ... ^17.0.0 || ^18.0.0  3.0.0       edit package.json
  react-hook-form         7.45.4     ^16.8.0 || ^17 || ^18   7.52.0      edit package.json
  react-select            5.7.7      ... ^17.0.0 || ^18.0.0  5.9.0       edit package.json
  react-redux             7.2.9      ^16.8.3 || ^17 || ^18   9.2.0       needs a newer parent, via react-beautiful-dnd

Blocked, no release accepts it (4)
  PACKAGE               INSTALLED  ACCEPTS                 NEWEST  PULLED IN BY
  react-beautiful-dnd   13.1.1     ... ^17.0.0 || ^18.0.0  13.1.1  package.json
  react-onclickoutside  6.13.2     ... ^17.x || ^18.x      6.13.2  react-datepicker
    goes away with react-datepicker@7.6.0
  react-popper          2.3.0      ^16.8.0 || ^17 || ^18   2.3.0   react-datepicker
    goes away with react-datepicker@7.6.0
  use-memo-one          1.1.3      ... ^17.0.0 || ^18.0.0  1.1.3   react-beautiful-dnd

12 blockers, 5 of 17 packages that declare a peer range accept it
```

## Reading the report

`react@19` is resolved to one published version: the `latest` tag if it matches, otherwise the highest stable match. A package blocks when its range does not include that version.

| Column or note | Meaning |
| :-- | :-- |
| `UPGRADE TO` | Lowest stable, non-deprecated release above the installed one whose range includes the target |
| `edit package.json` | The range in your `package.json` does not admit a compatible release yet |
| `refresh the lockfile` | Every range that asks for the package already admits one, so an update is enough |
| `needs a newer parent, via X` | A package you do not control pins it. X is the direct dependency that brings it in. |
| `installed: P@N as X` | Another package P is installed under the name of the target, through an `npm:` alias. Peer ranges are compared with the version of P. |
| `installed as X` | The package is installed under the alias X |
| `Rejects it, but overridden by your project` | The range rejects the target, and an override in your project replaces that range with one that does not. Not a blocker. |
| `change the override ...` | An override decides which version of the package you get, so that is the line to edit |
| `the override ... rejects it too` | You already override this range, but not with one that admits the target |
| `Your own override keeps it at another version` | An override of the target itself. The exit code is 1, even without a blocker. |
| `goes away with X@N` | The suggested upgrade of every parent no longer depends on this package |
| `already rejects the installed version` | This conflict exists today; the upgrade does not cause it |
| `accepts 19.1.0` | The package pins another version of the major you asked for. Try that one. |
| `prerelease`, `deprecated release` | Only such a release is compatible, so it is not offered as an upgrade |
| `Not checked` | No answer was possible, with the reason |

## Usage

```text
whatblocks <package>[@<version|range|tag>] [flags]
```

| Flag | Meaning |
| :-- | :-- |
| `--lockfile <file>` | Lockfile to read, `-` for stdin. Default: the one in the current folder. With several, `packageManager` in `package.json` decides. |
| `--registry <url>` | Registry to query. Default: `npm_config_registry` from the environment, then `https://registry.npmjs.org`. |
| `--cache-dir <dir>` | Where registry metadata is kept. Default: the user cache folder. |
| `--offline` | Use only the cache. What is missing there is reported as not checked. |
| `--json` | Print the JSON report and nothing else |
| `--no-color` | Disable colour. `NO_COLOR` does the same and wins over `FORCE_COLOR=1`. |
| `-h`, `--help` | Show help |
| `-v`, `--version` | Show the version |

| Exit code | Meaning |
| :-- | :-- |
| `0` | Nothing blocks |
| `1` | At least one blocker, or one of your own packages or overrides does not allow the target |
| `2` | Usage or runtime error, with a message on stderr |
| `3` | No blocker found, but some packages could not be checked |

### JSON output

```sh
npx whatblocks react@19 --json | jq -r '.blockers[] | select(.status == "none") | .name'
```

One object: `version` (1), `target`, `lockfile`, `registry`, `summary`, `blockers`, `overridden`, `heldBackBy`, `workspace` and `unchecked`. A blocker:

```json
{
  "name": "react-datepicker",
  "version": "4.25.0",
  "aliases": [],
  "range": "^16.9.0 || ^17 || ^18",
  "optional": false,
  "alreadyBroken": false,
  "acceptedTarget": null,
  "override": null,
  "pinnedBy": null,
  "direct": true,
  "via": [],
  "droppedBy": [],
  "status": "upgrade",
  "upgrade": {
    "lowest": "7.6.0",
    "highest": "9.1.0",
    "range": "^16.9.0 || ^17 || ^18 || ^19 || ^19.0.0-rc",
    "inRange": false
  },
  "newest": "9.1.0",
  "prerelease": null,
  "deprecated": null,
  "reason": null
}
```

`target.installed` lists the installed versions of the target, and `target.aliased` the packages (`name`, `version`) installed under its name. An override is an object such as `{ "entry": "widget > react", "value": "^19" }`: `override` replaces the range but rejects the target too, `pinnedBy` decides the version of the blocker, and `heldBackBy` is an override of the target itself. `overridden` has `name`, `version`, `range`, `optional` and `override`. `status` is `upgrade`, `none` or `unchecked`. `upgrade.range` is `null` when the release no longer declares the peer. `upgrade.inRange` is `null` when a range could not be found. `direct` is `null` when the lockfile does not say and no `package.json` was read.

## Lockfiles

| Lockfile | Versions | Ranges come from |
| :-- | :-- | :-- |
| `package-lock.json`, `npm-shrinkwrap.json` | 2, 3 | the lockfile |
| `package-lock.json`, `npm-shrinkwrap.json` | 1 | the registry, one request per package |
| `pnpm-lock.yaml` | 5.3 to 9 | the lockfile |
| `yarn.lock` | yarn 2 and later | the lockfile for peers, the registry for `node@...` |
| `yarn.lock` | yarn 1 | the registry, one request per package |

The first run on a large yarn 1 project therefore takes longer. Metadata of exact versions is cached and not requested again.

## Overrides

Ranges that your project already replaces are not counted as blockers. The entries come from the `package.json` next to the lockfile:

| Package manager | Field | What it does to a peer range |
| :-- | :-- | :-- |
| npm | `overrides`, nested to any depth, with `.`, versions and `$name` | Replaces it, for the package named and everything below it |
| pnpm | `pnpm.overrides`, and the copy in `pnpm-lock.yaml`, which includes those from `pnpm-workspace.yaml` | Replaces it, for the package named |
| yarn | `resolutions` | Only an entry for every copy of the target counts, such as `"react": "19.2.0"`. Yarn installs that version; yarn 4 still prints a warning about the peer. An entry such as `"widget/react"` does not reach a peer, so `widget` stays a blocker. |

npm and yarn keep the original range in the lockfile, pnpm keeps the replaced one. For pnpm the original is therefore requested from the registry, one request per package concerned. When it cannot be fetched, the range in the lockfile is used.

An npm override below a package covers a copy only if every way to it leads through that package. If one copy is outside, the package stays a blocker.

## Checked against real projects

On 2026-12-28 the reports for eleven open source lockfiles were compared with a separate script that reads the lockfiles with other parsers and asks the registry itself. The script used the same `semver` package, so it checks the reading of files and the search for releases, not range semantics.

| Project | Lockfile | Targets compared |
| :-- | :-- | :-- |
| n8n | pnpm 9 | react@19, eslint@10, typescript@7, node@14 |
| Excalidraw | pnpm 9 | react@19, eslint@10, typescript@7, node@14 |
| Bluesky social-app | pnpm 9 | react@19, eslint@10, typescript@7 |
| Dify | pnpm 9 | react@19, eslint@10, typescript@7, node@14 |
| Gutenberg | npm 3 | react@19, eslint@10, typescript@7 |
| Jitsi Meet | npm 3 | react@19, eslint@10, typescript@7, node@14 |
| Superset frontend | npm 3 | react@19, eslint@10, typescript@7 |
| Rocket.Chat | yarn 4 | react@19, eslint@10, typescript@7 |
| Mastodon | yarn 4 | react@19, eslint@10, typescript@7 |
| Outline | yarn 4 | react@19, eslint@10, typescript@7 |
| React | yarn 1 | react@19, eslint@10, node@20 |

Blockers and the lowest and highest compatible releases matched in every row. What the comparison and a look at the reports also showed:

- **Failed:** the pnpm repository itself uses pnpm's opt-in `v13` lockfile format. whatblocks refuses it with a message.
- **Fixed since:** Gutenberg overrides the `eslint` peer of three plugins in `package.json`. whatblocks used to list them as blockers of `eslint@10`. It now reports them as overridden and exits 0.
- **Fixed since:** n8n overrides `zod` for the whole project, and pnpm writes the replaced range to the lockfile. For `zod@3` whatblocks used to list 30 blockers. It now reads what the packages themselves declare, lists one, and names the override.
- **Fixed since:** Dify installs another package under the name `vite`. whatblocks used to report `vite` as not installed. It now prints `installed: @voidzero-dev/vite-plus-core@8.4.4001 as vite`.
- **Correct but easy to misread:** for `emoji-mart` 3 in Rocket.Chat it suggests 5.0.0, which declares no React range because it is a different kind of package. The note "the newer release declares no range" is the hint to read its changelog.

On the sample project above, applying the suggested upgrades and removing `react-beautiful-dnd` gave a tree that `npm install` resolved without a conflict. Before that, installing with React 19 and no lockfile failed with `ERESOLVE`.

## Limits

- It compares declared ranges. `>=16` says yes to React 19 whether or not the package works with it, and a package that uses React without declaring a peer is not seen.
- `UPGRADE TO` is the lowest release that accepts the target. It may be a major upgrade with breaking changes, and its own new peers are not checked. Run whatblocks again after upgrading.
- `react-dom` and similar packages must match the version of their partner exactly at run time. Their ranges do not say so.
- `peerDependencyRules` and `packageExtensions` are not read from your configuration. With `--lockfile -` there is no `package.json` to read overrides from.
- `.npmrc` and registry credentials are not read. Private packages are listed as not checked. A package that your lockfile resolved from another host is never looked up by name on the configured registry.
- bun and deno lockfiles, and engines other than Node.js, are not supported.

## What it sends

Anonymous `GET` requests for package metadata to the configured registry, with the user agent `whatblocks`: the target, the blockers and, where the table above says so, every installed package. There is no telemetry.

## Development

TypeScript compiled to ESM. One runtime dependency, [`semver`](https://github.com/npm/node-semver), because npm itself reads ranges with it. See [CONTRIBUTING.md](CONTRIBUTING.md), [SPEC.md](SPEC.md) and the [code of conduct](CODE_OF_CONDUCT.md). Security reports: [SECURITY.md](SECURITY.md).

The site in `website/` is static, with no build step. `wrangler.toml` configures the Cloudflare Pages project. Static files are cached for 30 days; when you change one, raise its `?v=` number.

## Licence

[MIT](LICENSE)
