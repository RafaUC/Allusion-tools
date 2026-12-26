  /**
   * Runs a vendored mutation inside a caller-owned guarded transaction without
   * opening a nested transaction, repeating the write gate or emitting a
   * duplicate change notification. Restores backend state on every outcome.
   */
  async runCoordinatedWrite<T>(
    trx: Kysely<AllusionDB_SQL>,
    action: () => Promise<T>,
  ): Promise<T> {
    const previousDb = this.#db;
    const previousProtocol = this.#protocol;
    const previousNotifyChange = this.#notifyChange;
    const previousQueryDirty = this.#isQueryDirty;
    const proxy = new Proxy(trx, {
      get(target, prop) {
        if (prop === 'transaction') {
          return () => ({
            execute: (callback: (db: Kysely<AllusionDB_SQL>) => Promise<unknown>) =>
              callback(proxy),
          });
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as Kysely<AllusionDB_SQL>;
    this.#db = proxy;
    this.#protocol = undefined;
    this.#notifyChange = () => {};
    try {
      return await action();
    } finally {
      this.#db = previousDb;
      this.#protocol = previousProtocol;
      this.#notifyChange = previousNotifyChange;
      this.#isQueryDirty = previousQueryDirty;
    }
  }
