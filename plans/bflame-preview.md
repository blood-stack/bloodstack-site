# Give bflame a real link preview

bflame's standalone page at `https://bloodstack.dev/bflame/` ships without
link-preview metadata: Blink resolves only `title`, so a shared link shows no
description and no card. Add the tags, generate the 1280 × 640 card from the
real fire renderer, prove the live bytes, and leave the catalog untouched.

## Scope

- `plans/prototype/bflame/index.html`: description, `og:title`,
  `og:description`, `og:image` (+ size and alt), `og:url`, `og:type`,
  `og:site_name`, `twitter:card`, `twitter:image`, `canonical`, and the
  bloodstack favicon. Page title becomes `bflame — Blood Fire flame studio`.
- `scripts/bflame-preview.mjs`: serves `plans/prototype/`, opens
  `/bflame/index.html` in Chrome at 2× scale, waits for `Live fire`, captures
  the real `#fire` canvas, and composes a 1280 × 640 card from that capture plus
  the demo's own flame path. Writes `plans/prototype/bflame/social-preview.png`
  and `assets/bflame-preview.png`. `--verify` fetches the live page and image and
  fails unless every tag resolves and the served bytes equal the local card.
- `package.json` 1.1.1 -> 1.1.2 (it still read 1.1.0) and a `CHANGELOG.md`
  entry for 1.1.2.

Not in scope: a repository, catalog/featured changes, the profile README,
`plans/prototype/index.html`, the site-wide card, or the demo bundle.

## Assumptions

- The card is composed, never drawn: the fire is a screenshot of the shipped
  renderer, and the flame glyph is the path already in `Blood-Fire.html`
  (`viewBox 0 0 34 40`).
- `og:image` lives inside the demo directory, so the same file is what Vercel
  serves at `/bflame/social-preview.png` and what the local check compares.
- The page keeps its 4:3 canvas; the card crops it with `object-fit: cover`
  rather than stretching it.

## Verification

- [x] `node scripts/bflame-preview.mjs` wrote a 1280 × 640 card (211,806
      bytes) plus `favicon.png` (512 px) and `apple-touch-icon.png` (180 px).
- [x] `node plans/prototype-checks/inventory.test.mjs` exits 0.
- [x] `node plans/prototype-checks/links.test.mjs` exits 0. The older
      `tests/project-links.test.mjs` was already red before this change: it
      predates `e57e110`, which moved the short-link check to
      `plans/prototype-checks/links.test.mjs` and dropped bslosh, blunge and
      burn from the redirect alternation.
- [x] Local serve: `Live fire` at 1280 × 900 and 390 × 844, no horizontal
      overflow, header logo rendered at 26 px.
- [x] Blink `--all --audit` before deploy: title only, no image. After deploy:
      title, description, site, image (1280 × 640, 211,806 bytes), favicon,
      canonical and `summary_large_image` all resolve from their tags.
- [x] `node scripts/bflame-preview.mjs --verify` passes against
      `https://bloodstack.dev/bflame/`.

## Risks

- Headless WebGL2 can fall back to software or fail: the generator throws on a
  missing `Live fire` state instead of writing a blank card.
- The canvas capture can be tall; the card crops instead of resampling it.
- Adding a `<title>` and tags changes the page head only; the embed body and
  renderer hash stay identical.

## Result

Deployed from `560e05a`. `https://bloodstack.dev/bflame/` now serves the tags,
`/bflame/social-preview.png` serves 211,806 bytes equal to the local card, and
`/bflame/favicon.png` answers 200 `image/png`. The page head and header changed;
renderer, shaders and body controls are untouched.

## Rollback

Revert the commit and redeploy; `plans/prototype/bflame/` returns to the head it
had before, and the live preview falls back to the bare title.
