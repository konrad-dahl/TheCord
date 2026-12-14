# Security policy

## Supported versions

Security fixes go into `main` and into the latest tagged release. Older tags do not get patches; update to the latest tag or to `main`.

| Version | Supported |
| ------- | --------- |
| `main` | Yes |
| Latest tag | Yes |
| Older tags | No |

## Reporting a vulnerability

Report a vulnerability privately. Never open a public issue or pull request for it.

- Use GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**.
- Or write to [contact@konradsystems.se](mailto:contact@konradsystems.se).

Include what you found, the steps to reproduce it, the version or commit you tested, and what an attacker could do with it. A short proof of concept helps. Please test only against your own local copy or your own data, and do not read, change or delete other people's data.

## What is in scope

- The TheCord application and its API (`src/app/api`), including authorisation (the owner, moderator and guest rules), input handling, invite links, and the GDPR export and delete endpoints.
- The security headers and the container setup in this repository (`next.config.ts`, `Dockerfile.deploy`).
- The deploy workflow in `.github/workflows`.

## What is out of scope

- Clerk's own service, including its sign-in pages and account menu. Report those to Clerk through their security programme.
- Findings that need a stolen session, a compromised device or physical access.
- Automated scanner output without a demonstrated impact.
- Denial of service through sheer traffic volume.

## What to expect

I read every report and reply to confirm that it arrived. I will tell you whether I can reproduce the problem, keep you updated while I work on a fix, and credit you in the release notes if you want that. I ask you to keep the details private until a fix is released. I run this project myself, so replies come when I can give the report proper attention, and I work on confirmed vulnerabilities before other work.
