// node test/compare-baseline.mjs previous.jsonl current.jsonl
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

function results(file) {
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const host = rows[0].host
  assert.ok(host && rows.every(row => row.host === host), 'Use one host per file')
  const values = new Map()
  for (const scenario of ['idle', 'gallery', 'board']) {
    const group = rows.filter(row => row.scenario === scenario)
    assert.ok(group.length >= 3 && new Set(group.map(r => r.run)).size === group.length,
      'Need three or more distinct runs per scenario')
    const metrics = ['readyMs', 'loadBytes', 'loadCpuMs', 'serverMiB', 'idleCpuPct', 'idleBytes']
    if (scenario === 'board') metrics.push('panP50Ms', 'panP95Ms')
    for (const metric of metrics) {
      const samples = group.map(row => row[metric]).sort((a, b) => a - b)
      assert.ok(samples.every(n => Number.isFinite(n) && n >= 0), 'Invalid ' + metric)
      values.set(scenario + '.' + metric, samples)
    }
  }
  return { host, values }
}

const median = a => (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2
const baseline = results(process.argv[2]), current = results(process.argv[3])
assert.equal(current.host, baseline.host, 'Compare runs on the same machine')
for (const [name, samples] of current.values) {
  const prior = median(baseline.values.get(name))
  const count = samples.filter(n => n > prior * 1.1).length
  if (count <= samples.length / 2) continue
  const now = median(samples)
  const change = prior ? '+' + ((now / prior - 1) * 100).toFixed(1) + '%' : 'above zero'
  console.log(`${name} ${prior} → ${now} (${change}, ${count}/${samples.length} runs)`)
  process.exitCode = 1
}
if (!process.exitCode) console.log('No repeated increase above 10%')
