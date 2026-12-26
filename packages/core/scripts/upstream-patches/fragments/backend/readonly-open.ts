    // Core seam: honor the resolved read-only mode on the SQLite handle itself.
    const database = new SQLite(dbPath, {
      timeout: 50000,
      readonly: mode === 'readonly',
    });
