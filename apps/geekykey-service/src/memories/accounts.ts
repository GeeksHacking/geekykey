import {
  memoryGrantRequest,
  sameMemoryGrant,
  type MemoryGrantRequest,
  type MemoryGrantReceipt,
} from "@geekshacking/handoff";

export interface Account {
  environment: string;
  issuer: string;
  subject: string;
}

interface StoredReceipt {
  issuer: string;
  subject: string;
  request: string;
  receipt_id: string;
}

interface Summary {
  event_id: string;
  title: string;
  release_id: string;
}

const owner = "environment = ? AND issuer = ? AND subject = ?";
const collection = owner + " AND event_id = ?";

function identity(account: Account) {
  return [account.environment, account.issuer, account.subject];
}

function compareRequest(row: StoredReceipt, request: MemoryGrantRequest) {
  if (!sameMemoryGrant(memoryGrantRequest.parse(JSON.parse(row.request)), request))
    return "operation_conflict";

  return {
    version: request.version,
    operation_id: request.operation_id,
    event_id: request.event_id,
    release_id: request.release_id,
    receipt_id: row.receipt_id,
  } satisfies MemoryGrantReceipt;
}

/** Private to the service. All identities here come from verified bindings. */
export function accounts(db: D1Database) {
  function receipt(environment: string, request: MemoryGrantRequest) {
    return db
      .prepare(`SELECT issuer, subject, request, receipt_id FROM memory_receipts
      WHERE environment = ? AND event_id = ? AND operation_id = ?`)
      .bind(environment, request.event_id, request.operation_id);
  }

  return {
    async retry(environment: string, request: MemoryGrantRequest) {
      const row = await receipt(environment, request).first<StoredReceipt>();
      if (!row) return null;
      const result = compareRequest(row, request);
      if (result === "operation_conflict") return result;
      return { issuer: row.issuer, subject: row.subject, receipt: result };
    },

    async commit(account: Account, request: MemoryGrantRequest, title: string) {
      const { environment, issuer, subject } = account;
      const { event_id, operation_id, release_id, evidence_ref } = request;
      const activation = request.grant.type === "activate";
      // A missing collection can match only an activation. Check inside the
      // write so racing activations cannot mix releases. Re-read the winner
      // in the same batch, including when another delivery won the race.
      const insert = db
        .prepare(`INSERT INTO memory_receipts
        (environment, event_id, operation_id, evidence_ref, issuer, subject,
         receipt_id, request, activation_title)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE COALESCE((SELECT release_id FROM memory_collections WHERE ${collection}), ?) = ?
        ON CONFLICT DO NOTHING`)
        .bind(
          environment,
          event_id,
          operation_id,
          evidence_ref,
          issuer,
          subject,
          crypto.randomUUID(),
          JSON.stringify(request),
          activation ? title : null,
          ...identity(account),
          event_id,
          activation ? release_id : null,
          release_id,
        );
      const [, stored, used, active] = await db.batch<StoredReceipt>([
        insert,
        receipt(environment, request),
        db
          .prepare("SELECT 1 FROM memory_receipts WHERE environment = ? AND evidence_ref = ?")
          .bind(environment, evidence_ref),
        db
          .prepare(`SELECT 1 FROM memory_collections WHERE ${collection}`)
          .bind(...identity(account), event_id),
      ]);
      const row = stored.results[0];
      if (row) {
        if (issuer !== row.issuer || subject !== row.subject) return "operation_conflict";
        return compareRequest(row, request);
      }
      if (used.results.length) return "forbidden";
      return active.results.length ? "release_unavailable" : "collection_inactive";
    },

    async list(account: Account) {
      const { results } = await db
        .prepare(`SELECT event_id, title, release_id
        FROM memory_collections WHERE ${owner} ORDER BY event_id`)
        .bind(...identity(account))
        .all<Summary>();
      return results;
    },

    async read(account: Account, eventId: string) {
      const row = await db
        .prepare(`SELECT event_id, title, release_id, avatar, layout, revision,
        (SELECT json_group_array(item_id ORDER BY item_id) FROM memory_items WHERE ${collection}) AS items
        FROM memory_collections WHERE ${collection}`)
        .bind(...identity(account), eventId, ...identity(account), eventId)
        .first<Summary & { avatar: string; layout: string; revision: number; items: string }>();
      return (
        row && {
          ...row,
          avatar: JSON.parse(row.avatar),
          layout: JSON.parse(row.layout),
          items: JSON.parse(row.items) as string[],
        }
      );
    },

    async release(account: Account, eventId: string) {
      return db
        .prepare(`SELECT release_id FROM memory_collections WHERE ${collection}`)
        .bind(...identity(account), eventId)
        .first<string>("release_id");
    },

    async save(
      account: Account,
      eventId: string,
      releaseId: string,
      edit: { revision: number; avatar: unknown; layout: unknown },
      itemIds: string[],
    ) {
      const key = [...identity(account), eventId];
      const [saved, current] = await db.batch<{ revision: number }>([
        db
          .prepare(`UPDATE memory_collections SET avatar = ?, layout = ?, revision = revision + 1
          WHERE ${collection} AND release_id = ? AND revision = ?
          AND NOT EXISTS (
            SELECT 1 FROM json_each(?) AS requested
            WHERE NOT EXISTS (
              SELECT 1 FROM memory_items WHERE ${collection} AND item_id = requested.value
            )
          ) RETURNING revision`)
          .bind(
            JSON.stringify(edit.avatar),
            JSON.stringify(edit.layout),
            ...key,
            releaseId,
            edit.revision,
            JSON.stringify(itemIds),
            ...key,
          ),
        db
          .prepare(`SELECT revision FROM memory_collections WHERE ${collection} AND release_id = ?`)
          .bind(...key, releaseId),
      ]);
      if (saved.results.length) return saved.results[0];
      if (!current.results.length) return "not_found";
      return current.results[0].revision === edit.revision ? "forbidden" : "stale_revision";
    },
  };
}
