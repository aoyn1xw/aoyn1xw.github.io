# Verified audit fixes implementation plan

**Goal:** Fix the six approved audit findings on `fix/verified-audit-findings`.

**Architecture:** Preserve Vue SSR and the static hosting layout. Keep palette DOM
focus in the combobox; let selected results determine submission. Keep existing
GitHub request timers alive until JSON consumption finishes. Use production
configuration as the source for reminder test compatibility dates.

**Implementation-phase constraints:** Codex implements; Antigravity and Junie independently review.
At most two delegated workers. Install locked dependencies; the user subsequently
approved updating the existing Miniflare/runtime dependency. No new direct
dependencies, paid usage, retired commission Worker changes, push, merge or deploy.

## Tasks

- [x] Add regressions for selected commands, whitespace, focus, empty results,
  and GitHub bodies that stall after headers.
- [x] Normalize filters, submit selected results, implement combobox semantics,
  keep options outside the Tab order, and provide visible search focus.
- [x] Extend build and client abort deadlines through JSON body consumption.
- [x] Add read-only PR validation with no deployment or Pages permissions.
- [x] Read the production compatibility date in reminder tests; verify the
  locked workerd can support it without silently falling back. Report any
  runtime-version blocker rather than changing dependencies without approval.
- [x] Update AGENTS.md to describe retirement, reminder routes and validation.
- [x] Run typecheck, production build, backend and site suites; inspect desktop
  and mobile keyboard behavior with mocked reminder/GitHub traffic.
- [x] Delegate accessibility review to Antigravity and regression/reliability
  review to Junie; verify and address actionable findings.
- [x] Inspect final diff and confirm retired Worker is unchanged and lockfile changes are limited to the approved runtime update.

## Review focus

Exact query plus a different highlighted result; leading/trailing whitespace;
Tab and Shift+Tab with zero matches; response headers followed by a stalled body;
unsupported production compatibility date; fork PRs must never deploy.

## Verification

- Typecheck and production build passed using `SKIP_GITHUB_SYNC=1` to preserve
  the tracked repository snapshot.
- Final `corepack pnpm test`: 61 passed, 0 failed, 0 skipped.
- Production-date Worker suites passed 38/38; GitHub deadline regressions cover
  stalled headers and bodies without real network requests.
- Desktop (1440px) and mobile (390px) browser checks confirmed visible focus,
  keyboard selection, empty results, whitespace normalization and no overflow.
- Antigravity approved the frontend changes; its caret-spacing and keyboard-test
  suggestions were applied. Junie approved the runtime migration and independently
  passed 40 Worker/deadline tests.
- Miniflare is pinned to `5.20261129.0-beta`, using its exported v4 configuration
  adapter and the current persistence option. This prerelease test dependency is
  the remaining maintenance caveat; production Worker code/config is unchanged.
- Hosted GitHub Actions execution and manual screen-reader testing are outside
  local implementation verification. No publication or real reminder send occurred
  during that phase. Commit, branch push and PR creation were subsequently
  authorized for the final pre-PR review; merge and deployment remain excluded.
