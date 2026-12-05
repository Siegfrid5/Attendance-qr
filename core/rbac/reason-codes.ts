// Stable language-neutral policy outcomes. Add codes deliberately; never rename them.
export const REASONS = Object.freeze((Object.fromEntries as <K extends string>(entries: ReadonlyArray<readonly [K, K]>) => { [P in K]: P })(([
  'ALLOW_IT', 'ALLOW_GRANT', 'ALLOW_OWNER',
  'DENY_INVALID_ACTOR', 'DENY_INACTIVE_ACTOR', 'DENY_UNKNOWN_ACTION',
  'DENY_INVALID_RESOURCE', 'DENY_PROTECTED_IT', 'DENY_MISSING_GRANT',
  'DENY_OWNERSHIP', 'DENY_VISIBILITY', 'DENY_MEMBER_SCOPE', 'DENY_READ_ONLY',
  'DENY_ADMIN_PEER_DISABLED', 'DENY_HIERARCHY', 'DENY_DELEGATION',
] as const).map(code => [code, code] as const)));
export const ACTIONS = Object.freeze(['view', 'create', 'update', 'delete'] as const);

export type ReasonCode = keyof typeof REASONS;
export type Action = typeof ACTIONS[number];
