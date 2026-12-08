import { AccountConflictError, InputValidationError, PostNotFoundError } from '../../../core/errors/index.ts';
import type { SqlExecutor } from '../../../core/lib/db.ts';
import { z } from '../../../core/lib/validate.ts';
import type { FoodSuggestion } from '../client/contracts.ts';
import { audit, authorizeFeeding, change, parse, program } from './access.ts';
import type { FeedingRequest } from './access.ts';
import { foodName, foodUnit } from './validation.ts';

export async function listFoods(request: FeedingRequest, programId: string): Promise<FoodSuggestion[]> {
    return request.runtime.database.transaction(async tx => {
        await authorizeFeeding(tx, request, 'view', 'admin');
        return tx.execute('SELECT id,name,unit,active FROM feeding_foods WHERE program_id=$1 ORDER BY active DESC,name,unit,id', [programId]);
    });
}

export async function addFood(request: FeedingRequest, programId: string, input: unknown): Promise<FoodSuggestion> {
    const { name, unit } = parse(z.strictObject({ name: foodName, unit: foodUnit }), input);
    return request.logger.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, 'create', 'admin');
        await program(tx, programId, true);
        const [row] = await tx.execute<FoodSuggestion>(
            'INSERT INTO feeding_foods(id,program_id,name,unit) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id,name,unit,active',
            [crypto.randomUUID(), programId, name, unit]);
        if (!row) throw new AccountConflictError('This food and unit already exist. Restore the suggestion if it is archived.');
        await change(tx, programId, { kind: 'food', row });
        await audit(tx, request, actor, 'food_suggestion_saved', row.id);
        return row;
    });
}

export async function setFoodActive(request: FeedingRequest, programId: string, foodId: string, input: unknown): Promise<FoodSuggestion> {
    const { active } = parse(z.strictObject({ active: z.boolean() }), input);
    return request.logger.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, 'update', 'admin');
        await program(tx, programId, true);
        const [row] = await tx.execute<FoodSuggestion>(
            'UPDATE feeding_foods SET active=$3 WHERE program_id=$1 AND id=$2 RETURNING id,name,unit,active', [programId, foodId, active]);
        if (!row) throw new PostNotFoundError('Food suggestion not found');
        await change(tx, programId, { kind: 'food', row });
        await audit(tx, request, actor, active ? 'food_suggestion_restored' : 'food_suggestion_archived', row.id);
        return row;
    });
}

export async function requireActiveFood(tx: SqlExecutor, programId: string, foodId: string): Promise<void> {
    const [row] = await tx.execute('SELECT id FROM feeding_foods WHERE program_id=$1 AND id=$2 AND active', [programId, foodId]);
    if (!row) throw new InputValidationError('Choose an active food suggestion in this program');
}
