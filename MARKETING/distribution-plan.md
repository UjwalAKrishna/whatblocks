# Distribution plan

Work through the steps in order. Items marked "verify" depend on a third party and were not tested.

## 1. Before the first release

- [ ] CI has not run on this repository yet: GitHub Actions refused jobs on the account while it was built. Get one green run on Linux and Windows first.
- [ ] Check the history for anything that should not be public, then Settings > General > Change visibility. npm does not generate provenance for private repositories, and `release.yml` publishes with `--provenance`.
- [ ] Enable private vulnerability reporting (SECURITY.md points to it)
- [ ] `npm view whatblocks` still returns "not found" (checked on 2026-12-28)
- [ ] `https://whatblocks.pages.dev` did not resolve on 2026-12-28. Verify that the project name is free when creating it.

## 2. npm

- [ ] GitHub: Settings > Environments, create `npm`
- [ ] Create a short-lived npm token that may publish, and add it to that environment as the secret `NPM_TOKEN`. A trusted publisher can only be added to a package that already exists (verify).
- [ ] Set the date of 1.0.0 in `CHANGELOG.md`
- [ ] Open a release branch from `develop`, merge it into `main` through a pull request, tag `main` with `v1.0.0` and push the tag
- [ ] `release.yml` publishes to npm and creates the GitHub Release
- [ ] In an empty folder, run `npx whatblocks --version`
- [ ] npmjs.com > package settings > trusted publisher: this repository, `release.yml`, environment `npm`. Then delete the secret and revoke the token.

## 3. Site

```sh
npx wrangler login
npx wrangler pages project create whatblocks --production-branch main
npx wrangler pages deploy website --project-name whatblocks
```

- [ ] If the assigned address differs, replace the URL in `website/`, `package.json`, `scripts/demo/capture.mjs` and these documents, and record the demo again
- [ ] Upload `assets/og-preview.png` under Settings > General > Social preview

## 4. Where the question is asked

People meet this problem in issue threads about one package that has not caught up. The research behind this project found two with many votes:

- `jsx-eslint/eslint-plugin-react#3977` (ESLint 10 support)
- `jsx-eslint/eslint-plugin-jsx-a11y#1075`

Do not post the tool there. Maintainers get enough noise. Use the threads to learn which upgrades are painful now, and write about those:

- [ ] A post per upgrade with real output, for example "What blocks ESLint 10 in a React project", with the date of the run
- [ ] Answer questions on Stack Overflow about `ERESOLVE` only where the report answers the question, and say that you wrote the tool

## 5. Announce

Use `launch-pack.md` after steps 1 to 3, so that every command and link works. One channel at a time, and stay to answer.
