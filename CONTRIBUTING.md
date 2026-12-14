# Contributing to TheCord

Thanks for taking an interest in TheCord. This page covers how to run the app on your own machine, the checks a change has to pass, and the few conventions the code follows. By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). The project is released under the [MIT licence](LICENSE), and your contribution is licensed the same way.

For how the pieces fit together, read [docs/architecture.md](docs/architecture.md) first.

## Run it locally

You need Node.js 22, [pnpm](https://pnpm.io) 10 and a PostgreSQL instance (16 is what production runs).

1. Clone the repository and install the dependencies. `postinstall` generates the Prisma client.

   ```bash
   git clone https://github.com/konrad-dahl/TheCord.git
   cd TheCord
   pnpm install
   ```

2. Create an empty database and point the app at it. `DATABASE_URL` and `DIRECT_URL` take the same value.

   ```bash
   export DATABASE_URL="postgresql://user:password@localhost:5432/thecord"
   export DIRECT_URL="$DATABASE_URL"
   ```

3. Apply the migrations.

   ```bash
   pnpm exec prisma migrate deploy
   ```

4. Turn on the demo login, so you need no Clerk keys.

   ```bash
   export AUTH_MODE=demo
   export NEXT_PUBLIC_AUTH_MODE=demo
   ```

5. Load the invented demo data (seven users, three servers with members and messages). Every row is made up.

   ```bash
   psql "$DATABASE_URL" -f prisma/preview-seed.sql
   ```

6. Start the dev server and open <http://localhost:3000>.

   ```bash
   pnpm dev
   ```

### The demo login

With `AUTH_MODE=demo` and `NEXT_PUBLIC_AUTH_MODE=demo` no outside service is called. A user switcher in the header picks one of the seven invented users (`dev`, `alice`, `bob`, `carla`, `dmitri`, `eun`, `frida`) or "Signed out". The choice is kept in the `demo_user` cookie. Frida belongs to no server, so she shows the first-run view; the others have servers in different roles, which makes the role rules easy to try. The demo users are defined in `src/lib/auth-mode.ts`.

### Real sign-in with Clerk

To test the real sign-in, leave the demo variables unset and provide your own Clerk development keys: `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` and `AUTH_ALLOWED_ORIGINS` (comma-separated origins, for example `http://localhost:3000`). Sign-in goes through the shared module `@konrad-dahl/clerk-kit`; see `src/lib/auth.ts`.

## Checks a change must pass

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on every push and pull request to `main`. It installs with a frozen lockfile, generates the Prisma client, and then runs lint and the tests. Run the same commands before you open a pull request:

```bash
pnpm install --frozen-lockfile
pnpm exec prisma generate
pnpm lint
pnpm test
```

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

## Commit style

One short sentence in the imperative mood that says what the commit does, with no trailing full stop. Look at `git log` for the tone:

```
Make the servers page the home of a signed-in person
Replace the default favicon with the header's T and mustard dot
Pin clerk-kit 0.8.2: the sign-in button keeps its height under the theme's button rule
```

Use the body for the reason when the reason is not obvious from the title.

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

### Input validation

Input to the API is validated with the Zod schemas in `src/lib/validations`. Add or extend a schema when an endpoint takes new input.

## Reporting bugs and security issues

Use the issue forms for bugs and feature ideas. Report a vulnerability privately as described in [SECURITY.md](SECURITY.md), and never in a public issue.
