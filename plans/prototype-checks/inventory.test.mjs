import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Projects with commits by Kevin Mok.
export const projects = [
  'bullet', 'brightwick', 'bvid', 'bond', 'bloodstack', 'boutme', 'blink',
  'burst', 'beam', 'bps',
  'bitty', 'bmux', 'banger', 'blooddisk', 'board', 'bar',
  'bite', 'burn', 'bring',
  'brash', 'blitzcord', 'bls', 'behold',
  'bsrc', 'bouncer', 'bssh', 'booker', 'bmoi', 'beat', 'bnoti', 'bdragon', 'bslosh',
  'bpdf', 'bskills', 'bspotify', 'blunge', 'bflame'
]

if (process.argv[1] === fileURLToPath(import.meta.url)) test('deep links, index and source attribution survive without JavaScript', () => {
  const html = readFileSync(new URL('../prototype/index.html', import.meta.url), 'utf8')
  assert.ok(html.includes('<link rel="canonical" href="https://bloodstack.dev/">'))
  assert.ok(html.includes('<meta property="og:url" content="https://bloodstack.dev/">'))
  const elsewhere = html.split('aria-label="Elsewhere">')[1].split('</nav>')[0]
  assert.deepEqual([...elsewhere.matchAll(/<a href="([^"]+)"/g)].map(m => m[1]),
    ['https://github.com/blood-stack', 'https://kevin-mok.com/', 'https://blood-lang.org/'])
  assert.equal(elsewhere.match(/target="_blank" rel="noopener"/g)?.length, 3)
  const lead = html.split('class="lead"')[1].split('</p>')[0]
  assert.deepEqual([...lead.matchAll(/href="#([^"]+)"/g)].map(m => m[1]), projects.slice(0, 3))
  const toc = html.split('id="toc"')[1].split('</nav>')[0]
  assert.deepEqual([...toc.matchAll(/href="#([^"]+)"/g)].map(m => m[1]), ['top', ...projects])
  assert.equal(toc.match(/<a target="_self"/g)?.length, projects.length + 1)
  const sections = [...html.matchAll(/<section class="project" id="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g)]
  assert.deepEqual(sections.map(m => m[1]), projects)
  for (const [, id, section] of sections) {
    const source = id === 'blink' ? '/blink/' : id === 'bflame' ? '/bflame/' : 'https://github.com/blood-stack/' + id
    assert.ok(section.includes('href="' + source + '"'), id)
    assert.ok(section.includes('href="#' + id + '"'), id)
  }
  assert.deepEqual(sections.map(m => m[2].match(/class="edition">(\d+)/)?.[1]),
    projects.map((_, i) => String(i + 1).padStart(2, '0')))
  assert.ok(sections.find(m => m[1] === 'brightwick')[2].includes('href="/brightwick/"'))
  const bullet = sections.find(m => m[1] === 'bullet')[2]
  assert.ok(bullet.includes('href="/bullet/" target="_blank" rel="noopener"'))
  assert.match(bullet, /<iframe title="[^"]+" hidden>/)
  assert.match(bullet, /<img src="bullet.jpg".*loading="lazy"/)
  assert.ok(sections.find(m => m[1] === 'blooddisk')[2].includes('href="https://github.com/TibixDev/blooddisk"'))
  assert.ok(sections.find(m => m[1] === 'boutme')[2].includes('href="https://kevin-mok.com/"'))
  assert.doesNotMatch(html, /href="#blood"|github.com\/blood-stack\/blink"/)
  for (const tag of ['<title>', 'name="description"', 'property="og:description"', 'class="lead"', 'class="toc-count"', 'class="toc-label"']) {
    assert.ok(html.split(tag)[1].split('<')[0].includes(projects.length + ' projects'), tag)
  }
})

if (process.argv[1] === fileURLToPath(import.meta.url)) test('Brightwick keeps relative assets under its own path', () => {
  const config = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url)))
  const redirect = config.redirects.find(rule => rule.source === '/brightwick')
  assert.equal(redirect?.destination, '/brightwick/')
  assert.equal(config.rewrites.find(rule => rule.source === '/brightwick/')?.destination, 'https://brightwick-hp.vercel.app/')
  const game = config.rewrites.find(rule => rule.source === '/brightwick/:path*')
  assert.equal(game?.destination, 'https://brightwick-hp.vercel.app/:path*')
})
