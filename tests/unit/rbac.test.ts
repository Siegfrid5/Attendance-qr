// Tier 1: portable JSON vectors assert every stable decision code.
import { test, expect } from 'bun:test';
import vectors from '../vectors/policy.json' with { type: 'json' };
import { evaluatePolicy } from '../../core/rbac/policy-engine.ts';
import { REASONS } from '../../core/rbac/reason-codes.ts';
import { authorize } from '../../core/rbac/guards.ts';
import { AuthorizationError } from '../../core/errors/index.ts';
import defaults from '../../dovetail.config.ts';
import type { PolicyInput } from '../../core/rbac/policy-engine.ts';
for (const vector of vectors.cases) {
  test('policy: ' + vector.id, () => {
    const config =  (structuredClone(vectors.config) as import('../../core/rbac/policy-engine.ts').PolicyConfig);
    for (const [section, value] of Object.entries(vector.config ?? {})) Object.assign(config[ (section as keyof typeof config)], value);
    expect(evaluatePolicy(vector.input, config)).toEqual( (vector.expected as import('../../core/rbac/policy-engine.ts').PolicyDecision));
    expect(Object.hasOwn(REASONS, vector.expected.reason)).toBe(true);
  });
}
test('cross-member reads are independent of historical and configured UID prefixes', function crossMemberUidPrefixes(): void {
  const config = structuredClone(defaults);
  for (const memberCode of ['003', 'MEM']) {
    config.uid.codes.member = memberCode;
    for (const creatorUid of ['002-2026-09-0004', '003-2026-09-0004', 'MEM-2026-09-0004']) {
      const input = {
        actor: { uid: '003-2026-09-0003', role: 'member', status: 'active' },
        action: 'view', module: 'news',
        resource: { kind: 'post', uid: creatorUid + '::000001', module: 'news', creatorUid, visibility: 'module' },
        creator: { uid: creatorUid, role: 'member' },
      } satisfies PolicyInput;
      expect(evaluatePolicy(input, config)).toEqual({ allowed: true, reason: 'ALLOW_GRANT' });
      expect(evaluatePolicy({ ...input, creator: { uid: '003-2026-09-9999', role: 'member' } }, config))
        .toEqual({ allowed: false, reason: 'DENY_MEMBER_SCOPE' });
      expect(evaluatePolicy({ ...input, resource: { ...input.resource, visibility: 'owner' } }, config))
        .toEqual({ allowed: false, reason: 'DENY_VISIBILITY' });
      for (const action of ['update', 'delete'] as const) {
        expect(evaluatePolicy({ ...input, action }, config)).toEqual({ allowed: false, reason: 'DENY_OWNERSHIP' });
      }
    }
  }
});

test('vectors cover every reason and guard preserves the code', () => {
  expect([...new Set(vectors.cases.map(v => v.expected.reason))].sort()).toEqual(Object.keys(REASONS).sort());
  let error;
  try { authorize({action:'view',module:'news'},  (vectors.config as import('../../core/rbac/policy-engine.ts').PolicyConfig)); } catch (cause) { error= (cause as AuthorizationError); }
  expect(error).toBeInstanceOf(AuthorizationError);
  expect( (error as AuthorizationError).reason).toBe(REASONS.DENY_INVALID_ACTOR);
});
