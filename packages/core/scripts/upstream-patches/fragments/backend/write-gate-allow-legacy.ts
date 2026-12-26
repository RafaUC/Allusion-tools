      const access = await checkWriteAccess(
        this.#db,
        this.#protocol.owner,
        Date.now(),
        this.#allowLegacyWrites,
      );
