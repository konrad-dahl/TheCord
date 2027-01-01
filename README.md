# TheCord

**Private group chat that you can check for yourself.** What you write and the files you send are locked on your device before they leave it, and our server cannot open them. TheCord is open to everyone, and [what is not finished yet](#what-we-tell-you-up-front) is written out below.

[Visit TheCord](https://thecord.konradsystems.se/en) · [How the chat's code is checked](https://thecord.konradsystems.se/en/code-check) · [Security design](docs/security/README.md) · [Privacy policy](https://thecord.konradsystems.se/en/privacy)

<p align="center">
  <img src="docs/images/chat.png" alt="A group's chat on a computer: the channels, the conversation and the members" width="72%">
  &nbsp;
  <img src="docs/images/chat-phone.png" alt="The same conversation on a phone" width="22%">
</p>

Most group chats ask you to trust the people who run them. TheCord is for groups that would rather know: a team, a board, an association, a family, anybody whose conversations are their own business. You get the chat you are used to, with channels, direct messages, files and calls, and a way to verify what happens to your words.

## What your group gets

| | |
|---|---|
| **Conversations that stay in the group** | Channel messages, direct messages, files and calls are end-to-end encrypted: locked on the sender's device and opened on the others'. We hold no key that opens them. |
| **The right people in charge** | Owners, moderators and guests each get exactly what their role allows, and the server checks it on every action. |
| **Accounts that are hard to steal** | Everyone signs in with a second step, an authenticator app or a passkey. A sign-in from a new browser is written to your security log and mailed to you. |
| **Order when it is needed** | Remove, time out or ban a member, take away a message, handle a report. Every such action lands in a log the owner and the moderators can read. |
| **A chat people want to use** | Replies, reactions, mentions, voice channels, files, and notifications set per channel. Made for the phone as much as for the computer, light or dark, in English and Swedish. |
| **Your data in your hands** | Download a file with your profile, memberships and other records, or delete your account yourself, from Settings. Other members never see your email address. |
| **A known address** | TheCord runs on one server in Germany with its own database. The [privacy policy](https://thecord.konradsystems.se/en/privacy) names every outside service and what each of them receives. |

## Check it yourself

A promise about privacy is worth as much as your chance to test it. Four things make that possible.

**The code is open to read.** The whole application is in this repository, the encryption included.

**Every version of the chat is signed**, with [a key you can compare](#the-chat-origin-and-the-signed-build). The signature is recorded in a [public log](https://docs.sigstore.dev/logging/overview/) that nobody can quietly edit. Your browser remembers the version it was given and refuses a file that does not belong to it.

**Somebody outside is watching.** A computer at GitHub regularly fetches what the chat address really serves and compares it with the signed version. If they differ, an alarm goes off. The server compares too, and stops serving the chat while something is wrong.

**You can repeat all of it.** [Rebuild a version and compare it](docs/verify-build.md), or read [what each check catches and what it cannot](docs/build-verification.md).

## What we tell you up front

Encryption hides what you say. It does not hide everything, and some of it is still being built. This is where TheCord stands today:

- **A call is closed to us and open to the whole server.** Our voice server passes on sound it cannot hear. The keys belong to everybody in the server, so a member who got hold of a call's packets could open them without having joined.
- **There are no private channels yet.** While the encryption is on, none can be made or written in, and there are no calls in one: whatever is said in a server reaches everybody in it.
- **Older messages are deleted, their last backup is not yet.** What was written before the encryption could be read by the server. It was deleted by 25 December 2026, and [the last backup that holds any of it](docs/security/legacy-purge.md) runs out on 8 January 2027.
- **The server knows who and when.** It sees which groups exist, who is in them, who is in a call, when something is sent and roughly how big it is. [The full list](docs/security/server-visible-data.md) is public.
- **A web page has a limit.** Whoever controls a web server could try to send altered code to a visitor. The checks above exist to make that visible, and [this page](docs/security/web-client-limit.md) says honestly how far they reach.
- **Whoever runs the server can lie about who somebody is.** So an owner or a moderator lets each person in by comparing twenty digits with them. Skip the comparison and you trust our word for the name. [What a hostile server could still do](docs/security/threat-model.md#what-a-hostile-server-can-still-do-with-the-published-code) is written down.
- **A stolen device keeps your identity key.** Removing it is not enough: [start over with a new identity](docs/security/lost-keys.md).
- **Lost keys are gone.** Lose every device and [your history is lost](docs/security/lost-keys.md); lose your recovery key too and your identity is gone. Nobody can restore either, and that includes us.

The [threat model](docs/security/threat-model.md) goes through who might attack, what each of them would get, and what no design can promise.

## How it works

```mermaid
flowchart LR
  A["Your device<br/>locks the message"] -->|unreadable| B["TheCord's server<br/>checks your role, stores and delivers"]
  B -->|unreadable| C["Your group's devices<br/>open the message"]
```

The encryption is MLS ([RFC 9420](https://www.rfc-editor.org/rfc/rfc9420.html)), the open standard for encrypted groups, run in the browser through OpenMLS compiled to WebAssembly. The chat lives at an address of its own that loads no code from anyone else. Around it is a Next.js and TypeScript application on PostgreSQL, with live updates over server-sent events and voice through LiveKit. Every change passes the full test suite before it goes live, and a release that fails leaves the running version untouched.

| For developers and reviewers | |
|---|---|
| [Architecture](docs/architecture.md) | The path of a request, live updates, the roles, the security layers and the release flow |
| [Routes](docs/routes.md) and [data model](docs/data-model.md) | Every address, table and column, generated from the code |
| [Encryption design](docs/security/design.md) | Groups, devices, identity keys, files and recovery |
| [Checking a build](docs/security/verify-build.md) | Step by step, from the published key to the served file |
| [Engineering notes](docs/engineering.md) | Features, setup, configuration, limits, tests and the reasons behind the choices |
| [Privacy and data](docs/privacy-and-data.md) | What is stored, who sees it and what removes it |
| [Suspending an account](docs/suspending-an-account.md) | What whoever runs the site can do to an account that breaks the terms, and what the person keeps |
| [Changelog](CHANGELOG.md) | What changed and when |

<a id="the-chat-origin-and-the-signed-build"></a>

### The key every version is signed with

For whoever wants to check a version by hand. Compare against this copy, never against one the website hands you:

```
MCowBQYDK2VwAyEAV6FrC+Cpogt5OtSQoganygYvUf51l9ioOua3nyo772Y=
```

The chat shows its fingerprint under "Signed build": `sha384-M9fklluSFmYzUybVGMfyXNqaNcQWypywACA8W13YZtC4Q5H3wrW11nsTN3TCu/vT`

## Status and contact

[![CI](https://github.com/konrad-dahl/TheCord/actions/workflows/ci.yml/badge.svg)](https://github.com/konrad-dahl/TheCord/actions/workflows/ci.yml)
[![Deploy](https://github.com/konrad-dahl/TheCord/actions/workflows/deploy.yml/badge.svg)](https://github.com/konrad-dahl/TheCord/actions/workflows/deploy.yml)
[![License: PolyForm Shield 1.0.0](https://img.shields.io/badge/license-PolyForm%20Shield%201.0.0-e0a106.svg)](LICENSE)

TheCord is open to everyone. Sign in on [the site](https://thecord.konradsystems.se/en) with a Google account or an email address, then start a server or join one with an invite.

Questions, or a group you would like to bring: [contact@konradsystems.se](mailto:contact@konradsystems.se). Found a security problem? [SECURITY.md](SECURITY.md) says how to report it privately. Want to contribute? Start with [CONTRIBUTING.md](CONTRIBUTING.md).

Designed, built and run by [Konrad Dahl](https://konradsystems.se).

## License

The source is available under the [PolyForm Shield License 1.0.0](LICENSE): read it, check it, change it and propose improvements. You may not use it to offer a product that competes with TheCord. The name and logo are covered by [TRADEMARK.md](TRADEMARK.md), and the software TheCord builds on is credited in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
