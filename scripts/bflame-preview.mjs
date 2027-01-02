// Compose plans/prototype/bflame/social-preview.png from the real fire renderer.
// Run: node scripts/bflame-preview.mjs
//      node scripts/bflame-preview.mjs --verify [url]
// Needs Google Chrome and a checkout whose package.json resolves @playwright/test;
// set PLAYWRIGHT_FROM=/path/to/checkout/package.json to point at it.
// Never invents UI: the flame is the shipped #fire canvas captured locally, and
// the mark is the vector logo the page itself serves.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../plans/prototype/', import.meta.url))
const out = fileURLToPath(new URL('../plans/prototype/bflame/social-preview.png', import.meta.url))
const archive = fileURLToPath(new URL('../assets/bflame-preview.png', import.meta.url))
const image = 'https://bloodstack.dev/bflame/social-preview.png'
const mark = readFileSync(new URL('../plans/prototype/bflame/mark.svg', import.meta.url))

if (process.argv.includes('--verify')) {
  await verify(process.argv[process.argv.indexOf('--verify') + 1] ?? 'https://bloodstack.dev/bflame/')
} else {
  await generate()
}

async function verify(url) {
  const page = await fetch(url)
  assert.equal(page.status, 200, page.url)
  const head = (await page.text()).split('</head>')[0]
  for (const tag of [
    'name="description"',
    'property="og:title"',
    'property="og:description"',
    'property="og:image" content="' + image + '"',
    'name="twitter:card" content="summary_large_image"',
    'name="twitter:image" content="' + image + '"',
    'rel="canonical" href="' + url + '"',
  ]) assert.ok(head.includes(tag), tag + ' missing or incorrect')
  assert.ok(/<title>[^<]+<\/title>/.test(head), 'title missing')
  const picture = await fetch(image)
  assert.equal(picture.status, 200, image)
  assert.match(picture.headers.get('content-type'), /^image\/png\b/)
  assert.ok(Buffer.from(await picture.arrayBuffer()).equals(readFileSync(out)), 'Published artwork differs')
  console.log('✅ ' + url + ' serves the verified bflame PNG')
}

async function generate() {
  const from = process.env.PLAYWRIGHT_FROM ?? '/home/kevin/coding/portfolio-site/package.json'
  const { chromium } = createRequire(from)('@playwright/test')
  const types = { '.html': 'text/html', '.wasm': 'application/wasm', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' }

  const server = createServer(async (req, res) => {
    const path = normalize(new URL(req.url, 'http://x').pathname)
    try {
      const body = await readFile(join(root, path === '/' ? 'index.html' : path))
      res.writeHead(200, { 'content-type': types[extname(path)] ?? 'text/html' }).end(body)
    } catch { res.writeHead(404).end() }
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-gpu', '--use-angle=gl', '--disable-dev-shm-usage'] })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 })
    await page.goto(`http://127.0.0.1:${server.address().port}/bflame/index.html`)
    await page.waitForFunction(() => document.querySelector('#status')?.textContent === 'Live fire', null, { timeout: 20000 })
    // Let the fire grow a full silhouette before the still.
    await page.waitForTimeout(1800)
    const frames = await page.evaluate(() => window.__frames ?? 0)
    const shot = await page.locator('#fire').screenshot({ type: 'png' })
    console.log(`fire captured${frames ? ' after ' + frames + ' frames' : ''} (${shot.length} bytes)`)

    const font = name => `data:font/woff2;base64,${readFileSync(join(root, 'fonts', name)).toString('base64')}`
    const card = await browser.newPage({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: 1 })
    await card.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: Hack; src: url(${font('hack-regular.woff2')}) format("woff2"); font-weight: 400 }
@font-face { font-family: Hack; src: url(${font('hack-bold.woff2')}) format("woff2"); font-weight: 700 }
:root { --ground: #0a0a0a; --rule: #343230; --red: #ea2a43; --red-text: #ff4258; --ink: #f4f2ee; --body: #a8a5a0 }
* { box-sizing: border-box; margin: 0 }
body { width: 1280px; height: 640px; overflow: hidden; background: var(--ground); color: var(--body);
  display: grid; grid-template-columns: 560px 1fr; font: 400 17px/1.6 Hack, monospace }
.brand { padding: 40px; display: flex; flex-direction: column; min-width: 0 }
.kicker { font: 700 13px/1.3 Hack, monospace; letter-spacing: .1em; text-transform: uppercase; color: var(--ink) }
.kicker b { color: var(--red-text) }
.mark { width: 132px; height: 132px; margin: 22px 0 0 }
.mark img { display: block; width: 100%; height: 100% }
h1 { font: 700 60px/1 Hack, monospace; letter-spacing: -.04em; color: var(--ink); margin-top: 14px }
.pitch { margin-top: 12px; font: 700 30px/1.2 Hack, monospace; color: var(--ink) }
.pitch em { font-style: normal; color: var(--red-text) }
.note { margin-top: 8px; font-size: 17px; color: var(--body) }
.urls { margin-top: auto; display: grid; gap: 3px }
.urls .play { font: 700 19px/1.4 Hack, monospace; color: var(--red-text) }
.urls .by { font-size: 15px; color: var(--body) }
.fire { border-left: 1px solid var(--rule); min-width: 0 }
.fire img { display: block; width: 100%; height: 100%; object-fit: cover }
</style></head><body>
<div class="brand">
  <p class="kicker"><b>Blood</b> / Wasm + WebGL 2</p>
  <div class="mark"><img src="data:image/svg+xml;base64,${Buffer.from(mark).toString('base64')}" alt=""></div>
  <h1>bflame</h1>
  <p class="pitch">Stir a <em>live fire</em>.</p>
  <p class="note">Drag the flames, then tune the air.</p>
  <div class="urls"><p class="play">bloodstack.dev/bflame</p><p class="by">by Kevin Mok</p></div>
</div>
<div class="fire"><img src="data:image/png;base64,${Buffer.from(shot).toString('base64')}" alt=""></div>
</body></html>`)
    await card.evaluate(() => document.fonts.ready)
    const layout = await card.evaluate(() => {
      const box = id => {
        const r = document.querySelector(id).getBoundingClientRect()
        return { right: r.right, bottom: r.bottom, width: r.width, height: r.height }
      }
      return { title: box('h1'), urls: box('.urls'), fire: box('.fire img'), wide: document.documentElement.scrollWidth, tall: document.documentElement.scrollHeight }
    })
    assert.ok(layout.title.width > 200 && layout.title.height > 40, 'wordmark rendered: ' + JSON.stringify(layout.title))
    assert.ok(layout.fire.width >= 719, 'fire column: ' + layout.fire.width)
    assert.equal(layout.fire.height, 640, 'fire column')
    assert.ok(layout.urls.bottom <= 620 && layout.urls.right <= 560, 'brand block inside its column: ' + JSON.stringify(layout))
    assert.equal(layout.wide, 1280)
    assert.equal(layout.tall, 640)
    let png = await card.screenshot({ type: 'png' })
    if (png.length > 1048576) {
      const raw = '/tmp/opencode/bflame-card-raw.png', quantized = '/tmp/opencode/bflame-card-quant.png'
      writeFileSync(raw, png)
      execFileSync('convert', [raw, '-colors', '220', '-dither', 'FloydSteinberg', '-strip', 'PNG8:' + quantized])
      png = readFileSync(quantized)
    }
    assert.ok(png.length < 1048576, 'card under 1 MB, got ' + png.length)
    writeFileSync(out, png)
    writeFileSync(archive, png)
    // The tab icon and the touch icon are the same vector mark, rasterized here
    // so both the page and the card ship from one artwork.
    const icon = readFileSync(new URL('../plans/prototype/bflame/favicon.svg', import.meta.url))
    for (const [size, name] of [[512, 'favicon.png'], [180, 'apple-touch-icon.png']]) {
      const iconPage = await browser.newPage({ viewport: { width: size, height: size } })
      await iconPage.setContent(`<!doctype html><html><head><style>html,body{margin:0;width:${size}px;height:${size}px;background:#151317}img{display:block;width:${size}px;height:${size}px}</style></head><body><img src="data:image/svg+xml;base64,${icon.toString('base64')}"></body></html>`)
      await iconPage.screenshot({ path: fileURLToPath(new URL('../plans/prototype/bflame/' + name, import.meta.url)) })
      await iconPage.close()
    }
    console.log(`wrote ${out} and ${archive} (${png.length} bytes), plus favicon.png and apple-touch-icon.png`)
  } finally {
    await browser.close()
    server.close()
  }
}
