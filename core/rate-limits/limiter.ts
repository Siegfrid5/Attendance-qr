// Durable admission is one upsert per opaque key/window. No request rows or process-local authority.
import type { Database, SqlExecutor } from '../lib/db.ts';
import { csrfKey } from '../session/tokens.ts';
import { ConfigurationError } from '../errors/index.ts';
export interface RateRule {
    windowSeconds: number;
    maximum: number | null;
}
export interface RateDecision {
    allowed: boolean;
    retryAfter: number;
}
export interface RateLimiter {
    consume(tx: SqlExecutor, scope: string, key: string, rule: RateRule): Promise<RateDecision>;
    check(scope: string, key: string, rule: RateRule): Promise<RateDecision>;
    prune(tx: SqlExecutor, batch?: number): Promise<number>;
}
export function createRateLimiter({ database, secret, random = Math.random }: {
    database: Database;
    secret: string;
    random?: () => number;
}): RateLimiter {
    const signing = csrfKey(secret);
    const prune = async (tx: SqlExecutor, batch = 50) => {
        if (!Number.isSafeInteger(batch) || batch < 1 || batch > 1000)
            throw new ConfigurationError('Rate cleanup batch must be 1-1000');
        return (await tx.execute('DELETE FROM rate_windows WHERE ctid IN (SELECT ctid FROM rate_windows WHERE expires_at<clock_timestamp() ORDER BY expires_at LIMIT $1 FOR UPDATE SKIP LOCKED) RETURNING key_hash', [batch])).length;
    };
    const consume = async (tx: SqlExecutor, scope: string, key: string, rule: RateRule): Promise<RateDecision> => {
        if (rule.maximum === null)
            return { allowed: true, retryAfter: 0 };
        if (!Number.isSafeInteger(rule.maximum) || rule.maximum < 1 || rule.maximum > 1000000000 || !Number.isSafeInteger(rule.windowSeconds) || rule.windowSeconds < 1)
            throw new ConfigurationError('Invalid rate rule');
        const bytes = await crypto.subtle.sign('HMAC', await signing, new TextEncoder().encode(JSON.stringify(['dovetail:rate:v1', scope, key, rule.windowSeconds])));
        const opaque = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
        const [result] = await tx.execute<RateDecision>(`WITH instant AS (SELECT floor(extract(epoch FROM clock_timestamp())/$3::integer)::bigint*$3::integer AS start), admission AS (
   INSERT INTO rate_windows(key_hash,window_start,window_seconds,hits,expires_at) SELECT $1,start,$3::integer,1,to_timestamp(start+2*$3::integer) FROM instant
   ON CONFLICT(key_hash,window_start) DO UPDATE SET hits=rate_windows.hits+1 WHERE rate_windows.hits<$2 RETURNING hits)
   SELECT EXISTS(SELECT 1 FROM admission) AS allowed,GREATEST(1,ceil(start+$3::integer-extract(epoch FROM clock_timestamp())))::integer AS "retryAfter" FROM instant`, [opaque, rule.maximum, rule.windowSeconds]);
        if (random() < 0.01)
            await prune(tx);
        return result;
    };
    return { consume, check: (scope, key, rule) => database.transaction(tx => consume(tx, scope, key, rule)), prune };
}
