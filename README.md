# Bloodstack

**The showcase for 37 projects built with and around [Blood](https://github.com/anomalyco/blood):
two games that run in the browser, native tools you can watch as demos, and a source link for
every project.**

[Open bloodstack.dev](https://bloodstack.dev/) · [Play Bullet](https://bloodstack.dev/#bullet) ·
[Play Brightwick](https://bloodstack.dev/#brightwick) · [Compare frame rates](https://bloodstack.dev/#bvid) ·
[Manual checks](docs/smoke-tests.md)

![Bloodstack's project links over the ruby fluid background](assets/social-preview.png)

*The site's generated social card: the wordmark over the fluid background, written by
`scripts/social-preview.mjs`, not a screenshot of a browser session.*

Kevin Mok's independent showcase covers 37 projects with commits by Kevin Mok. Public repositories
live in the [Blood Stack GitHub organization](https://github.com/blood-stack); the
[official language site](https://blood-lang.org/) belongs to the Blood project. It exists so a
pre-alpha language can be judged by working software rather than by a claim: Brightwick and Bullet
run their full games, the terminal tools run in the browser as demos, and every benchmark figure
links to the project source and describes a native run.

Two kinds of surface, stated plainly: **the simulated tools use sample data** and never launch shells,
capture your screen, modify files or contact an agent; **the games are the real builds**, compiled to
WebAssembly.

## What you can do today

| Try it | What happens |
|---|---|
| [Play Bullet](https://bloodstack.dev/bullet) | Full-screen rooftop shooter with a slow-motion shot across the valley. Click to skip the opening, move the mouse to aim, right-click to zoom, Q or the upper-right selector for Auto/Low/Medium/High/Epic. Auto tunes render resolution in 10% steps before dropping shadows or effects. Sound starts muted. |
| Play Brightwick | Walk with WASD or the thumbstick, press E or tap the chat button near a companion. Select **Play brightwick** or **Play bullet** to load a game in a frame; both need WebGL2, and closing one or opening the other unloads it and discards progress. Each also opens in a new tab. |
| Use the index | Each project has a stable fragment such as `#bond`. The numbered index opens in a drawer below 640 px, sits above the projects through 1920 px, and stays a scrolling sidebar above 1920 px. **00 landing** returns to the hero (`#top`), **01–32** jump to a project, Escape returns focus to the drawer button, and Back and Forward revisit selections. |
| Try Blink | [Blink](https://bloodstack.dev/blink) starts on bloodstack.dev: enter a public URL, switch among five estimated cards with the tabs or keys 1–5, edit a field and watch it refetch, expand Audit, and copy the escaped meta tags. |
| Move the background | Drag to feed Blood's `fluid.wasm` through WebGL2; native scrolling pauses the fluid until the page settles, and reduced motion stops the logo reflection and starts the video paused. |

## Projects

| Project | Try it |
|---|---|
| [Bullet](https://github.com/blood-stack/bullet) | Aim from the rooftop and follow each lethal shot in slow motion. |
| [brightwick](https://github.com/blood-stack/brightwick) | In Brightwick 4.3, press T and choose Living room to hear Whisper My Name. Press B then 7 to dance with the family. |
| [bvid](https://github.com/blood-stack/bvid) | Pause the video simulation and advance 100 ms to compare the two frame counts. |
| [bond](https://github.com/blood-stack/bond) | Zoom the photo wall, then fit all 24 tiles. |
| [Bloodstack](https://github.com/blood-stack/bloodstack) | Adjust and reset the live fluid background. |
| [boutme](https://github.com/blood-stack/boutme) | Split the terminal in a sample of the [portfolio desktop](https://kevin-mok.com/). |
| [blink](https://bloodstack.dev/blink/) | Compare five platform link cards for a public URL, edit the fields and copy the winning meta tags. |
| [burst](https://github.com/blood-stack/burst) | Drag a region or select the notes to simulate a PNG or a timed WebM. |
| [beam](https://github.com/blood-stack/beam) | Toggle shadows and corner rounding in a compositor prototype. |
| [bps](https://github.com/blood-stack/bps) | Switch between page load, video and idle. Pause the CPU wave to compare the simulated workloads. |
| [bitty](https://github.com/blood-stack/bitty) | Open a terminal pane, cycle focus and close the active shell. |
| [bmux](https://github.com/blood-stack/bmux) | Map two panes' image IDs to separate slots in the outer terminal. |
| [banger](https://github.com/blood-stack/banger) | Browse a sample directory with j and k to preview pictures and code. |
| [blooddisk](https://github.com/blood-stack/blooddisk) | Compare allocated space with the fork's apparent-size fallback for phones. |
| [board](https://github.com/blood-stack/board) | Replay a swipe, undo a whole word and compare Backspace after choosing a suggestion. |
| [bar](https://github.com/blood-stack/bar) | Switch i3 workspaces and change the volume on three simulated panels. |
| [bite](https://github.com/blood-stack/bite) | Select a sample phrase and see the X11 selection and clipboard update together. |
| [burn](https://github.com/blood-stack/burn) | Change quota consumption halfway through a usage window, or open the [web dashboard demo](https://bloodstack.dev/burn/). |
| [bring](https://github.com/blood-stack/bring) | Retry a blocked task, approve the merge and compare both log readers. |
| [brash](https://github.com/blood-stack/brash) | Compare the paste repair prototype at 40 and 80 columns. |
| [blitzcord](https://github.com/blood-stack/blitzcord) | Schedule a reminder and advance the sample clock. |
| [bls](https://github.com/blood-stack/bls) | Reveal hidden files and sort by size. Emoji and colors identify file types. |
| [behold](https://github.com/blood-stack/behold) | Jump between highlighted search matches in a short file. |
| [bsrc](https://github.com/blood-stack/bsrc) | Toggle the core library in the color terminal report to compare line counts. |
| [bouncer](https://github.com/blood-stack/bouncer) | Compare simulated i3 and Ubuntu recovery actions. |
| [bssh](https://github.com/blood-stack/bssh) | Disconnect the phone while the PC builds, then replay missed output. |
| [booker](https://github.com/blood-stack/booker) | Reconnect a phone to preview a proposed offline calendar sync. |
| [bmoi](https://github.com/blood-stack/bmoi) | Edit both dotfiles and see which copy wins and which gets backed up. |
| [Beat](https://github.com/blood-stack/beat) | [Read a GitHub contribution activity calendar](https://bloodstack.dev/beat/), then make a dated contribution poster and download a 1080p60 loop or PNG. |
| [bnoti](https://github.com/blood-stack/bnoti) | Send a note, close one or close all, and pause the simulated dunst popup queue. |
| [bdragon](https://github.com/blood-stack/bdragon) | Browse three pictures in a popup, then drag them all onto a drop box. |
| [bslosh](https://github.com/blood-stack/bslosh) | [Drag a finger through eight dyed liquids](https://bloodstack.dev/bslosh/); the velocity field folds and mixes the colours. |
| [bpdf](https://github.com/blood-stack/bpdf) | Walk a PDF page from stream filters to the glyph cache, then read which cards are still missing. |
| [bskills](https://github.com/blood-stack/bskills) | Pick one of nine agent skills and read the project file that proves each rule. |
| [bspotify](https://github.com/blood-stack/bspotify) | Run the sample stopwatch: seven seconds heard in seventeen, and a replayed play costs nothing. |
| [blunge](https://github.com/blood-stack/blunge) | [Play the blade arena](https://bloodstack.dev/blunge/): click a sentry to launch, then parry a bolt. |
| [bflame](https://bloodstack.dev/bflame/) | [Stir the live fire](https://bloodstack.dev/bflame/): tune wind and gusts, then drag across the flames. |

![Phone disconnected while the PC runs a build](screenshots/phone-bssh.png)

*The `#bssh` demo at phone width: a phone card waiting at line 0, a PC card holding process 459559,
build output, and a reconnect button. It is a simulation, and this capture predates the catalog
growing, so its header still reads 20 projects.*

## How it works

| Piece | Where it lives | What it does |
|---|---|---|
| The site | `plans/prototype/` | Static HTML keeps project descriptions and source links available at load time; CSS and ES modules give the layout, controls and demos with no framework or build step. |
| Page behaviour | `plans/prototype/app.js`, `catalog.js` | The drawer and the original demos; `catalog.js` handles the remaining projects, and the folder preview highlights Python, JSON and Markdown locally. |
| Blink | `blink/index.html`, `lib/blink-viewer.mjs`, `lib/blink-guard.mjs` | The standalone viewer loads five cards from `/api/preview`, escaped tags from `/api/meta` and guarded images from `/api/image`; the viewer holds the tag and platform rules and the guard pins every public destination. |
| Background | `plans/prototype/background.js` | Draws Blood's `fluid.wasm` through WebGL2; desktop drags feed it and scrolling pauses it. |
| Games | `plans/prototype/bullet/`, Vercel redirect for Brightwick | Bullet ships from this repository; Vercel forwards `/brightwick` to the standalone game, so publishing there updates both URLs without redeploying. |
| Short links | `vercel.json` | Each catalog name has one, so `/bvid` opens `/#bvid`; Blink, Brightwick, Bullet, bslosh, blunge and bflame open standalone and `/boutme` opens the portfolio at kevin-mok.com. |
| Hosting | `vercel.json` and `/api/*` | Publishes the static directory and proxies link previews in the same deployment, so no second service needs keeping alive. |

## Run and verify

Node 22 and pnpm; the server needs no package installation. It binds `0.0.0.0` and picks a free port
starting at 3000, so with Tailscale connected the printed phone URL works over mobile data.

```sh
pnpm start
node --test plans/prototype-checks/*.test.mjs
node plans/prototype-checks/demos.mjs
node plans/prototype-checks/catalog.mjs
node plans/prototype-checks/sidebar.mjs
node plans/prototype-checks/hack.mjs
node plans/prototype-checks/selection.mjs
node plans/prototype-checks/wheel.mjs
node plans/prototype-checks/waves.mjs
node --test tests/blink.test.mjs tests/blink-viewer.test.mjs
```

Browser checks need Google Chrome and `PLAYWRIGHT_FROM` set to the absolute path of a package.json
that resolves `@playwright/test`; each starts its own temporary server. Layout, demos, sidebar, wheel,
selection and wave behaviour are checked in a real browser, so CSS-only regressions fail locally
instead of in review. To refresh screenshots run `node plans/prototype-checks/screenshots.mjs`; the
social preview generator is `node scripts/social-preview.mjs`, and
`node scripts/profile-shots.mjs <dir>` captures the organization profile previews from the same page.
`node scripts/profile-gifs.mjs <dir>` records the looping GIFs of the featured three from their live
demo URLs; it needs Chrome, the GPU angle flags it sets, and ffmpeg.

## Honest limits

- The simulated tools are demos over sample data. They never launch shells, capture a screen, modify
  files or contact an agent.
- The standalone Blink viewer needs the Vercel functions. They read up to 512 KiB of public HTTP(S)
  HTML on default ports, follow up to four redirects, and proxy only PNG, JPEG or WebP images up to
  8 MiB; JavaScript-only pages and sites blocking automated requests may have incomplete previews.
- Games need WebGL2. Closing a frame-embedded game discards its progress.
- No licence file covers this page's own code. The fluid, its drawing code and the ink and stamp
  styling come from Blood's site ([MIT, Copyright (c) 2026 Anomaly](plans/prototype/LICENSE-blood));
  Hack Regular and Bold are self-hosted with [the upstream notices](plans/prototype/fonts/LICENSE-Hack.md);
  the CC0 models and textures are credited in each project's own repo.

## Releasing and restoring deployments

Beat lives in `plans/prototype/beat/`, Bullet in `plans/prototype/bullet/`, bslosh in
`plans/prototype/bslosh/`, blunge in `plans/prototype/blunge/`, and bflame in `plans/prototype/bflame/`.
bflame is one self-contained page generated from the Blood Fire renderer and lives in
[blood-stack/bflame](https://github.com/blood-stack/bflame); `node scripts/bflame-page.mjs` copies it
from `../bflame`, adds the link-preview tags and the 1280x640 card plus the PNG icons, and `--verify`
compares the deployed bytes. Bullet and bslosh ship from
their sibling checkouts. Blunge's 97,631-byte `dist/index.html` is copied by
`node scripts/blunge-page.mjs`, which adds only the link-preview tags and the 1280x640 card; run it
with `--check` to prove the copy still matches the game page. From
the sibling
checkout run `node scripts/publish.mjs`, then `node scripts/publish.mjs --verify` after deployment to
compare every release file. Publish the game files and `social-preview.png` together, including the
WebAssembly, the compressed mesh pack and the three WebP textures.

The Vercel project `blood-home` tracks this repository on `main`; Blink and Bullet ship from here and
Brightwick runs on a separate project. If the link disappears, check the
[Vercel GitHub App](https://github.com/apps/vercel/installations/new) access, then in a checkout
linked to `blood-home`, with Python 3.10+ and the authenticated Vercel CLI:

```sh
scripts/executable_vercel-git --dry-run
scripts/executable_vercel-git
```

It connects the repository and never disconnects another one; check the next push with the
[production smoke test](docs/smoke-tests.md#production-delivery).
