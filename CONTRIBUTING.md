# Contributing to whatblocks

Thanks for considering a contribution. This document covers local setup, the branch and commit conventions, and how to open a pull request.

## Setup

Requirements: Node.js 22 or newer and npm.

```sh
git clone https://github.com/UjwalAKrishna/whatblocks.git
cd whatblocks
npm ci
```

Before opening a pull request, run the same checks CI runs:

```sh
npm run lint
npm run typecheck
npm run build
npm test
```

All four must pass. `npm test` uses a fake registry on ports 19080 to 19082 of the loopback interface. `npm run test:live` queries the public npm registry and is not part of CI.

## Branches

Branch from `develop` and use one of these prefixes, followed by a short kebab-case description:

- `feat/` for new behaviour
- `fix/` for bug fixes
- `core/` for foundational repository and tooling work
- `docs/` for documentation changes
- `chore/` for maintenance that does not change behaviour
- `refactor/` for internal restructuring without behaviour changes

Example: `fix/pnpm-alias-reference`.

## Commits

Commits follow [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<scope>): <short imperative summary>
```

- Keep each commit to one logical change.
- Use a lower-case subject with no trailing full stop.
- Add a body only when the reason for the change is not obvious from the subject.

Examples:

```
feat(pnpm): read catalog ranges
fix(yarn): keep empty quoted values
docs(readme): document the --json flag
```

## Pull requests

- Open pull requests against `develop`, not `main`.
- Keep pull requests focused. Split unrelated changes into separate pull requests.
- Describe what changed and how you tested it. The pull request template lists the expected sections.
- Make sure CI passes on Linux and Windows before requesting review.

## Scope

whatblocks is intentionally small. It answers one question about a lockfile and has one runtime dependency, `semver`. Features outside the scope described in [SPEC.md](SPEC.md) are unlikely to be accepted. Open an issue to discuss a proposal before writing code.

## Conduct

Participation in this project is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).
