# Phase 0: Setup & tooling (plan)

**Status:** ✅ Done (2026-12-07). Approved with a private GitHub repo and BART's public key.
**Goal:** a ready workspace where agents can build, run and test the board without guessing.

## What I checked while planning (2026-12-07)

| Check | Result |
|-------|--------|
| Project folder | Holds only `docs/PLAN.md`. Not a git repo yet. |
| Tooling on the Mac | Node v26.14.0, npm 11.21.3, git 2.56.1 |
| BART `etd` (EMBR) with the public test key | Works. Returns JSON. |
| BART `stns` with the public test key | Works. Each station includes `gtfs_latitude` / `gtfs_longitude`, which Phase 4 sunrise/sunset needs. |
| BART response quirks seen | Every value is a string (`"minutes":"2"`, `"length":"9"`). `delay` is in **seconds** (`"333"`). There's an extra `dynamicflag` field. The key doesn't appear in the response, so fixtures are safe to commit. |
| Express docs (Context7) | Express 5 is current. `express.static` ignores dotfiles by default, which is good: `.env` can never be served. |

## Scope

**In:** every item in the PLAN.md Phase 0 checklist.
**Deferred:**
- The `ops-deploy` agent: created in Phase 7, as PLAN.md says.
- The late-night (no trains) fixture: it can only be captured after about 1 am. Until then, a hand-made fixture (marked as hand-made) stands in.
- Installing Node and Git on the Windows desktop: that's a step you do (instructions below). I can't reach that machine.

## Technical decisions for this phase

- **As few dependencies as possible.** Node 26 already does what extra packages used to do:
  - `fetch` is built in, so no axios.
  - `--env-file-if-exists=.env` replaces dotenv.
  - `--watch` replaces nodemon.
  - `node --test` replaces jest/mocha.
- So the only runtime dependency is **express@5**, and the only dev dependency is **@playwright/test** (with WebKit installed).
- **ES modules** (`"type": "module"`) and `node:path` everywhere, so paths work on Windows too.
- **npm scripts are plain `node ...` commands** with no `&&`, `rm -rf` or env-var prefixes, so they run unchanged in PowerShell. Mock mode is turned on with a CLI flag rather than an env-var prefix.
- **Ports and binding:** the default port is `8080`. `HOST` defaults to `127.0.0.1` (only this computer) for development; the Windows `.env` will set `0.0.0.0` so the iPad can reach it.
- **API key:** use BART's public test key for now (it's in `.env.example`). You can register your own free key at any time and change one line in `.env`.

## Files to create

```
.gitignore              node_modules/, .env, test-results/, playwright-report/, screenshots/
.env.example            BART_API_KEY, PORT=8080, HOST=127.0.0.1
package.json            scripts: dev, start, mock, test, test:ui; engines node >=24
playwright.config.js    WebKit only, viewports 1180x820 + 1366x1024, starts server in mock mode
CLAUDE.md               project rules (see below)
server/index.js         placeholder Express app: serves public/, GET /api/health
public/index.html       placeholder "BART board coming soon" page (dark, landscape)
tests/server/health.test.js     node --test smoke test of /api/health
tests/ui/smoke.spec.js          Playwright: page loads, no console errors
tests/fixtures/etd-embr.json    real daytime ETD
tests/fixtures/etd-error.json   real BART error response (bad station)
tests/fixtures/stations.json    real station list
tests/fixtures/bsa.json         real advisories response (whatever is live)
tests/fixtures/etd-empty.json   hand-made late-night stand-in (replaced with a real capture later)
docs/DECISIONS.md       target environment + the decisions above
.claude/settings.json   permission allowlist (npm test/run, git status/diff/log, curl api.bart.gov, Playwright MCP)
.claude/agents/bart-backend.md
.claude/agents/board-ui.md
.claude/agents/qa-playwright.md
.claude/skills/run-board/SKILL.md
.claude/skills/bart-api/SKILL.md
.claude/skills/ipad-check/SKILL.md
```

`server/` and `public/` hold placeholders only. The real data service is Phase 1.

### CLAUDE.md contents
- Purpose, and the **no-clutter rule**.
- **Plan before every phase** (the five-step cycle from PLAN.md).
- Target: iPad Air on iOS 27, landscape only, Safari/WebKit.
- **Must run on Windows and macOS:** no bash-only scripts, use `node:path`, PowerShell for ops.
- How to run (`npm run dev`, `npm run mock`) and test (`npm test`, `npm run test:ui`).
- Never commit `.env` and never log the API key.
- Which agent owns what, and which skill to use for what.

### Agents (in `.claude/agents/`)

| Agent | Model | Tools | Rules in its prompt |
|-------|-------|-------|---------------------|
| `bart-backend` | inherit | Read, Edit, Write, Bash, Grep, Glob, Context7 | Owns `server/` and `tests/server/`. Uses the `bart-api` skill. Every change comes with unit tests. Keeps things cross-platform. Never touches `public/`. |
| `board-ui` | inherit | Read, Edit, Write, Bash, Grep, Glob, Context7 | Owns `public/`. Landscape iPad Air, no clutter, both themes. Vanilla JS with no build step. Must not show made-up data. |
| `qa-playwright` | inherit | Playwright MCP tools, Read, Bash, Write (tests/ui and screenshots only) | Follows the `ipad-check` skill. Reports findings with screenshots and does **not** fix app code. |

### Skills (in `.claude/skills/`)

| Skill | Contents |
|-------|----------|
| `run-board` | Start, stop and mock commands, port, checking whether it's already running, health URL, where logs go. Covers macOS and Windows. |
| `bart-api` | Endpoints, parameters, the field-by-field response shape with the quirks above, links to fixtures, polling etiquette (no more than once per 20 s per station). |
| `ipad-check` | The standard visual pass: WebKit, 1180×820 and 1366×1024, light and dark (`browser_emulate_media`), screenshot naming (`screenshots/<phase>-<view>-<theme>.png`), checklist (overflow, truncation, contrast, console errors, failed network requests). |

## Order of work

Phase 0 is done directly by the main session. The agents don't exist until this phase creates them, and new agent definitions only load in a new session.

1. `git init`, `.gitignore`, `package.json`, `npm install`, `npx playwright install webkit`
2. `.env.example` + `.env` (public key), placeholder server and page
3. Capture fixtures with `curl` and write the hand-made empty fixture
4. `CLAUDE.md`, `docs/DECISIONS.md`
5. Agents, skills, `.claude/settings.json`
6. Tests and verification (below)
7. Close out: Outcome section, tick PLAN.md boxes, first commit

## Test plan → acceptance checks

| Acceptance check | How it's proven |
|------------------|-----------------|
| `npm run dev` serves a placeholder page | `npm test` (health test passes) + `curl localhost:8080/api/health` |
| Playwright MCP screenshots it at 1180×820 | Playwright MCP: navigate, `browser_resize` 1180×820, screenshot, console has no errors |
| Playwright test runner works | `npm run test:ui` passes in WebKit |
| `curl` to BART with the key returns JSON | Fixture capture step succeeds and the files contain valid JSON |
| Agents and skills load | Files are valid. Confirmed in the next session with `/agents` (they need a restart to appear). |
| Cross-platform | Scripts reviewed for anything bash-only. The real check is when you run `npm test` on Windows (below). |

## What you'll need to do (Windows desktop)

Any time before Phase 1 ends:
1. Install **Node.js 26 LTS** and **Git for Windows**.
2. Get the code onto it (see open question 1), run `npm install` then `npm test`, and tell me the result.

## Risks & open questions

1. **How does the code get from this Mac to the Windows desktop?** Recommended: a **private GitHub repo**, so the update script in Phase 7 is just `git pull`. Alternatives: a shared network folder, or copying it over by hand.
2. **API key:** start with BART's public test key (recommended) or register your own now?
3. Risk: new agents/skills need a session restart. I'll tell you when to restart before Phase 1.

---

## Outcome

**Acceptance checks**

| Check | Result |
|-------|--------|
| `npm run dev` serves a placeholder page | ✅ `/api/health` → `{"ok":true,"version":"0.1.0","mock":false,...}`; `/.env` → 404 |
| Playwright MCP screenshot at 1180×820 | ✅ `screenshots/phase0-placeholder-1180-dark.png`, 0 console errors after the favicon fix |
| Playwright test runner | ✅ `npm run test:ui`: 2/2 passed (WebKit, 1180×820 and 1366×1024) |
| Server unit tests | ✅ `npm test`: 3/3 passed |
| `curl` to BART returns JSON | ✅ `etd`, `stns` (50 stations), `bsa` and an error response saved as fixtures. None contain the key. |
| Agents and skills load | ✅ The 3 skills already appear in this session. ⏳ Agents need a session restart to confirm with `/agents`. |
| Cross-platform | ✅ Scripts are plain `node` commands. ⏳ The real check is `npm test` on Windows (your step). |

**Changes from the plan**
- `server/` is split into `app.js` (builds the app, imported by tests) and `index.js` (starts it), so tests can run on a random port.
- The `test` script uses a quoted glob (`"tests/server/**/*.test.js"`), which works in PowerShell, cmd and zsh.
- Added an empty inline favicon to remove a 404 console error. Phase 5 adds the real app icon.
- `.claude/settings.json` also *denies* reading `.env`, as an extra guard.
- The live `bsa` capture happened to include a real advisory, which makes it a useful fixture for Phase 6.

**Follow-ups**
- [ ] You: install Node 26 LTS + Git for Windows on the desktop, clone the repo, run `npm install` and `npm test`.
- [ ] Capture a real late-night `etd` response (after ~1 am) to replace the hand-made `etd-empty.json`.
- [ ] Restart Claude Code before Phase 1 so the new agents load.
