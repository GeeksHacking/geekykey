import assert from 'node:assert/strict'
import { Miniflare } from 'miniflare'

const base = {
  issuer: 'https://issuer.invalid',
  subject: 'user-0000',
  event: 'alpha',
  op: 'op-0',
  item: 'item-0',
}
async function run(test) {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'worker.mjs',
    compatibilityDate: '2025-09-01',
    d1Databases: ['DB'],
  })
  async function call(action, params = {}) {
    const start = performance.now()
    const res = await mf.dispatchFetch('http://trial.invalid', {
      method: 'POST',
      body: JSON.stringify({ ...base, action, ...params }),
    })
    if (!res.ok) throw Error(await res.text())
    const result = await res.json()
    return { ...result, ms: performance.now() - start }
  }
  try {
    await test(call, (await call('init')).size)
  } finally {
    await mf.dispose()
  }
}

const many = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)))
const counts = async (call) => (await call('counts')).data.map(([row]) => row.n)
function stats(rows) {
  const times = rows.map((r) => r.ms).sort((a, b) => a - b)
  const sum = (i) => rows.flatMap((r) => r.metrics).reduce((s, m) => s + m[i], 0)
  return {
    requests: rows.length,
    reads: sum(0),
    writes: sum(1),
    ms_p50_p95_p99_max: [0.5, 0.95, 0.99, 1].map(
      (p) => +times[Math.ceil(times.length * p) - 1].toFixed(2),
    ),
  }
}

await run(async (call) => {
  assert.equal((await call('grant', { fail: true })).status, 'rollback')
  assert.deepEqual(await counts(call), [0, 0, 0])
  const duplicates = await many(32, () => call('grant'))
  assert.equal(new Set(duplicates.map((r) => r.receipt)).size, 1)
  assert.equal(duplicates.filter((r) => r.status === 'new').length, 1)
  assert.equal(duplicates.filter((r) => r.status === 'retry').length, 31)
  assert.deepEqual(await counts(call), [1, 1, 1])
  for (const changed of [{ item: 'other' }, { subject: 'other' }, { issuer: 'other' }]) {
    const result = await call('grant', changed)
    assert.equal(result.status, 'conflict')
    assert.equal(result.receipt, undefined)
  }
  assert.deepEqual(await counts(call), [1, 1, 1])
  const distinct = await many(100, (i) => call('grant', { op: 'burst-' + i, item: 'b' + i }))
  assert(distinct.every((r) => r.status === 'new'))
  const [first, second, award] = await Promise.all([
    call('save', { revision: 0, layout: 1 }),
    call('save', { revision: 0, layout: 2 }),
    call('grant', { op: 'race', item: 'race' }),
  ])
  assert.deepEqual([first.status, second.status].sort(), ['ok', 'rejected'])
  assert.equal(award.status, 'new')
  assert.equal((await call('save', { revision: 0, layout: 3 })).status, 'rejected')
  for (const changed of [{ issuer: 'other' }, { subject: 'other' }, { event: 'beta' }]) {
    assert.deepEqual((await call('read', changed)).data, [[], []])
    assert.equal((await call('save', { ...changed, revision: 0, layout: 4 })).status, 'rejected')
    const other = await call('grant', {
      ...changed,
      op: changed.event ? base.op : JSON.stringify(changed),
      item: 'other',
    })
    assert.equal(other.status, 'new')
    assert.equal((await call('save', { ...changed, revision: 0, layout: 4 })).status, 'rejected')
    assert.equal((await call('read', changed)).data[1].length, 1)
  }
  const [[room], grants] = (await call('read')).data
  assert.deepEqual(room, {
    revision: 1,
    layout: JSON.stringify([{ item: base.item, x: first.status === 'ok' ? 1 : 2 }]),
  })
  assert.equal(grants.length, 102)
  assert.deepEqual(
    new Set(grants.map((g) => g.item)),
    new Set([base.item, 'race', ...distinct.map((_, i) => 'b' + i)]),
  )
  assert.equal((await call('grant')).receipt, duplicates[0].receipt)
  assert.deepEqual((await call('picker')).data[0].map((r) => r.event).sort(), ['alpha', 'beta'])
  const competing = await many(2, (i) => call('grant', { op: 'contested', item: 'choice' + i }))
  assert.deepEqual(competing.map((r) => r.status).sort(), ['conflict', 'new'])
  assert.equal(competing.find((r) => r.status === 'conflict').receipt, undefined)
  const choices = (await call('read')).data[1].filter((g) => g.op === 'contested')
  assert.deepEqual(choices, [
    { op: 'contested', item: 'choice' + competing.findIndex((r) => r.status === 'new') },
  ])
  const control = (await call('control')).metrics
  console.log({
    duplicate: stats(duplicates),
    distinct: stats(distinct),
    plain: control[1],
    indexed: control[3],
  })
})

await run(async (call, empty) => {
  const sampleSize = 500
  const batchSize = 25
  const groups = {}
  async function record(name, action, params, expected = 'ok') {
    const r = await call(action, params)
    assert.equal(r.status, expected)
    ;(groups[name] ??= []).push(r)
    return r
  }
  for (let offset = 0; offset < sampleSize; offset += batchSize) {
    const batchCount = Math.min(batchSize, sampleSize - offset)
    await many(batchCount, async (i) => {
      const subject = 'user-' + String(offset + i).padStart(4, '0')
      for (const event of ['alpha', 'beta']) {
        const owner = { subject, event }
        const key = { ...owner, op: subject + '-0' }
        const initial = await record('first', 'grant', key, 'new')
        for (let j = 1; j < 5; j++)
          await record('later', 'grant', { ...owner, op: subject + '-' + j, item: 'item-' + j }, 'new')
        assert.equal((await record('retry', 'grant', key, 'retry')).receipt, initial.receipt)
        await record('save', 'save', { ...owner, revision: 0, layout: 1 })
        for (let j = 0; j < 2; j++) assert.equal((await record('read', 'read', owner)).data[1].length, 5)
      }
      assert.equal((await record('picker', 'picker', { subject })).data[0].length, 2)
    })
    if ([100, 250, sampleSize].includes(offset + batchCount))
      console.log(offset + batchCount, empty, (await call('counts')).size)
  }
  assert.deepEqual(await counts(call), [sampleSize * 10, sampleSize * 2, sampleSize * 10])
  for (const [name, rows] of Object.entries(groups)) console.log(name, stats(rows))
  const total = stats(Object.values(groups).flat())
  console.log('total', total)
  const growth = (await call('counts')).size - empty
  for (const n of [500, 1000, 2000, 2500, 5000]) {
    const scale = n / sampleSize
    const requests = total.requests * scale + 20 * n
    console.log({
      participants: n,
      requests,
      reads: total.reads * scale,
      writes: total.writes * scale,
      bytes: empty + growth * scale,
      workerSpare: 100000 - requests,
      writeSpare: 100000 - total.writes * scale,
    })
  }
})
