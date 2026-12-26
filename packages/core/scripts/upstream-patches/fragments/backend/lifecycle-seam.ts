  // BEGIN core seam: shared connection access and deterministic close.
  /** Exposes the owned Kysely connection so core services share this connection. */
  getDatabase(): Kysely<AllusionDB_SQL> {
    return this.#db;
  }

  /** Closes the owned Kysely connection and its underlying SQLite handle. */
  async destroyDatabase(): Promise<void> {
    if (this.#db !== undefined) {
      await this.#db.destroy();
    }
  }
  // END core seam: shared connection access and deterministic close.
