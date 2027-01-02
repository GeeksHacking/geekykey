import type { Account } from "../memories/accounts.ts";

export type Scope = Pick<Account, "issuer" | "environment">;
export function bound(scope: Scope, account: Account) {
  return (
    !!scope.environment &&
    !!scope.issuer &&
    account.environment === scope.environment &&
    account.issuer === scope.issuer &&
    typeof account.subject === "string" &&
    !!account.subject.trim()
  );
}

export function accountKey({ environment, issuer, subject }: Account) {
  return JSON.stringify([environment, issuer, subject]);
}

// Only a trusted account lifecycle adapter can provision or delete accounts.
// Return a statement so callers can commit other account changes in the same batch.
export function socialAccountChange(
  db: D1Database,
  account: Account,
  change: "activate" | "delete",
) {
  if (!bound(account, account)) throw new Error("Missing account binding");
  return db
    .prepare(
      change === "activate"
        ? "INSERT INTO social_accounts VALUES (?) ON CONFLICT DO NOTHING"
        : "DELETE FROM social_accounts WHERE account=?",
    )
    .bind(accountKey(account));
}

// For a current read only. Durable visit writes must join social_contacts
// on the same generation in their own transaction.
export async function currentFriendship(
  db: D1Database,
  account: Account,
  peer: Account,
  friendId: string,
) {
  if (!bound(account, account) || !bound(account, peer)) return false;
  return !!(await db
    .prepare(`SELECT 1 FROM social_contacts
    WHERE account=?1 AND peer=?2 AND friend_id=?3
    AND NOT EXISTS (SELECT 1 FROM social_denied WHERE account=?1 AND peer=?2)`)
    .bind(accountKey(account), accountKey(peer), friendId)
    .first());
}

export function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

export async function digest(value: string) {
  return encode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))),
  );
}

const now = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
const id = () => crypto.randomUUID();
const allowed = `NOT EXISTS (SELECT 1 FROM social_denied WHERE account=?1 AND peer=other)`;
const encounter = `SELECT *, CASE WHEN a=?1 THEN b ELSE a END AS other,
  CASE WHEN a=?1 THEN handle_a ELSE handle_b END AS id
  FROM social_encounters WHERE (a=?1 OR b=?1) AND expires>${now}`;
const contact = `SELECT name,handle AS peer_id,friend_id AS id FROM social_contacts WHERE account=?1`;

export interface Reader {
  /** Authenticate the reader and attest the immutable pair at meeting time.
   * Reject ambiguous bindings. The same meeting always has the same ID. */
  verify(
    proof: unknown,
  ): Promise<{ meeting: string; occurredAt: number; first: Account; second: Account } | null>;
}

// Internal reader ingress only. No HTTP endpoint accepts proof or account fields.
export async function recordEncounter(
  db: D1Database,
  scope: Scope,
  reader: Reader | undefined,
  proof: unknown,
) {
  const verified = await reader?.verify(proof);
  if (!verified) return false;
  const { meeting, occurredAt, first, second } = verified;
  if (
    !meeting ||
    !Number.isSafeInteger(occurredAt) ||
    !bound(scope, first) ||
    !bound(scope, second) ||
    first.subject === second.subject
  )
    return false;
  const key = await digest(JSON.stringify([scope.environment, scope.issuer, meeting]));
  const row = await db
    .prepare(`INSERT INTO social_encounters
    SELECT ?3,?1,?2,?4,?5,NULL,NULL,${now},?6+300000
    WHERE ?6<=${now} AND ?6+300000>${now}
    AND (SELECT count(*) FROM social_accounts WHERE account IN (?1,?2))=2
    AND NOT EXISTS (SELECT 1 FROM social_denied WHERE account=?1 AND peer=?2)
    AND NOT EXISTS (SELECT 1 FROM social_proofs WHERE digest=?3)
    AND NOT EXISTS (SELECT 1 FROM social_cutoffs
      WHERE a=min(?1,?2) AND b=max(?1,?2) AND expires>=?6+300000)
    RETURNING 1`)
    .bind(accountKey(first), accountKey(second), key, id(), id(), occurredAt)
    .first();
  return !!row;
}

// Run from the retention job at least daily when social access is enabled.
export function purgeExpired(db: D1Database) {
  return db.batch(
    ["codes", "encounters", "proofs", "pairs", "grace", "cutoffs"].map((table) =>
      db.prepare(`DELETE FROM social_${table} WHERE expires<=${now}`),
    ),
  );
}

export type Evidence = { code: string } | { introduction_id: string };
export interface Row {
  id: string;
  created: number;
  expires?: number;
  name?: string;
  peer_id?: string;
  direction?: string;
  state?: string;
}

export function friendships(db: D1Database, me: string) {
  function sql(query: string, ...args: (string | number)[]) {
    return db.prepare(query).bind(me, ...args);
  }
  async function source(input: Evidence) {
    if ("code" in input)
      return {
        value: await digest(input.code),
        query: `SELECT creator AS other,name,expires FROM social_codes
        WHERE digest=?2 AND creator<>?1 AND expires>${now}
        AND json_extract(creator, '$[0]')=json_extract(?1, '$[0]')
        AND json_extract(creator, '$[1]')=json_extract(?1, '$[1]')`,
        consume: "DELETE FROM social_codes WHERE digest=?2",
      };
    return {
      value: input.introduction_id,
      query: `SELECT other,name,expires FROM (${encounter}) WHERE id=?2 AND offerer=other`,
      consume: `DELETE FROM social_encounters WHERE ((a=?1 AND handle_a=?2) OR (b=?1 AND handle_b=?2))`,
    };
  }

  return {
    active: async () => !!(await sql("SELECT 1 FROM social_accounts WHERE account=?1").first()),
    async create(name: string) {
      const code = encode(crypto.getRandomValues(new Uint8Array(32)));
      const row = await sql(
        `INSERT INTO social_codes VALUES (?1,?2,?3,?4,${now}+300000)
        ON CONFLICT(creator) DO UPDATE SET id=excluded.id,digest=excluded.digest,
        name=excluded.name,expires=excluded.expires RETURNING id,expires`,
        id(),
        await digest(code),
        name,
      ).first<Row>();
      if (!row) throw new Error("Unconfirmed introduction");
      return { ...row, code };
    },
    async offer(handle: string, name: string) {
      const visible = `SELECT id,expires,offerer,name FROM (${encounter}) WHERE id=?2 AND ${allowed}`;
      const [, result] = await db.batch<Row & { offerer: string }>([
        sql(
          `UPDATE social_encounters SET name=?3,offerer=?1,expires=${now}+300000
          WHERE digest IN (SELECT digest FROM (${encounter}) WHERE id=?2 AND ${allowed} AND offerer IS NULL)`,
          handle,
          name,
        ),
        sql(visible, handle),
      ]);
      const row = result.results[0];
      if (!row) return null;
      return row.offerer === me && row.name === name
        ? { id: row.id, expires: row.expires }
        : "pair_exists";
    },
    async preview(input: Evidence) {
      const { query, value } = await source(input);
      return sql(`SELECT name,expires FROM (${query}) WHERE ${allowed}`, value).first<Row>();
    },
    async request(input: Evidence, name: string): Promise<Row | "pair_exists" | null> {
      const { query, value, consume } = await source(input);
      const request = id();
      const visible = `SELECT * FROM (${query}) WHERE ${allowed}
        AND (SELECT count(*) FROM social_accounts WHERE account IN (?1,other))=2`;
      // D1 serializes the batch. A unique pair conflict leaves the evidence
      // untouched. Only this insert's fresh request ID authorizes consumption.
      const [, insert, , remaining] = await db.batch<Row>([
        sql(`DELETE FROM social_pairs WHERE (sender=?1 OR recipient=?1) AND expires<=${now}`),
        sql(
          `INSERT INTO social_pairs
          SELECT ?3,NULL,?1,other,?4,name,?5,?6,${now},${now}+86400000 FROM (${visible})
          WHERE true ON CONFLICT DO NOTHING
          RETURNING request_id AS id,sender_handle AS peer_id,recipient_name AS name,'outgoing' AS direction,expires`,
          value,
          request,
          name,
          id(),
          id(),
        ),
        sql(
          `${consume}
          AND EXISTS (SELECT 1 FROM social_pairs WHERE sender=?1 AND request_id=?3)`,
          value,
          request,
        ),
        sql(visible, value),
      ]);
      return insert.results[0] ?? (remaining.results.length ? "pair_exists" : null);
    },
    async accept(request: string) {
      const [, result] = await db.batch<Row>([
        sql(
          `UPDATE social_pairs SET friend_id=?3,created=${now},expires=NULL
          WHERE recipient=?1 AND request_id=?2 AND expires>${now}
          AND NOT EXISTS (SELECT 1 FROM social_denied WHERE account=?1 AND peer=sender)`,
          request,
          id(),
        ),
        sql(
          `${contact} AND direction='incoming' AND request_id=?2 AND friend_id IS NOT NULL`,
          request,
        ),
      ]);
      return result.results[0];
    },
    async block(handle: string) {
      const block = id();
      const [, result] = await db.batch<Row>([
        sql(
          `INSERT INTO social_blocks
          SELECT ?3,?1,peer,?2,name,${now} FROM (
            SELECT peer,name FROM social_contacts WHERE account=?1 AND handle=?2 AND (expires IS NULL OR expires>${now})
            UNION ALL SELECT peer,name FROM social_grace WHERE author=?1 AND handle=?2 AND expires>${now}
          ) WHERE true ON CONFLICT(author,peer) DO NOTHING`,
          handle,
          block,
        ),
        sql(
          `SELECT id,name FROM social_blocks WHERE author=?1 AND (handle=?2 OR peer IN
          (SELECT peer FROM social_grace WHERE author=?1 AND handle=?2 AND expires>${now}))`,
          handle,
        ),
      ]);
      const row = result.results[0];
      return row && { row, created: row.id === block };
    },
    async remove(kind: "introductions" | "requests" | "friends" | "blocks", key: string) {
      const queries = {
        introductions: `social_codes WHERE creator=?1 AND id=?2 AND expires>${now}`,
        requests: `social_pairs WHERE (sender=?1 OR recipient=?1) AND request_id=?2 AND expires>${now}`,
        friends: "social_pairs WHERE (sender=?1 OR recipient=?1) AND friend_id=?2",
        blocks: "social_blocks WHERE author=?1 AND id=?2",
      };
      return sql("DELETE FROM " + queries[kind] + " RETURNING 1", key).first();
    },
    async list(
      kind: "introductions" | "requests" | "friends" | "blocks",
      created: number,
      key: string,
    ) {
      const queries = {
        introductions: `SELECT id,created,expires,CASE WHEN offerer IS NULL THEN 'available'
          WHEN offerer=?1 THEN 'offered' ELSE 'received' END AS state FROM (${encounter}) WHERE ${allowed}`,
        requests: `SELECT request_id AS id,created,expires,handle AS peer_id,name,direction
          FROM social_contacts WHERE account=?1 AND expires>${now}`,
        friends: `SELECT friend_id AS id,created,handle AS peer_id,name FROM social_contacts WHERE account=?1 AND friend_id IS NOT NULL`,
        blocks: "SELECT id,name,created FROM social_blocks WHERE author=?1",
      };
      return (
        await sql(
          `SELECT * FROM (${queries[kind]}) WHERE (created,id)>(?2,?3) ORDER BY created,id LIMIT 51`,
          created,
          key,
        ).all<Row>()
      ).results;
    },
  };
}
