  #allowLegacyWrites: boolean = false;

  /** Enables or disables uncoordinated writes on legacy databases without a grant table. */
  setAllowLegacyWrites(allow: boolean): void {
    this.#allowLegacyWrites = allow;
  }

  /** Marks cached aggregates stale after a direct core write commits. */
  markQueryDirty(): void {
    this.#isQueryDirty = true;
  }

  /** Reports a write refusal through the configured callback without throwing. */
  reportWriteRefusal(refusal: WriteRefusal): void {
    if (!this.#onWriteRefused) {
      return;
    }
    try {
      this.#onWriteRefused(refusal);
    } catch (error) {
      console.error('SQLite: Write refusal callback failed', error);
    }
  }
