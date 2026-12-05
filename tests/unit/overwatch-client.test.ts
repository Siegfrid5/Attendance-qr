import { test, expect } from 'bun:test';
import { parseSessionView } from '../../client/src/auth/context.tsx';

const installationId = '4ca43837-2498-4ca3-8a9c-29bd5f297bb3';
const actor = { uid: 'IT-fixture', username: 'operator', role: 'IT', subset: null, status: 'active' };
const session = { actor, csrfToken: 'fixture-csrf', installationId, audience: installationId, gatewayProfile: 'direct', contractVersion: '1.0' };

test('client target metadata distinguishes integrated, direct and Cloudflare sessions', function managementTarget(): void {
  for (const gatewayProfile of ['direct', 'cloudflare'] as const) {
    const parsed = parseSessionView({ ...session, gatewayProfile });
    expect(parsed.management).toEqual({ installationId, audience: installationId, gatewayProfile, contractVersion: '1.0' });
  }
  expect(parseSessionView({ ...session, audience: 'local', gatewayProfile: null }).management?.gatewayProfile).toBeNull();
  expect(parseSessionView({ actor: null, csrfToken: null }).management).toBeNull();
  expect(parseSessionView({ actor: { ...actor, role: 'view-only', username: undefined }, csrfToken: 'fixture-csrf' }).management).toBeNull();
  expect(parseSessionView({ ...session, actor: { ...actor, role: 'member' } }).management).toBeNull();
});

test('client rejects malformed actors and ambiguous IT installation metadata', function invalidTarget(): void {
  for (const value of [null, {}, { ...session, csrfToken: 5 }, { ...session, actor: {} }, { ...session, actor: { ...actor, role: 'owner' } },
    { ...session, installationId: 'invalid' }, { ...session, gatewayProfile: undefined }, { ...session, gatewayProfile: 'none' },
    { ...session, audience: 'local' }, { ...session, audience: installationId, gatewayProfile: null }, { ...session, contractVersion: '' }])
    expect(function rejectInvalid(): void { parseSessionView(value); }).toThrow();
});
