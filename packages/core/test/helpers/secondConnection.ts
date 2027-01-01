import Database from 'better-sqlite3';

export interface GrantRowSnapshot {
  owner: string | null;
  owner_kind: 'app' | 'external';
  intent: string | null;
  intent_by: string | null;
  heartbeat_at: number | null;
  granted_at: number | null;
  ttl_ms: number;
  denied_reason: string | null;
  version: number;
}

/** Raw SQLite helper that simulates the app or another tool process. */
export class SecondConnection {
  readonly #sqlite: Database.Database;

  constructor(dbPath: string) {
    this.#sqlite = new Database(dbPath);
  }

  close(): void {
    this.#sqlite.close();
  }

  readGrant(): GrantRowSnapshot {
    return this.#sqlite
      .prepare(
        `SELECT owner, owner_kind, intent, intent_by, heartbeat_at, granted_at,
          ttl_ms, denied_reason, version
         FROM write_grant WHERE id = 1`,
      )
      .get() as GrantRowSnapshot;
  }

  claimAsApp(owner: string, now: number = Date.now()): void {
    this.#sqlite
      .prepare(
        `UPDATE write_grant
         SET owner = ?, owner_kind = 'app', heartbeat_at = ?, granted_at = ?,
           intent = NULL, intent_by = NULL, denied_reason = NULL
         WHERE id = 1`,
      )
      .run(owner, now, now);
  }

  setOwner(owner: string, kind: 'app' | 'external', heartbeatAt: number = Date.now()): void {
    this.#sqlite
      .prepare(
        `UPDATE write_grant
         SET owner = ?, owner_kind = ?, heartbeat_at = ?, granted_at = ?,
           intent = NULL, intent_by = NULL, denied_reason = NULL
         WHERE id = 1`,
      )
      .run(owner, kind, heartbeatAt, heartbeatAt);
  }

  setHeartbeat(owner: string, heartbeatAt: number): void {
    this.#sqlite
      .prepare('UPDATE write_grant SET heartbeat_at = ? WHERE id = 1 AND owner = ?')
      .run(heartbeatAt, owner);
  }

  makeStale(owner: string, now: number = Date.now()): void {
    const row = this.readGrant();
    this.setHeartbeat(owner, now - row.ttl_ms - 1);
  }

  grantIntentTo(owner: string, kind: 'app' | 'external' = 'external', now = Date.now()): void {
    this.#sqlite
      .prepare(
        `UPDATE write_grant
         SET owner = ?, owner_kind = ?, heartbeat_at = ?, granted_at = ?,
           intent = NULL, intent_by = NULL, denied_reason = NULL
         WHERE id = 1`,
      )
      .run(owner, kind, now, now);
  }

  denyPendingIntent(reason: string): void {
    this.#sqlite
      .prepare(
        `UPDATE write_grant
         SET intent = NULL, intent_by = NULL, denied_reason = ?
         WHERE id = 1`,
      )
      .run(reason);
  }

  release(): void {
    this.#sqlite
      .prepare(
        `UPDATE write_grant
         SET owner = NULL, owner_kind = 'app', intent = NULL, intent_by = NULL,
           heartbeat_at = NULL, granted_at = NULL, denied_reason = NULL
         WHERE id = 1`,
      )
      .run();
  }

  deleteGrantRow(): void {
    this.#sqlite.prepare('DELETE FROM write_grant WHERE id = 1').run();
  }

  setVersion(version: number): void {
    this.#sqlite.prepare('UPDATE write_grant SET version = ? WHERE id = 1').run(version);
  }

  addMigration(name: string): void {
    this.#sqlite
      .prepare('INSERT INTO kysely_migration (name, timestamp) VALUES (?, ?)')
      .run(name, '2026-01-01T00:00:00.000Z');
  }

  readTagName(tagId: string): string | undefined {
    const row = this.#sqlite
      .prepare('SELECT name FROM tags WHERE id = ?')
      .get(tagId) as { name: string } | undefined;
    return row?.name;
  }

  replaceFileTag(fileId: string, fromTagId: string, toTagId: string): void {
    this.#sqlite
      .prepare('UPDATE file_tags SET tag_id = ? WHERE file_id = ? AND tag_id = ?')
      .run(toTagId, fileId, fromTagId);
  }
}
