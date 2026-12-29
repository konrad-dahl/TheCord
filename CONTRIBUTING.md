# Contributing to TheCord

Thanks for taking an interest in TheCord. This page covers how to run the app on your own machine, the checks a change has to pass, and the few conventions the code follows. By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). The project is source-available under the [PolyForm Shield License 1.0.0](LICENSE); the terms a contribution comes under are in [Contributions and licensing](#contributions-and-licensing).

For how the pieces fit together, read [docs/architecture.md](docs/architecture.md) first.

## Run it locally

Follow the [Quick start](docs/engineering.md#quick-start) in the engineering notes: it installs the dependencies, points the app at a PostgreSQL database, applies the migrations, loads the invented demo data and starts the dev server with the demo login, so you need no Clerk keys. The demo users are defined in `src/lib/auth-mode.ts`. The same section says how to sign in through your own Clerk development keys; sign-in goes through the shared module `@konrad-dahl/clerk-kit`, see `src/lib/auth.ts`.

## Checks a change must pass

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on every push and pull request to `main`. It installs with a frozen lockfile, generates the Prisma client, and then runs lint, the check of the generated pages and the tests. Run the same commands before you open a pull request:

```bash
pnpm install --frozen-lockfile
pnpm exec prisma generate
pnpm lint
pnpm docs:check
pnpm test
```

[The route table](docs/routes.md) and [the data model](docs/data-model.md) are written from the code. After a change to a route, a page address or the database schema, run `pnpm docs:generate` and commit the result.

Two more checks are worth running yourself. CI does not run them, but production does, because the image build runs `pnpm build`:

```bash
pnpm exec tsc --noEmit
pnpm build
```

A change is ready when all of these are green. Add or update tests for the behaviour you change; the tests live in `src/__tests__` and run with [Vitest](https://vitest.dev).

## Branches and pull requests

1. Fork the repository, or branch from `main` if you have write access.
2. Make your change on a branch with a short descriptive name, such as `invite-link-copy` or `fix-member-kick`.
3. Open a pull request into `main` and fill in the template: what changed and why, how you tested it, the checks list, and screenshots for interface changes.
4. Keep a pull request to one subject. Small pull requests get reviewed faster.

`main` is deployed automatically when CI is green, so it has to stay deployable. Never commit secrets, `.env` files or keys.

## Contributions and licensing

- **Same license.** A contribution comes under the same license as the rest of the project, the [PolyForm Shield License 1.0.0](LICENSE).
- **Sign-off (DCO).** Every commit carries a `Signed-off-by: Your Name <you@example.com>` line, which you add with `git commit -s`. It says you wrote the change or have the right to submit it, as set out in the [Developer Certificate of Origin 1.1](https://developercertificate.org). A pull request with a commit that lacks the line is not merged.
- **Right to relicense.** By contributing you give the maintainer, Konrad Dahl, the right to change your contribution and to license, sublicense and distribute it, in whole or in part, under other terms, including terms that are more or less permissive than PolyForm Shield. You keep the copyright in what you wrote.

## Commit style

One short sentence in the imperative mood that says what the commit does, with no trailing full stop. Look at `git log` for the tone:

```
Make the servers page the home of a signed-in person
Replace the default favicon with the header's T and mustard dot
Pin clerk-kit 0.8.2: the sign-in button keeps its height under the theme's button rule
```

Use the body for the reason when the reason is not obvious from the title, and end it with the `Signed-off-by` line.

## Conventions

### Strings live in the dictionary

Every visible string is in `src/i18n/dictionary.ts`, in both languages. The Swedish part has to have the same shape as the English part, and a test checks that both have the same keys. Client components read the language from `I18nProvider`; server components get `lang` from the page and call `getT`. Never write a visible string inline in a component.

### Routes live in `src/site/routes.ts`

Every page address is defined in `src/site/routes.ts`. Build addresses with `routes` and `pathTo`, and read the language of an address with `langOf` and `otherLang`. Never write a path by hand: a test fails when one shows up outside `routes.ts`. Swedish pages sit at the root and English pages under `/en`, so each page has one address per language.

### Styling lives in `theme.scss`

All styling is in `src/styles/theme.scss`: design tokens, component patterns and utility classes. The project has no component-level CSS files and no CSS modules; add new rules to `theme.scss`.

### RBAC rules live in `src/lib/rbac.ts`

Authorisation is a set of small functions in `src/lib/rbac.ts`. Each takes ids (the acting user, the target and the server), checks the roles in the database through Prisma, and returns a boolean. They hold no state and have no side effects, which keeps them easy to test with a mocked Prisma client.

To add a rule:

1. Add a function to `src/lib/rbac.ts` with a doc comment that states the rule in plain words.
2. Call it from the API route that needs it, and return 403 when it says no.
3. Add a test per rule in `src/__tests__/rbac.test.ts`: one case that is allowed and the cases that are refused, written in the same BDD style as the tests there.
4. Update the permission matrix in [docs/architecture.md](docs/architecture.md).

### Licence texts

The licence texts of the npm packages the app runs on are in [`public/licenses-npm.txt`](public/licenses-npm.txt), committed so that every build of a version holds the same one. Whenever dependencies change, update the list in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), run `pnpm install` and then this on Linux x64, the platform of the production image (the script reads the packages installed for your platform), and commit the file:

```bash
node scripts/third-party-licenses.mjs . public/licenses-npm.txt
```

The script prints what it could not find. For a shipped package that carries no licence file, save its text as `scripts/license-texts/<name, with + for />.txt` and run the script again.

The texts for the Rust crates in the WebAssembly module are in [`public/licenses-wasm.html`](public/licenses-wasm.html), with a copy beside the module. Whenever `Cargo.lock` changes, install [cargo-about](https://github.com/EmbarkStudios/cargo-about) (`cargo install --locked --features cli cargo-about`), run this in `src/lib/e2ee/wasm` and commit both files:

```bash
cargo about generate --locked --fail about.hbs -o THIRD_PARTY_LICENSES.html
cp THIRD_PARTY_LICENSES.html ../../../../public/licenses-wasm.html
```

Read the result: a `<year>` or `<copyright holders>` in it means a crate came without its licence text, and `about.toml` needs a clarification for it. Append any `NOTICE` file a crate carries.

### Input validation

Input to the API is validated with the Zod schemas in `src/lib/validations`. Add or extend a schema when an endpoint takes new input.

## Reporting bugs and security issues

Use the issue forms for bugs and feature ideas. Report a vulnerability privately as described in [SECURITY.md](SECURITY.md), and never in a public issue.
