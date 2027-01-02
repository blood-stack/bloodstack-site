// Copy the bflame studio page into the showcase and add its live-preview tags.
// Run: node scripts/bflame-page.mjs [--check | --verify [url]]
// The page, the 1280x640 card and the icons are owned by ../bflame; this only
// points the page at the site fonts, adds the tags and copies the artwork.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const studio = fileURLToPath(new URL('../../bflame/', import.meta.url))
const dir = fileURLToPath(new URL('../plans/prototype/bflame/', import.meta.url))
const page = dir + 'index.html'
const image = 'https://bloodstack.dev/bflame/social-preview.png'
const copied = ['social-preview.png', 'favicon.png', 'apple-touch-icon.png']

const tags = `<meta property="og:title" content="bflame — Blood Fire flame studio">
<meta property="og:description" content="A live flame studio in WebAssembly and WebGL2. Drag the flames, then change the wind.">
<meta property="og:type" content="website">
<meta property="og:site_name" content="bloodstack">
<meta property="og:url" content="https://bloodstack.dev/bflame/">
<meta property="og:image" content="${image}">
<meta property="og:image:width" content="1280">
<meta property="og:image:height" content="640">
<meta property="og:image:alt" content="A live flame render beside the bflame studio controls">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${image}">
<link rel="canonical" href="https://bloodstack.dev/bflame/">`

function build() {
  const html = readFileSync(studio + 'index.html', 'utf8')
  const anchor = '<meta name="description"'
  const line = html.split('\n').find(line => line.startsWith(anchor))
  assert.ok(line, 'description anchor moved in the studio page')
  return html
    .replace('url(fonts/hack-regular.woff2)', 'url(../fonts/hack-regular.woff2)')
    .replace('url(fonts/hack-bold.woff2)', 'url(../fonts/hack-bold.woff2)')
    .replace(line, line + '\n' + tags)
}

if (process.argv.includes('--check')) {
  assert.equal(readFileSync(page, 'utf8'), build(), 'plans/prototype/bflame/index.html differs from the studio page plus tags')
  for (const name of copied) {
    assert.ok(readFileSync(dir + name).equals(readFileSync(studio + (name === 'social-preview.png' ? 'assets/' : '') + name)), name + ' differs from ../bflame')
  }
  console.log('✅ ' + page + ' is the studio page plus the link-preview tags')
} else if (process.argv.includes('--verify')) {
  await verify(process.argv[process.argv.indexOf('--verify') + 1] ?? 'https://bloodstack.dev/bflame/')
} else {
  mkdirSync(dir, { recursive: true })
  writeFileSync(page, build())
  for (const name of copied) {
    writeFileSync(dir + name, readFileSync(studio + (name === 'social-preview.png' ? 'assets/' : '') + name))
  }
  console.log('📦 ' + page + ', ' + copied.length + ' artwork files written from ../bflame')
}

async function verify(url) {
  const response = await fetch(url)
  assert.equal(response.status, 200, response.url)
  const head = (await response.text()).split('</head>')[0]
  for (const tag of [
    'name="description"',
    'property="og:title"',
    'property="og:description"',
    'property="og:image" content="' + image + '"',
    'name="twitter:card" content="summary_large_image"',
    'name="twitter:image" content="' + image + '"',
    'rel="canonical" href="' + url + '"',
  ]) assert.ok(head.includes(tag), tag + ' missing or incorrect')
  const picture = await fetch(image)
  assert.equal(picture.status, 200, image)
  assert.match(picture.headers.get('content-type'), /^image\/png\b/)
  assert.ok(Buffer.from(await picture.arrayBuffer()).equals(readFileSync(dir + 'social-preview.png')), 'Published artwork differs')
  console.log('✅ ' + url + ' serves the verified bflame PNG')
}
