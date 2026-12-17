# Security policy

## Supported versions

bunavel is in its 0.x series. Only the latest release gets security fixes; upgrade to it before
reporting.

| Version        | Supported |
| -------------- | --------- |
| Latest 0.x     | Yes       |
| Older releases | No        |

## Reporting a vulnerability

Please don't open a public issue or pull request for a security problem.

Report it privately through GitHub's private vulnerability reporting:
[open a security advisory](https://github.com/faithfulojebiyi/bunavel/security/advisories/new).
Only the maintainer can see it.

Include as much of this as you can:

- The affected package or subpath (for example `bunavel/session`) and the version.
- The Bun version and operating system.
- What the problem is and what an attacker can do with it.
- Steps or a minimal application that reproduces it.
- Any fix or mitigation you have in mind.

## What to expect

- **Acknowledgement.** You'll get a reply on the advisory, usually within a few days.
- **Assessment and fix.** The maintainer confirms the problem, agrees the severity with you, and
  works on a fix in a private fork. You're welcome to review or contribute to it.
- **Release and advisory.** The fix ships in a new release, and the advisory is published with a
  CVE where one applies.
- **Credit.** You're credited in the advisory unless you'd rather not be.

Please keep the details private until the advisory is published.

## Dependencies

The published `bunavel` package has no third-party runtime dependencies. Libraries such as
mongoose, ioredis or graphql are optional peers that your application installs itself, so an
advisory in one of them belongs to that project; upgrade the library in your application. If
bunavel uses a peer in a way that makes an application vulnerable, report that here.
