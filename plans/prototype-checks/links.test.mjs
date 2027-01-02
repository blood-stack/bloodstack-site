import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'

const read = path => readFileSync(new URL('../prototype/' + path, import.meta.url), 'utf8')

test('Every external link on the showcase opens in a new tab', () => {
  const html = read('index.html')
  const anchors = [...html.matchAll(/<a\b([^>]*)>/g)].map(match => match[1])
  const external = anchors.filter(attrs => /href="https?:\/\//.test(attrs))
  assert.ok(external.length > 30, 'the page still links out to every project')
  for (const attrs of external) {
    assert.match(attrs, /target="_blank"/, attrs)
    assert.match(attrs, /rel="noopener"/, attrs)
  }
})

test('Same-page links keep the current tab', () => {
  const html = read('index.html')
  const anchors = [...html.matchAll(/<a\b([^>]*)>/g)].map(match => match[1])
  const local = anchors.filter(attrs => /href="#/.test(attrs))
  assert.ok(local.length > 0, 'the index still uses in-page anchors')
  for (const attrs of local) assert.doesNotMatch(attrs, /target="_blank"/, attrs)
})

test('The Blink card sends the preview and its image to a new tab', () => {
  const viewer = read('blink/viewer.js')
  assert.match(viewer, /link\.target = '_blank'/)
  assert.match(viewer, /image\.target = '_blank'/)
})

// A demo directory is served at /<name>/, so the catalog short link may only
// claim the bare /<name> path. Putting the name in the short-link alternation
// sends /<name>/ into the landing page and breaks every embed of that demo.
test('Embedded demos are exempt from the catalog short links', () => {
  const cfg = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'))
  const short = cfg.redirects.find(rule => /^\/:project\(/.test(rule.source))
  const names = short.source.slice(short.source.indexOf('(') + 1, short.source.indexOf(')')).split('|')
  const html = read('index.html')
  const demos = [...html.matchAll(/href="\/([a-z0-9-]+)\/" target="_blank"/g)].map(m => m[1])
  assert.ok(demos.length >= 5, 'the page still embeds its demos')
  for (const name of demos) {
    assert.ok(!names.includes(name), `${name} is served at /${name}/ but the short links claim it`)
  }
})
