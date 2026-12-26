/**
 * Participant-agnostic write check. Unsupported database schemas or protocols
 * fail closed; legacy databases may opt into uncoordinated writes, and grant
 * ownership/freshness is still checked on supported databases. The function
 * never rejects so the backend gate can refuse quietly.
 */
export async function checkWriteAccess(
  db: Kysely<AllusionDB_SQL>,
  configuredOwner: string,
  now: number = Date.now(),
  allowLegacyWrites: boolean = false,
): Promise<WriteAccess> {
  try {
    const compatibility = await evaluateDatabaseCompatibility(db, { allowLegacyWrites });
    if (!compatibility.canWrite) {
      return {
        allowed: false,
        legacy: compatibility.protocol.classification === 'legacy',
        owner: null,
        reason: primaryWriteRefusalReason(compatibility) ?? 'protocol-unavailable',
      };
    }
    if (compatibility.protocol.classification === 'legacy') {
      return { allowed: true, legacy: true, owner: null };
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
