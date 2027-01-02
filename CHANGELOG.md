# Changelog

## 1.1.3 — 2027-01-02

- Publish bflame as [blood-stack/bflame](https://github.com/blood-stack/bflame) and point the catalog source link at the repository.
- Copy the studio page, the 1280x640 card and the icons from `../bflame` with `node scripts/bflame-page.mjs`; `--check` and `--verify` prove the copy and the live bytes.
## 1.1.2 — 2027-01-02

- Give bflame a real link preview: description, Open Graph and Twitter tags, a canonical URL, and a 512 px PNG favicon with a touch icon.
- Add `scripts/bflame-preview.mjs`, which captures the real fire canvas and writes the 1280x640 card, the icons, and a `--verify` live byte check.
- Draw the bflame mark as one flat tessellated flame and put it in the page header.

## 1.1.1 — 2027-01-02

- Serve `/bslosh/`, `/blunge/` and `/burn/` from their demo directories: the short-link alternation had claimed those names, so every embed of those demos was redirected to the landing page.
- Add a links test that fails when a demo directory is claimed by the catalog short links.

## 1.1.0 — 2027-01-02

- Add bflame as project 37: a live Blood Fire embed with baked OVO text, wind and gust sliders, and drag stirring.
- Point the bflame source link at its standalone demo; the inventory and short-link tests carry the bflame exception.
- Regenerate the social card for 37 projects and document the embed in the README.
