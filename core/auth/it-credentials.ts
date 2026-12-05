// Non-secret credential binding prevents stale warm instances from accepting retired IT factors.
import { ConfigurationError } from '../errors/index.ts';
export interface CredentialMaterial {
    loginSecret: string;
    totpSecret: string;
    generation?: string;
}
export function credentialGeneration(value: string | undefined): string {
    const generation = value ?? '1';
    if (!/^[1-9][0-9]{0,15}$/.test(generation) || BigInt(generation) > 9007199254740991n)
        throw new ConfigurationError('IT_CREDENTIAL_GENERATION must be a positive safe decimal integer');
    return generation;
}
export async function credentialBinding(material: CredentialMaterial): Promise<string> { const bytes = new TextEncoder().encode(JSON.stringify(['dovetail:it-credentials:v1', credentialGeneration(material.generation), material.loginSecret, material.totpSecret])); return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join(''); }
export function matchesCredentialBinding(storedGeneration: string, storedBinding: string | null, generation: string, binding: string): boolean { return storedGeneration === generation && (storedBinding === null ? generation === '1' : storedBinding === binding); }
