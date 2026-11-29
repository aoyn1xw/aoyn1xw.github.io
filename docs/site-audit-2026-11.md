# Independent portfolio site audit

Audited on 28 November 2026 on branch `audit/site-quality-improvements`.

## Scope and methodology

Independent audit of the portfolio website (`aoyn1xw.github.io`) across all eight review areas:

1. UI/UX consistency and visual hierarchy
2. Mobile responsiveness
3. Accessibility and WCAG 2.1/2.2 AA compliance
4. SEO and search engine discoverability
5. Performance and unnecessary dependencies
6. Code quality and maintainability
7. Broken links and navigation
8. Automated test coverage

Verification combined static source review, production build inspection (`vue-tsc`, Vite, SSR prerendering), GitHub API link verification (`gh api`), Worker backend tests, and headless Chromium browser inspection across **320, 390, 768, and 1440 px** viewports on all active public routes (`/`, `/about/`, `/contact/`, `/privacy/`, `/404.html`, `/commissions.html`, `/commission-terms.html`).

No merge, deployment, production setting modification, live Worker mutation, or paid/new dependency was introduced. Preserved historical commission sources (`commissions.html`, `commission-terms.html`, `src/commissions/*`) and existing visual identity (pure-black canvas, 1 px hairlines, `#4d8eff` electric-blue accent, monospace typography) remain intact.

---

## Findings and implemented fixes

### 1. UI/UX consistency and visual hierarchy

| Finding | Severity | Status | Fix / notes |
| --- | --- | --- | --- |
| Document page `<h1>` collided with the first `<section>` top border (`margin-bottom: 0` allowed the horizontal rule to touch descenders on `/about/`, `/contact/`, `/privacy/`, and retired pages). | High | Fixed | Added `margin: 14px 0 28px` (`22px` on mobile) to `.document-content h1` in `src/styles/document.css`. |
| Retired notice link list (`<ul>` following `<p>`) sat only `4px` below the preceding paragraph. | Medium | Fixed | Added `.document-content p + ul { margin-top: 20px; }` in `src/styles/document.css`. |
| Command palette ignored keyboard arrow selection on `Enter`: `submit()` always invoked `results[0]` instead of `results[paletteIndex]`. | High | Fixed | Updated `submit()` in `src/shell/useShell.ts` to execute the currently highlighted option (`results.value[paletteIndex.value]`). |
| Command palette `help` command (`action.kind === 'status'`) silently closed the palette without displaying output, and its command list omitted `games` and `playstation`. | Medium | Fixed | Handled `status` actions in `src/shell/useShell.ts` and `src/shell/CommandPalette.vue` (keeps palette open, resets filter to list all commands, displays `role="status"` output); updated `help` message in `src/shell/commands.ts`. |
| Internal homepage links in `AboutSection.vue` (`/about/`, `/privacy/`) used the external-link arrow `↗` instead of internal `→`. | Low | Fixed | Switched to `<span class="ext" aria-hidden="true">→</span>` in `src/components/home/AboutSection.vue`. |
| Subpage navigation did not mark the current page (`aria-current="page"`). | Low | Fixed | Added `aria-current="page"` on active header/footer links in `about/`, `contact/`, and `privacy/`, styled with `--color-accent`. |
| Retired page footer rendered `AYON1XW` as a non-clickable `<span>`, unlike `/about/`, `/contact/`, and `/privacy/`. | Low | Fixed | Changed footer brand mark in `src/retired-page.html` to `<a class="site-mark" href="/">AYON1XW</a>`. |
| `<meta name="theme-color">` used `#0a0a0a` while `--color-bg` is `#000000`. | Low | Fixed | Aligned `theme-color` to `#000000` across all active HTML entry points. |

### 2. Mobile responsiveness

- **Horizontal overflow**: Passed on all routes at 320, 390, 768, and 1440 px (`scrollWidth <= innerWidth`).
- **Interactive target heights**: Standalone header, footer, project, and document-list links measured `15–23 px` tall (below WCAG 2.5.8 minimum `24 × 24 px`).
  - **Fixed**: Updated standalone navigation and list links in `src/styles/main.css`, `src/styles/document.css`, and `src/styles/commission.css` to `display: inline-flex; align-items: center; min-height: 28px`, keeping the hairline rhythm while eliminating every sub-24 px target across desktop and mobile viewports.

### 3. Accessibility and WCAG 2.1/2.2 AA compliance

- **Color contrast (WCAG 1.4.3)**: Automated contrast scan across all visible text nodes on every active route found **0 failures** (`--color-fg` 17.9:1, `--color-muted` 10.0:1, `--color-dim` 6.85:1 on `#000000` and 6.16:1 on `#131313`, `--color-accent` 6.40:1).
- **Command palette ARIA & modal focus management (WCAG 2.1.2, 2.4.3, 4.1.2)**:
  - **Fixed**: Added `role="listbox"` / `role="none"` / `role="option"`, `aria-controls`, and `aria-activedescendant` in `src/shell/CommandPalette.vue` (fixing invalid `aria-selected` on unroled buttons), moved the empty state outside the listbox as `role="status"`, scrolled active items into view on arrow navigation, trapped `Tab` / `Shift+Tab` inside the modal dialog, and restored focus to the previously focused element on `Escape` or backdrop close.
- **Generic `<div>` elements with `aria-label` (WCAG 4.1.2)**:
  - **Fixed**: Added `role="group"` to `.hero-actions` (`HeroSection.vue`) and `.shot-toggle` (`ProjectGallery.vue`), and `role="region"` to `.shots` (`ProjectGallery.vue`).
- **Screen-reader link context and decorative glyphs (WCAG 2.4.4, 1.1.1)**:
  - **Fixed**: Added `<span class="sr-only"> for {{ flagshipRepo.title }}</span>` to Kivo's `Source` link (`ProjectsSection.vue`), added `aria-hidden="true"` to internal arrows (`AboutSection.vue`), added explicit `type="button"` to gallery toggle buttons (`ProjectGallery.vue`), and added `tabindex="-1"` on `<main>` across all active pages for reliable skip-link focus movement.

### 4. SEO and search engine discoverability

- **Subpage social previews & Apple Touch Icons**: `/about/`, `/contact/`, and `/privacy/` lacked Open Graph, Twitter Card, and `rel="apple-touch-icon"` tags (and `src/retired-page.html` lacked `apple-touch-icon`).
  - **Fixed**: Added Open Graph, Twitter Card, and `apple-touch-icon` metadata to `about/index.html`, `contact/index.html`, and `privacy/index.html`; added `apple-touch-icon` to `src/retired-page.html`; enriched `index.html` with `og:site_name`, `og:image:width`, `og:image:height`, `og:image:alt`, and Telegram in JSON-LD `sameAs`.
- **`404.html` indexability and canonical links**:
  - **Fixed**: Added `<meta name="robots" content="noindex, follow">` and updated `/index.html` links in `404.html` to canonical `/`.
- **Crawler files**: `robots.txt`, `sitemap.xml` (4 canonical URLs), `llms.txt`, and Markdown alternatives (`/index.md`, `/about/index.md`, `/contact/index.md`, `/privacy/index.md`, `/404.md`) are valid and served cleanly.

### 5. Performance and unnecessary dependencies

- **Dependencies**: Minimal and clean (`vue` is the only production dependency; all dev dependencies are actively used for TypeScript, Vite, and Playwright verification). No unused or paid packages found.
- **Render-blocking Google Fonts CSS `@import` waterfall**:
  - **Fixed**: Removed `@import url('https://fonts.googleapis.com/...')` from `src/styles/tokens.css` and added `rel="preconnect"` + direct `<link rel="stylesheet">` tags in `<head>` across all six active HTML templates (`index.html`, `about/index.html`, `contact/index.html`, `privacy/index.html`, `404.html`, `src/retired-page.html`) so fonts download in parallel with local CSS.
- **Image attributes**:
  - **Fixed**: Updated Kivo screenshot `<img>` dimensions in `src/components/home/ProjectGallery.vue` from `912×2048` to their actual intrinsic dimensions `1080×2424` and added `decoding="async"`.

### 6. Code quality and maintainability

- **Worker 405 CORS origin reflection** (`worker/src/index.js:277`): Non-`POST` requests reflected disallowed `Origin` headers into `Access-Control-Allow-Origin`.
  - **Fixed**: Restricted 405 responses to `allowed ? origin : null` and added a regression assertion in `worker/test/worker.test.mjs`.
- **Minor hygiene**: Removed duplicate self-alias `aliases: ['games']` in `src/shell/commands.ts`, guarded zero-width division in `HeroSection.vue` `trackMark()`, and replaced `0{{ i + 2 }}` with `String(i + 2).padStart(2, '0')` in `ProjectsSection.vue`.

### 7. Broken links and navigation

- **Internal links and hashes**: All internal links across all seven public HTML routes and `llms.txt` return HTTP 200; all same-page `#` anchors resolve to existing IDs. `404.html` now links to canonical `/` rather than `/index.html`.
- **GitHub repository verification (`gh api`)**:
  - `aoyn1xw/Kivo` — 200 OK (public)
  - `aoyn1xw/swift-devcontainer` — 200 OK (public)
  - `aoyn1xw/ipa-signer` — 200 OK (public)
  - `aoyn1xw/untis-mcp` — 200 OK (public)
  - `aoyn1xw/Untis-watcher` — **404 Not Found** (flagged below; not removed without owner confirmation)

### 8. Automated test coverage

- Expanded `tests/site.test.mjs` and `worker/test/worker.test.mjs` from **35 to 37 passing tests**, adding regression coverage for:
  - Command palette `ArrowDown` + `Enter` selection execution, `help` status output, `Tab` focus trapping, `Escape` focus restoration, and `listbox`/`option`/`aria-activedescendant` semantics.
  - Cross-route responsive overflow (320, 390, 768, 1440 px), generic `aria-label` validation, hidden decorative `.ext` arrows, WCAG 2.5.8 target heights (≥ 24 px), `theme-color`, `apple-touch-icon`, `preconnect`, subpage OG/Twitter metadata, `aria-current="page"`, and `404.html` `noindex` + canonical `/` links.
  - Worker 405 non-reflection of disallowed `Origin` headers.

---

## Validation results

- `corepack pnpm typecheck`: passed.
- `SKIP_GITHUB_SYNC=1 corepack pnpm build`: passed (TypeScript, Vite production bundle, SSR prerender of `dist/index.html` and `dist/index.md`).
- `corepack pnpm test`: **37 passed, 0 failed** (17 Playwright/Node site tests + 20 Worker tests with mocked Telegram responses).
- Post-fix Playwright browser audit across all active routes (`/`, `/about/`, `/contact/`, `/privacy/`, `/404.html`, `/commissions.html`) at 320, 390, 768, and 1440 px:
  - **0** horizontal overflows
  - **0** WCAG contrast failures
  - **0** interactive targets below 24 px
  - **0** ARIA violations
  - **0** broken hash anchors, console errors, or page errors
- Desktop and mobile screenshots were re-captured and visually verified after the fixes.

---

## Remaining issues and decisions requiring owner approval

These items were deliberately left unchanged because they require content, asset, policy, or architectural decisions:

1. **Broken GitHub link (`https://github.com/aoyn1xw/Untis-watcher`)**: Returns HTTP 404 via the GitHub API and is absent from `src/data/github-snapshot.json`. Referenced in `src/data/site.ts`, generated `dist/index.md`, and `public/llms.txt`. Decide whether the repository was made private/renamed/deleted, and either update the URL, drop the link, or replace the fourth featured project.
2. **Oversized favicon (`assets/cursor/cursor.png`)**: Currently `500 × 500 px` and **108 KB** (larger than the entire gzipped JS + CSS bundle of ~42 KB). Resizing to `180 × 180` for `apple-touch-icon` plus a `32 × 32` / `48 × 48` PNG favicon (or compressing losslessly) would cut transfer size by ~85–95% while keeping the same icon graphic.
3. **Outdated tagline in `public/og-image.png`**: The social preview PNG still renders the previous tagline (*"I make software when something annoys me."*) instead of *"I build things because I can."* Needs a graphic source update or intentional regeneration.
4. **Client-side GitHub API runtime and bundle overhead (`src/data/github.ts`, `src/data/github-snapshot.json`)**: After the repository browser was removed, `src/data/github.ts` (560 lines) and `github-snapshot.json` (8.8 KB) still ship in `dist/assets/main-*.js` (~104 KB raw / ~39 KB gzip) and trigger a client-side `api.github.com` fetch on load even though all four featured projects render static curated overrides from `src/data/site.ts`. Simplifying `ProjectsSection.vue` to render directly from `src/data/site.ts` (and updating the Privacy Policy disclosure accordingly) would eliminate an unnecessary runtime network call and reduce bundle size, but is an architectural change requiring approval.
5. **Retired commission codebase and `404.html` dependency on `commission.css`**: As tracked in `docs/commission-retirement-review.md`, `404.html` still loads `commission.css` (18.6 KB) and the preserved commission form, terms, and Cloudflare Worker remain in the repository. Separating 404 styles onto `document.css` and archiving/decommissioning the Worker should happen under a dedicated decision.
6. **External command-palette links (`https://anoma.ly/arcade/`, `https://psnprofiles.com/ayon1xw`)**: Not HTTP-verified from this restricted sandbox environment; periodically verify they remain live.
7. **Static GitHub Pages hosting constraints**: As documented in `AGENTS.md` and `scripts/verify-public.mjs`, static hosting cannot perform dynamic `Accept: text/markdown` content negotiation or serve a live Streamable HTTP MCP endpoint at `/.well-known/mcp`.
