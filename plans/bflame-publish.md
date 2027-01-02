# Publish bflame as a repository

bflame shipped as project 37 inside bloodstack with no owning repository: the
catalog source link pointed at the hosted demo, and the page, card and icons
lived only in the site. Publish `blood-stack/bflame`, move the studio page and
its artwork into it, and make the site copy a checked copy of the repository.

## Scope

- `blood-stack/bflame`: `index.html` (the studio page, site fonts made local),
  `mark.png` cropped from the supplied logo, favicon and touch icons,
  `scripts/social-preview.mjs` (card, screenshot and `--verify`), `README.md`,
  `CHANGELOG.md`, `fonts/`, and the delivered Blood Fire bundle under
  `bflame-demo/`.
- `bloodstack/scripts/bflame-page.mjs`: copies the page and artwork from
  `../bflame`, points the fonts at the site, adds the preview tags; `--check`
  and `--verify` prove the copy and the live bytes.
- Catalog: the bflame source link becomes
  `https://github.com/blood-stack/bflame`; the inventory test drops its
  `/bflame/` exception. README and `CHANGELOG.md` 1.1.3.

## Assumptions

- The repository owns the page; the site serves a copy, as blunge does
  (`scripts/blunge-page.mjs`).
- The supplied logo is used directly: `mark.png` is a square crop of the flame
  from `assets/logo.jpg`, and the icons are the same crop with a rounded plate.
- Visibility is public, matching the other published Blood apps. Two docs that
  named local machine paths were scrubbed before the push.

## Verification

- [x] `node scripts/social-preview.mjs` wrote the 1280 × 640 card (217,238
      bytes), `assets/screenshot.png` (1280 × 1120) and the cropped mark.
- [x] `node scripts/bflame-page.mjs --check` passes in bloodstack.
- [x] `node plans/prototype-checks/inventory.test.mjs` and `links.test.mjs` exit 0.
- [x] `gh repo view blood-stack/bflame`: PUBLIC, homepage
      `https://bloodstack.dev/bflame/`, six topics, first push `f30740d`.
- [x] Blink `--all --audit`: the repo card resolves from GitHub (1200 × 600);
      `bloodstack.dev/bflame/` resolves every field and serves the 1280 × 640
      card.
- [x] `node scripts/bflame-page.mjs --verify` matches the live card bytes.

## Risks

- The page now has two copies; `--check` is the only guard against drift.
- The card's `object-fit: cover` crop hides the canvas corners.
- Deleting the old SVGs leaves only raster artwork; the 512 px icons downscale.

## Result

Deployed from `78dabc4`; the repository is `blood-stack/bflame` at `7bfacbf`.
The catalog source link points at GitHub, the site page is a checked copy of the
repository page, and the live card is 217,238 bytes equal to
`../bflame/assets/social-preview.png`.

## Rollback

Revert the bloodstack commit and restore `plans/prototype/bflame/`; delete the
repository only on request.
