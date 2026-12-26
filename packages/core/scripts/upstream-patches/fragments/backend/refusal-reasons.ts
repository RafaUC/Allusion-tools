export type WriteRefusalReason =
  | 'grant-other'
  | 'grant-stale'
  | 'grant-missing'
  | 'protocol-unavailable'
  | 'legacy-database'
  | 'protocol-version';
