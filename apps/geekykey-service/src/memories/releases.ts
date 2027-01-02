import { releaseManifest, type ReleaseManifest } from "@geekshacking/handoff";

type Asset = ReleaseManifest["assets"][number];
type Storage = {
  environment: string;
  db: D1Database;
  archive: R2Bucket;
};

type Scope = { eventId: string; releaseId: string };
type Staging = {
  environment: string;
  staging: R2Bucket;
  maxAssetBytes: number;
  // GeekyKey supplies the approved file validator. Never trust upload metadata.
  inspect: (bytes: Uint8Array) => string | null;
};

type Publication = Storage & Staging;

const encoder = new TextEncoder();

async function digest(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

// Competing manifests cannot mix objects or reserve each other's keys. The
// shared parser fixes property order before we derive the snapshot directory.
async function snapshot(
  environment: string,
  manifest: ReleaseManifest,
  json = JSON.stringify(manifest),
) {
  const bytes = encoder.encode(json);
  const sha256 = await digest(bytes);
  const prefix = [
    encodeURIComponent(environment),
    manifest.event_id,
    manifest.release_id,
    sha256,
  ].join("/");
  return { prefix, bytes, sha256 };
}

async function readVerified(
  bucket: R2Bucket,
  key: string,
  expected: Pick<Asset, "bytes" | "sha256">,
  contentType?: string,
) {
  const object = await bucket.get(key);
  if (!object) throw new Error("Missing release object");
  if (object.size > expected.bytes) {
    await object.body.cancel();
    throw new Error("Incorrect object size");
  }
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (bytes.length !== expected.bytes) throw new Error("Incorrect object size");
  if ((await digest(bytes)) !== expected.sha256) {
    throw new Error("Incorrect object digest");
  }
  if (contentType && object.httpMetadata?.contentType !== contentType)
    throw new Error("Incorrect stored file type");
  return bytes;
}

async function createVerified(
  bucket: R2Bucket,
  key: string,
  bytes: Uint8Array,
  sha256: string,
  contentType: string,
) {
  // A failed precondition can be an identical retry. Always verify the
  // stored bytes, including when another publisher won the conditional put.
  await bucket.put(key, bytes, {
    onlyIf: { etagDoesNotMatch: "*" },
    httpMetadata: { contentType },
    sha256,
  });
  await readVerified(bucket, key, { bytes: bytes.length, sha256 }, contentType);
}

async function catalogueEntry(
  db: D1Database,
  environment: string,
  eventId: string,
  releaseId: string,
) {
  const row = await db
    .prepare(
      "SELECT manifest_json FROM memory_releases WHERE environment = ? AND event_id = ? AND release_id = ?",
    )
    .bind(environment, eventId, releaseId)
    .first<{ manifest_json: string }>();
  if (!row) return null;
  return {
    manifest: parsePublishedRelease(row.manifest_json, eventId, releaseId),
    json: row.manifest_json,
  };
}

export function parsePublishedRelease(json: string, eventId: string, releaseId: string) {
  const manifest = releaseManifest.parse(JSON.parse(json));
  if (manifest.event_id !== eventId || manifest.release_id !== releaseId) {
    throw new Error("Catalogue scope mismatch");
  }
  return manifest;
}

export function releaseReader(db: D1Database, environment: string) {
  return {
    async getPublishedRelease(eventId: string, releaseId: string): Promise<ReleaseManifest | null> {
      return (await catalogueEntry(db, environment, eventId, releaseId))?.manifest ?? null;
    },
  };
}

// For GeekyKey's retirement checks. Requires neither staging nor live event configuration.
export async function verifyPublishedRelease(storage: Storage, eventId: string, releaseId: string) {
  const entry = await catalogueEntry(storage.db, storage.environment, eventId, releaseId);
  if (!entry) throw new Error("Unpublished release");
  // Preserve the original R2 address even if a later schema reorders fields.
  const { manifest, json } = entry;
  const { prefix, bytes, sha256 } = await snapshot(storage.environment, manifest, json);
  await readVerified(storage.archive, prefix + "/manifest.json", { bytes: bytes.length, sha256 });
  for (const asset of manifest.assets) {
    await readVerified(storage.archive, prefix + "/" + asset.asset_id, asset);
  }
}

function candidate(config: Staging, scope: Scope, input: unknown) {
  if (!config.environment) throw new Error("Missing environment");
  const manifest = releaseManifest.parse(input);
  if (manifest.event_id !== scope.eventId || manifest.release_id !== scope.releaseId) {
    throw new Error("Release outside authorised scope");
  }
  if (
    !Number.isSafeInteger(config.maxAssetBytes) ||
    manifest.assets.some((a) => a.bytes > config.maxAssetBytes)
  ) {
    throw new Error("Asset exceeds configured limit");
  }
  return manifest;
}

function fileType(config: Staging, bytes: Uint8Array) {
  const type = config.inspect(bytes);
  if (!type) throw new Error("Unsupported file type");
  return type;
}

// Bind scope from trusted credentials. Only expose this write capability to
// the event, never the bucket, a key parameter or the promotion operation.
export function stagingWriter(config: Staging, scope: Scope, input: unknown) {
  const manifest = candidate(config, scope, input);
  return async (assetId: string, upload: Uint8Array) => {
    const asset = manifest.assets.find((a) => a.asset_id === assetId);
    if (!asset || upload.byteLength !== asset.bytes)
      throw new Error("Unknown asset or incorrect size");
    const bytes = new Uint8Array(upload);
    if ((await digest(bytes)) !== asset.sha256) throw new Error("Incorrect asset digest");
    const type = fileType(config, bytes);
    const { prefix } = await snapshot(config.environment, manifest);
    await createVerified(
      config.staging,
      "staging/" + prefix + "/" + asset.asset_id,
      bytes,
      asset.sha256,
      type,
    );
  };
}

export async function publishRelease(config: Publication, scope: Scope, input: unknown) {
  const manifest = candidate(config, scope, input);
  const { environment, db, archive, staging } = config;
  const reader = releaseReader(db, environment);
  const current = await reader.getPublishedRelease(manifest.event_id, manifest.release_id);
  if (current) {
    if (JSON.stringify(current) !== JSON.stringify(manifest))
      throw new Error("Release already published with different contents");
    return verifyPublishedRelease(config, manifest.event_id, manifest.release_id);
  }
  const json = JSON.stringify(manifest);
  const { prefix, bytes, sha256 } = await snapshot(environment, manifest, json);
  for (const asset of manifest.assets) {
    const key = prefix + "/" + asset.asset_id;
    const data = await readVerified(staging, "staging/" + key, asset);
    await createVerified(archive, key, data, asset.sha256, fileType(config, data));
  }
  await createVerified(archive, prefix + "/manifest.json", bytes, sha256, "application/json");
  // This insert alone makes the complete snapshot visible to readers.
  await db
    .prepare(
      "INSERT INTO memory_releases (environment, event_id, release_id, manifest_json) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
    )
    .bind(environment, manifest.event_id, manifest.release_id, json)
    .run();
  const winner = await reader.getPublishedRelease(manifest.event_id, manifest.release_id);
  if (JSON.stringify(winner) !== JSON.stringify(manifest))
    throw new Error("Release already published with different contents");
}
