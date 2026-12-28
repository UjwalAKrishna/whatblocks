# Launch pack

Post only after the repository is public, the package is on npm and the site is deployed. Fill in every bracketed placeholder or delete the sentence. Run the commands again on the day: new releases change the output.

## Hacker News

Title:

> Show HN: Whatblocks – which installed packages block a major upgrade

First comment:

> `npx whatblocks react@19` reads an npm, pnpm or yarn lockfile and lists every installed package whose peer range rejects the new version. For each one it searches the registry for the lowest release that accepts it, and it lists apart the ones that have none.
>
> npm stops at the first conflict, so you learn about the second one after fixing the first. The part I wanted most is the second table: the packages with no compatible release are the ones that decide whether the upgrade is a day or a month.
>
> It compares declared ranges and nothing else. `>=16` accepts React 19 whether or not the package works with it. It reads your `overrides` or `resolutions`, but it does not check the peers of the release it suggests. The README lists eleven projects I compared it on and where the answer was incomplete.
>
> Ranges are read with the `semver` package, the only runtime dependency. [Your own reason for building it.]

## Product Hunt

Tagline (48 characters):

> See which packages block your next major upgrade

Description:

> whatblocks reads your lockfile and lists the installed packages that reject React 19, ESLint 10, Node 24 or any other version, the lowest release that unblocks each, and the ones that have none. npm, pnpm and yarn. MIT licensed.

## Reddit

Read each subreddit's rules on self-promotion before posting; they change.

### r/reactjs, r/node

Title: Listing everything that blocks a React major at once, not one ERESOLVE at a time

> I wrote a small CLI that reads the lockfile and prints two tables: packages that need a newer release (with the lowest version that accepts the new React) and packages that have no such release. It also says which direct dependency pulled each one in, and whether upgrading that one makes it go away.
>
> It only compares declared ranges, so a package with `>=16` passes even if it breaks. How do you find those before you upgrade?
>
> [repository link]

## X

1. npm tells you about one peer conflict at a time. `npx whatblocks react@19` lists all of them from your lockfile, with the lowest release that fixes each.
2. The useful table is the other one: packages with no compatible release at all.
3. Works for any package, and `node@24` checks engines. npm, pnpm and yarn lockfiles. It compares declared ranges, not behaviour. [repository link]

## LinkedIn

> The hard part of a major upgrade is often one small dependency that nobody maintains any more. It is better to know which one before the work starts.
>
> whatblocks is an open source command line tool that reads a JavaScript project's lockfile and lists the packages that block an upgrade, the release that unblocks each, and the ones that have none.
>
> [Your own experience here.] [repository link]
