# Changelog

All notable changes to this project are documented here. The format follows Keep a Changelog and the project uses Semantic Versioning.

## [1.0.0] - 2026-12-29

Initial release.

### Added

- report installed packages whose peer range rejects a target version, with the lowest and highest compatible release
- check `engines.node` with `node@<version>`
- read npm lockfiles 1 to 3, pnpm lockfiles 5.3 to 9, yarn 1, and yarn 2 and later
- read `overrides`, `pnpm.overrides` and `resolutions`, and list what they settle apart from the blockers
- report `npm:` aliases under the real package, also when the alias is the name of the target
- mark transitive blockers that go away when their parent is upgraded
- `--json`, `--offline`, `--registry`, `--cache-dir` and `--lockfile`
