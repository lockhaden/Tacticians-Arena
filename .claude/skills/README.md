# Project skills

Vendored skills, loaded by Claude Code for anyone working in this repo.

| Skill | Source | Commit | Licence |
| --- | --- | --- | --- |
| `hallmark` | github.com/Nutlope/hallmark (`skills/hallmark`) | 04977e1 (2026-11-11) | MIT |
| `uncodixfy` | github.com/cyxzdev/Uncodixfy (`SKILL.md`) | e0e0280 (2026-03-18) | MIT |
| `modern-web-guidance` | npm `modern-web-guidance` by GoogleChrome (`skills/modern-web-guidance/SKILL.md`, skill version 2026_12_03-43a3eefc) | 1.0.4 | Apache-2.0 |
| `production-audit` | github.com/affaan-m/ECC (`skills/production-audit`) | 4adeee6 (2026-11-19) | MIT |
| `prisma-patterns` | github.com/affaan-m/ECC (`skills/prisma-patterns`) | 4adeee6 (2026-11-19) | MIT |
| `database-migrations` | github.com/affaan-m/ECC (`skills/database-migrations`) | 4adeee6 (2026-11-19) | MIT |
| `web-perimeter-owasp-2025-audit` | github.com/affaan-m/ECC (`skills/web-perimeter-owasp-2025-audit`) | 4adeee6 (2026-11-19) | MIT |
| agent `silent-failure-hunter` (in `.claude/agents/`) | github.com/affaan-m/ECC (`agents/silent-failure-hunter.md`) | 4adeee6 (2026-11-19) | MIT |

Changes from upstream: Hallmark's theme preview images (`*.jpg`), its tests and its Codex `agents/` folder were left out. Modern Web Guidance: only `SKILL.md` and its licence are vendored; the CLI, guides and search index (about 17 MB) are fetched by `npx` on use. Its commands were changed from `@latest` to `@1.0.4` with `--telemetry=false`, and a note on this was added. Its `chrome-extensions` skill was left out. ECC: only these five files were taken, not its installer, hooks or other skills. `database-migrations` keeps only the PostgreSQL, Prisma and general sections (Drizzle, Kysely, Django and golang-migrate cut). `web-perimeter-owasp-2025-audit` drops its optional external scanner section (`npx @stealthmark/cli`). "See also" lists in ECC skills name skills that are not vendored here.

Network use: Modern Web Guidance's commands download the pinned CLI from npm. Its CLI sends usage telemetry to Google unless turned off; `.mwgrc` at the repo root turns it off and every command in the skill also passes `--telemetry=false`. Do not run `npx modern-web-guidance install`: it runs Vercel's `skills` CLI, which has its own telemetry and writes outside this folder. For the other skills, network use is none by default. Hallmark's `imagegen.mjs` calls Together AI only when `TOGETHER_API_KEY` is set and image generation is asked for; `theme.mjs photos --save` downloads stock photos only when run. Do not run `scripts/install-hook.mjs`; it edits Claude Code settings. The ECC skills make no network calls by themselves; `web-perimeter-owasp-2025-audit` sends `curl` requests only to the site you name, so point it only at our own domain.

Use: "audit apps/web with Hallmark" for a read-only report, or "polish/restyle with Hallmark" for changes. Uncodixfy applies automatically to frontend work. Modern Web Guidance searches Chrome's best-practice guides before web UI work; ask for "a modernization scan of apps/web" to run its `legacy-scan`.

ECC use: "run a production audit" before the beta launch or a release; "audit the live site's perimeter" after a deploy; "hunt for silent failures in apps/worker" for the Riot import and polling code. `prisma-patterns` and `database-migrations` come up on schema and migration work.
