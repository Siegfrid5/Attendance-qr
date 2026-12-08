import type { z } from '../../../core/lib/validate.ts';
import type { SqlExecutor } from '../../../core/lib/db.ts';
import type { ActorContext } from '../../../core/modules/authority.ts';
import type { PolicyActor } from '../../../core/rbac/policy-engine.ts';
import type { Action } from '../../../core/rbac/reason-codes.ts';
import type { Logger, LoggerTransaction } from '../../../core/logging/logger.ts';
import { authorizeModule } from '../../../core/modules/authority.ts';
import { AuthorizationError, InputValidationError, PostNotFoundError } from '../../../core/errors/index.ts';
import type { Runtime, ServerContext } from '../../../server/runtime.ts';
import { actorContext, services } from '../../../server/runtime.ts';
import type { Change, Program } from '../client/contracts.ts';

export interface FeedingRequest { runtime: Runtime; context: ActorContext; logger: Logger }
export function feedingRequest(c: ServerContext, runtime: Runtime): FeedingRequest {
    const session = c.get('session');
    if (!session) throw new AuthorizationError('DENY_INVALID_ACTOR');
    return { runtime, context: actorContext(session), logger: services(c).logger };
}

export function parse<T>(schema: z.ZodType<T>, input: unknown): T {
    const result = schema.safeParse(input);
    if (!result.success) throw new InputValidationError('Check the submitted fields and try again');
    return result.data;
}

export async function authorizeFeeding(tx: SqlExecutor, request: FeedingRequest, action: Action, role?: 'admin' | 'member'): Promise<PolicyActor> {
    const actor = await authorizeModule(tx, request.context, request.runtime.registry.get('feeding'), action, request.runtime.config);
    if (!actor || actor.role !== 'member' && actor.role !== 'admin' || role && actor.role !== role)
        throw new AuthorizationError('DENY_HIERARCHY');
    return actor;
}

export function audit(tx: LoggerTransaction, request: FeedingRequest, actor: PolicyActor, action: string, targetUid: string) {
    return tx.audit({ kind: 'module_mutation', module: 'feeding', actorRole: actor.role, ...request.context, action, targetUid, outcome: 'success' });
}

interface StoredProgram extends Omit<Program, 'endedAt'> { endedAt: Date | null }
interface ProgramRow extends StoredProgram { revision: string; expiresAt: string }
const programColumns = 'id,name,timezone,starts_on::text AS "startsOn",ends_on::text AS "endsOn",ended_at AS "endedAt"';

export function programDetails({ id, name, timezone, startsOn, endsOn, endedAt }: StoredProgram): Program {
    return { id, name, timezone, startsOn, endsOn, endedAt: endedAt?.toISOString() ?? null };
}

export async function program(tx: SqlExecutor, programId: string, lock: boolean | 'share' = false): Promise<ProgramRow> {
    const mode = lock === 'share' ? ' FOR SHARE' : lock ? ' FOR UPDATE' : '';
    const [row] = await tx.execute<ProgramRow>('SELECT '+programColumns+',revision::text,((ends_on + 1)::timestamp AT TIME ZONE timezone)::text AS "expiresAt" FROM feeding_programs WHERE id=$1'+mode, [programId]);
    if (!row) throw new PostNotFoundError('Program not found');
    return row;
}

export async function programs(tx: SqlExecutor, actor: PolicyActor): Promise<Program[]> {
    const rows = await tx.execute<StoredProgram>('SELECT '+programColumns+' FROM feeding_programs p WHERE $1 OR EXISTS (SELECT 1 FROM feeding_officers o WHERE o.program_id=p.id AND o.officer_uid=$2 AND o.active) ORDER BY starts_on DESC,name,id', [actor.role === 'admin', actor.uid]);
    return rows.map(programDetails);
}

export async function change(tx: SqlExecutor, programId: string, item: Change): Promise<void> {
    const [next] = await tx.execute<{ revision: string }>('UPDATE feeding_programs SET revision=revision+1 WHERE id=$1 RETURNING revision::text', [programId]);
    await tx.execute('INSERT INTO feeding_changes(program_id,revision,payload) VALUES ($1,$2,$3::jsonb)', [programId, next.revision, JSON.stringify(item)]);
}
