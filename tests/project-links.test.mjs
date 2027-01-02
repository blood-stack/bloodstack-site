import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const { redirects } = JSON.parse(readFileSync('vercel.json', 'utf8'))
const html = readFileSync('plans/prototype/index.html', 'utf8')

test('short links cover the catalog without intercepting standalone demos', () => {
  const sections = [...html.matchAll(/<section class="project" id="([^"]+)"[^>]*>/g)]
    .map(([, id]) => id).filter(id => !['brightwick', 'bullet', 'blink', 'boutme', 'beat', 'bflame'].includes(id))
  const rule = redirects.find(r => r.destination === '/#:project')
  assert.ok(rule, 'missing catalog redirect')
  assert.equal(rule.source, '/:project(' + sections.sort().join('|') + ')(/?)')
  assert.equal(redirects.find(r => r.source === '/boutme(/?)')?.destination, 'https://kevin-mok.com/')
})
