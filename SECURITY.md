# Security Policy

## Supported versions

Only the latest release of whatblocks receives security fixes. Older versions are not patched; upgrade to the most recent release.

## Reporting a vulnerability

Please do not open a public issue for security problems.

Report vulnerabilities through GitHub private vulnerability reporting on this repository: go to the **Security** tab and choose **Report a vulnerability**. This keeps the report private between you and the maintainers until a fix is available.

Include:

- the whatblocks version (`whatblocks --version`) and Node.js version
- the steps or input needed to reproduce the issue
- the impact you expect

You can expect an acknowledgement within a few business days. Confirmed issues are fixed in a new release, and the advisory is published once users have had a reasonable chance to upgrade.

## Scope

whatblocks reads a lockfile and the `package.json` files of the project, and sends anonymous `GET` requests with package names to the configured registry. It never runs code from a package, never installs anything and writes only to its cache folder. Relevant reports include a crafted lockfile or registry answer that makes it do more than that, that drives the terminal, or that makes it look up a private package on a registry it did not come from.
