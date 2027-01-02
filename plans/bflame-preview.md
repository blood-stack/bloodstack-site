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

- [ ] `node scripts/bflame-preview.mjs` writes both PNGs, 1280 × 640, under 1 MB.
- [ ] `node plans/prototype-checks/inventory.test.mjs` exits 0.
- [ ] `node --test tests/project-links.test.mjs` exits 0.
- [ ] Local `plans/prototype` serve shows the fire live at `/bflame/` and the
      image at `/bflame/social-preview.png`.
- [ ] Blink `--all --audit` before deploy: fields fall back; after deploy every
      field resolves and the card is served.
- [ ] `node scripts/bflame-preview.mjs --verify` passes against the live URL.

## Risks

- Headless WebGL2 can fall back to software or fail: the generator throws on a
  missing `Live fire` state instead of writing a blank card.
- The canvas capture can be tall; the card crops instead of resampling it.
- Adding a `<title>` and tags changes the page head only; the embed body and
  renderer hash stay identical.

## Result

Pending.

## Rollback

Revert the commit and redeploy; `plans/prototype/bflame/` returns to the head it
had before, and the live preview falls back to the bare title.
