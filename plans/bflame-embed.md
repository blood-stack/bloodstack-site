# Add the Blood Fire embed

Add bflame to the Bloodstack catalog as project 37, with a compact live demo page
built from the real Blood Fire renderer: baked "OVO" text, drag stirring, and
wind plus gust sliders only. Then refresh the catalog surfaces and deploy.

## Scope

- New `plans/prototype/bflame/index.html`: self-contained WebAssembly plus
  WebGL2 page. Core renderer copied verbatim from the Blood Fire demo
  (`Blood-Fire.html`, sha256 `49c3484d21640b86bd94668f0afb059bddb68741cfa352734097a71f1b0d87d1`).
  Only the shell, the baked word and two sliders are new.
- `plans/prototype/index.html`: project 37 rail, live iframe body, TOC entry,
  count strings 36 -> 37 (title, description, og:description, lead, TOC count,
  TOC label).
- `plans/prototype/catalog.css`: iframe height for `#bflame`.
- `plans/prototype-checks/inventory.test.mjs`: `projects` gains `bflame`; source
  link exception points at `/bflame/` because no public repository exists.
- `tests/project-links.test.mjs`: `bflame` joins the standalone-demo exemptions,
  so the short-link rule does not try to redirect `/bflame/` into `/#bflame`.
- `vercel.json`: `/bflame` -> `/bflame/` redirect.
- `README.md`: 36 -> 37 and one table row.
- `package.json` 1.0.0 -> 1.1.0 plus new `CHANGELOG.md`.
- `plans/prototype/social-preview.png` and `assets/social-preview.png`: regenerated
  by `scripts/social-preview.mjs` from the real header (count changes).

Featured three stay bullet, brightwick, bvid. Hero lead links unchanged apart
from the count.

## Assumptions

- bflame is a demo, not a repository, so its source link is the live page.
- The demo page is copied into the site; it is not an iframe of the local
  bflame server, which would be unreachable in production.
- Minimal controls: wind and gust. Updraft stays at the demo default 0.22 and
  shelter at 0.

## Verification

- [x] `node plans/prototype-checks/inventory.test.mjs` exits 0.
- [x] `node --test tests/project-links.test.mjs` exits 0.
- [x] `node scripts/social-preview.mjs` writes both cards.
- [x] Browser: `/bflame/` reaches `Live fire`, 93,894 pixels changed in 0.6 s,
      wind and gust outputs update, drag changed 89,605 pixels.
- [x] `/` TOC shows 37 entries, `#bflame` iframe reaches `Live fire` at 94 -> 151
      frames in 1.2 s in GTX 1070 Chrome, and 390 px width has no overflow.
- [x] Blink audit before and after deploy: every field resolves from its tag, card 226,837 bytes.
- [x] Live card byte-match (sha256 `73f5749…3448c`) and `bloodstack.dev/bflame/` serves the pushed page byte for byte; 37-project score at commit `133763d`.

## Risks

- Copying the renderer can drift from the source demo: the page header records
  the source hash.
- A second WebGL2 context runs beside the site fluid; it pauses offscreen and
  on hidden tabs.
- Vercel build must finish before the live checks.

## Result

Deployed from `133763d`. Live `#bflame` iframe reached `Live fire` and advanced
90 -> 124 frames in 1.2 s with two sliders; the standalone page advanced 94 -> 151
frames locally. Drag stirring and the 93,894-pixel animation were measured on the
standalone page before deploy; the live copy is byte-identical.

## Rollback

Revert the feature commit and redeploy. Deleting `plans/prototype/bflame/` and
the section restores the 36-project catalog.
