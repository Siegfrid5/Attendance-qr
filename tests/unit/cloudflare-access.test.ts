import { test, expect } from 'bun:test';
import { generateKeyPair, SignJWT } from 'jose';
import { createCloudflareAccess } from '../../core/auth/cloudflare-access.ts';
import { secret } from '../helpers/phase5.ts';

test('Cloudflare origin admission verifies signature, audience, issuer, operator, expiry and independent origin proof', async function accessAdmission(): Promise<void> {
  try {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const wrong = await generateKeyPair('RS256');
    const issuer = 'https://fixture.cloudflareaccess.com', audience = 'a'.repeat(64), origin = 'https://head.example';
    const access = createCloudflareAccess({ issuer, audience, origin, originSecret: secret,
      keys: async function fixtureKey(): Promise<CryptoKey> { return publicKey; } });
    async function token(changes: Record<string, unknown> = {}, invalidKey = false): Promise<string> {
      try {
        return await new SignJWT({ type: 'app', email: 'operator@example.test', sub: 'fixture-operator',
          iss: issuer, aud: [audience], iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 60, ...changes })
          .setProtectedHeader({ alg: 'RS256', kid: 'fixture' }).sign(invalidKey ? wrong.privateKey : privateKey);
      } catch (error) { throw error; }
    }
    function request(jwt: string, proof: string = secret, target: string = origin): Request {
      return new Request(target + '/api/auth/session', { headers: { 'cf-access-jwt-assertion': jwt, 'x-dovetail-origin-secret': proof } });
    }
    const valid = await token(), operator = await access(request(valid));
    expect(operator).toMatch(/^[a-f0-9]{64}$/);
    expect(await access(request(valid))).toBe(operator);
    for (const jwt of ['forged', await token({}, true), await token({ aud: ['wrong'] }), await token({ iss: 'https://wrong.cloudflareaccess.com' }),
      await token({ exp: 1 }), await token({ iat: Math.floor(Date.now() / 1000) + 60 }), await token({ type: 'service' }), await token({ email: '' }), await token({ sub: '' })])
      await expect(access(request(jwt))).rejects.toThrow('Authorization denied');
    await expect(access(request(valid, 'wrong'))).rejects.toThrow();
    await expect(access(request(valid, secret, 'https://preview.vercel.app'))).rejects.toThrow();
    await expect(access(new Request(origin))).rejects.toThrow();
    const unavailable = createCloudflareAccess({ issuer, audience, origin, originSecret: secret,
      keys: async function unavailableKeys(): Promise<never> { throw new Error('JWKS unavailable'); } });
    await expect(unavailable(request(valid))).rejects.toThrow('Authorization denied');
  } catch (error) { throw error; }
});
