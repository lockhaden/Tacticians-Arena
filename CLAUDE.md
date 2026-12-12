# Tacticians Arena: notes for Claude

Tacticians Arena is a greenfield competition platform for League of Legends and TFT. It grows out of the Tacticians Arena TFT community, whose events are the first to run on it.

## Rules

- Follow the plan in `docs/plan.md` and the phase order in it. Do not start a later phase's features early.
- Keep the competition engine (`packages/engine`) pure: no database, network, clock or randomness without an injected seed. Every scoring or standings change needs a test.
- Never build or display an alternative to Riot's ranked rating (MMR, ELO, skill rating). Tacticians Arena points are labelled as competition points.
- No betting or gambling features.
- Every feature must work without Riot API access; Riot integrations sit behind flags with a manual fallback.
- Standings are derived from verified results, never edited directly. Result changes write an audit log entry.
- Raw Riot API payloads are stored apart from normalized platform records.
- Database: Prisma, UUIDv7 primary keys, snake_case tables via `@@map`, forward-only migrations.
- API: REST under `/v1`, request and response shapes in `packages/contracts`.
- Small pull requests, each with tests. Run `pnpm build`, `pnpm typecheck` and `pnpm test` before pushing.

## Skills and agents

Project skills live in `.claude/skills` (sources in its README). Use them as follows:

- Frontend UI work in `apps/web` or `packages/ui`: follow `uncodixfy`, and search `modern-web-guidance` before writing HTML, CSS or client-side JS. Use `hallmark` only for new pages or when asked.
- Changes to `packages/db` (Prisma schema, queries, migrations): follow `prisma-patterns` and `database-migrations`. Never run `prisma migrate reset` or `db push`.
- Before a release or the beta launch: run `production-audit`. After a deploy: run `web-perimeter-owasp-2025-audit` against our own domain only.
- Changes to error handling, the worker or Riot integrations: review with the `silent-failure-hunter` agent.
- Before pushing: `/code-review` on the diff, and `/security-review` when auth, sessions, input handling or secrets change.
