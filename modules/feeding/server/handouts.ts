import type { SqlExecutor } from '../../../core/lib/db.ts';
import type { FoodAmount, Reports, ReviewEffect } from '../client/contracts.ts';

export const receiptReview = `LEFT JOIN LATERAL (
    SELECT decision,quantity FROM feeding_reviews r WHERE r.event_id=e.id AND r.line_index IS NULL
    ORDER BY r.reviewed_at DESC,r.id DESC LIMIT 1
) receipt_review ON true`;
export const receiptQuantity = "CASE receipt_review.decision WHEN 'void' THEN 0 WHEN 'quantity' THEN receipt_review.quantity ELSE e.quantity END";
export const receiptVoided = "coalesce(receipt_review.decision='void',false)";

const reviewedFoods = `SELECT f.position,coalesce(food_match.name,f.item->>'name') AS name,f.item->>'unit' AS unit,
        coalesce(line_review.quantity,(f.item->>'quantity')::int) AS quantity
    FROM jsonb_array_elements(e.foods) WITH ORDINALITY AS f(item,position)
    LEFT JOIN LATERAL (
        SELECT r.quantity FROM feeding_reviews r WHERE r.event_id=e.id AND r.line_index=f.position-1 AND r.decision='quantity'
        ORDER BY r.reviewed_at DESC,r.id DESC LIMIT 1
    ) line_review ON true
    LEFT JOIN LATERAL (
        SELECT s.name FROM feeding_reviews r JOIN feeding_foods s ON s.program_id=r.program_id AND s.id=r.food_id
        WHERE r.event_id=e.id AND r.line_index=f.position-1 AND r.decision='match'
        ORDER BY r.reviewed_at DESC,r.id DESC LIMIT 1
    ) food_match ON true`;

export const effectiveFoods = `(SELECT jsonb_agg(jsonb_build_object('name',item.name,'unit',item.unit,'quantity',item.quantity) ORDER BY item.position)
    FROM (${reviewedFoods}) item)`;

export async function handoutEffect(tx: SqlExecutor, eventId: string): Promise<ReviewEffect> {
    const [current] = await tx.execute<ReviewEffect>(`SELECT ${receiptQuantity} AS quantity,${receiptVoided} AS voided,
        ${effectiveFoods} AS foods FROM feeding_events e ${receiptReview} WHERE e.id=$1`, [eventId]);
    return current;
}

export async function handoutTotals(tx: SqlExecutor, programId: string): Promise<Reports> {
    const counts = await tx.execute<{ serviceDate: string | null; round: string | null; people: number; handouts: number }>(`SELECT
        m.service_date::text AS "serviceDate", m.name AS round,
        count(DISTINCT e.enrollment_id)::float8 AS people,count(*)::float8 AS handouts
        FROM feeding_events e JOIN feeding_meals m ON m.id=e.meal_id ${receiptReview}
        WHERE e.program_id=$1 AND e.kind='handover' AND NOT ${receiptVoided}
        GROUP BY GROUPING SETS ((), (m.service_date), (m.service_date,m.name))
        ORDER BY m.service_date NULLS FIRST,m.name NULLS FIRST`, [programId]);
    const byFood = await tx.execute<FoodAmount>(`SELECT min(item.name) AS name,item.unit,sum(item.quantity)::float8 AS quantity
        FROM feeding_events e ${receiptReview}
        CROSS JOIN LATERAL (
            ${reviewedFoods}
            UNION ALL SELECT 0,'Food unspecified','package',${receiptQuantity} WHERE e.foods IS NULL
        ) item
        WHERE e.program_id=$1 AND e.kind='handover' AND NOT ${receiptVoided}
        GROUP BY lower(item.name),item.unit ORDER BY lower(item.name),item.unit`, [programId]);
    return {
        people: counts[0]?.people ?? 0, handouts: counts[0]?.handouts ?? 0,
        byDay: counts.flatMap(row => row.serviceDate && row.round === null
            ? [{ serviceDate: row.serviceDate, people: row.people, handouts: row.handouts }] : []),
        byRound: counts.flatMap(row => row.serviceDate && row.round !== null
            ? [{ serviceDate: row.serviceDate, round: row.round, handouts: row.handouts }] : []),
        byFood,
    };
}
