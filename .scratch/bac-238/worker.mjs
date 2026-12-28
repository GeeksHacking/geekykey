// All principals and commands are trusted fixtures supplied by the local harness.
const schema = [
  'CREATE TABLE receipts(event TEXT, op TEXT, issuer TEXT, subject TEXT, item TEXT, receipt TEXT, PRIMARY KEY(event,op))',
  'CREATE TABLE rooms(issuer TEXT, subject TEXT, event TEXT, revision INTEGER, layout TEXT, PRIMARY KEY(issuer,subject,event))',
  'CREATE TABLE grants(issuer TEXT, subject TEXT, event TEXT, item TEXT, op TEXT)',
  'CREATE INDEX inventory ON grants(issuer,subject,event,item)',
  `CREATE TRIGGER award AFTER INSERT ON receipts BEGIN
    INSERT INTO rooms VALUES(NEW.issuer,NEW.subject,NEW.event,0,'[]')
      ON CONFLICT(issuer,subject,event) DO NOTHING;
    INSERT INTO grants VALUES(NEW.issuer,NEW.subject,NEW.event,NEW.item,NEW.op);
  END`,
  'CREATE TABLE fault(value INTEGER CHECK(value=0))',
]

export default {
  async fetch(request, { DB }) {
    const { action, issuer, subject, event, op, item, revision, layout, fail } = await request.json()
    const sql = (query, ...args) => DB.prepare(query).bind(...args)
    const owner = [issuer, subject, event]
    const scope = 'issuer=? AND subject=? AND event=?'
    let statements
    switch (action) {
      case 'init':
        statements = schema.map((q) => DB.prepare(q))
        break
      case 'grant':
        statements = [
          sql(
            `INSERT INTO receipts VALUES(?,?,?,?,?,?) ON CONFLICT(event,op) DO NOTHING`,
            event,
            op,
            issuer,
            subject,
            item,
            crypto.randomUUID(),
          ),
          sql('SELECT * FROM receipts WHERE event=? AND op=?', event, op),
        ]
        if (fail) statements.push(DB.prepare('INSERT INTO fault VALUES(1)'))
        break
      case 'save':
        statements = [
          sql(
            `UPDATE rooms SET revision=revision+1, layout=?
          WHERE ${scope} AND revision=? AND EXISTS
          (SELECT 1 FROM grants WHERE ${scope} AND item=?)`,
            JSON.stringify([{ item, x: layout }]),
            ...owner,
            revision,
            ...owner,
            item,
          ),
        ]
        break
      case 'read':
        statements = [
          sql(`SELECT revision,layout FROM rooms WHERE ${scope}`, ...owner),
          sql(`SELECT item,op FROM grants WHERE ${scope}`, ...owner),
        ]
        break
      case 'picker':
        statements = [sql('SELECT event FROM rooms WHERE issuer=? AND subject=?', issuer, subject)]
        break
      case 'counts':
        statements = ['receipts', 'rooms', 'grants'].map((t) =>
          DB.prepare('SELECT count(*) AS n FROM ' + t),
        )
        break
      case 'control':
        statements = [
          'CREATE TABLE cost(x TEXT)',
          "INSERT INTO cost VALUES('a')",
          'CREATE INDEX extra ON cost(x)',
          "INSERT INTO cost VALUES('b')",
        ].map((q) => DB.prepare(q))
        break
      default:
        throw Error('unknown fixture')
    }
    let results
    try {
      results = await DB.batch(statements)
    } catch (error) {
      if (fail && /CHECK constraint failed/.test(error.message))
        return Response.json({ status: 'rollback' })
      throw error
    }
    const metrics = results.map(({ meta }) => [meta.rows_read, meta.rows_written])
    const size = results.at(-1).meta.size_after
    const data = results.map((r) => r.results)
    let status = 'ok'
    if (action === 'grant') {
      const r = data[1][0]
      if (r.issuer !== issuer || r.subject !== subject || r.item !== item)
        return Response.json({ status: 'conflict', metrics, size })
      status = results[0].meta.changes ? 'new' : 'retry'
      return Response.json({ status, receipt: r.receipt, metrics, size })
    }
    if (action === 'save' && !results[0].meta.changes) status = 'rejected'
    return Response.json({ status, data, metrics, size })
  },
}
