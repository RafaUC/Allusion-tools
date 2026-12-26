/**
 * Participant-agnostic write check. Databases without the protocol schema are
 * refused as legacy unless compatibility writes are explicitly enabled, and
 * any grant row whose version is not the supported protocol version fails
 * closed. The function never rejects so the backend gate can refuse quietly.
 */
export async function checkWriteAccess(
  db: Kysely<AllusionDB_SQL>,
  configuredOwner: string,
  now: number = Date.now(),
  allowLegacyWrites: boolean = false,
): Promise<WriteAccess> {
  try {
    if (!(await hasWriteProtocolSchema(db))) {
      return allowLegacyWrites
        ? { allowed: true, legacy: true, owner: null }
        : { allowed: false, legacy: true, owner: null, reason: 'legacy-database' };
    }
    const grant = await readGrant(db);
    if (!grant) {
      return { allowed: false, legacy: false, owner: null, reason: 'grant-missing' };
    }
    if (grant.version !== PROTOCOL_VERSION) {
      return { allowed: false, legacy: false, owner: grant.owner, reason: 'protocol-version' };
    }
    const stale = isGrantStale(grant, now);
    if (grant.owner === configuredOwner) {
      return stale
        ? { allowed: false, legacy: false, owner: grant.owner, reason: 'grant-stale' }
        : { allowed: true, legacy: false, owner: grant.owner };
    }
    return {
      allowed: false,
      legacy: false,
      owner: grant.owner,
      reason: stale ? 'grant-stale' : 'grant-other',
    };
  } catch (error) {
    console.warn(`${LOG_SCOPE} check-write-access:failed`, { error });
    return { allowed: false, legacy: false, owner: null, reason: 'protocol-unavailable' };
  }
}
