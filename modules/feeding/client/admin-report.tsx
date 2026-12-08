import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { api, message } from '../../../client/src/api/client.ts';
import { formatProgramTime, handoutFoods, unitLabel } from './contracts.ts';
import type { FoodAmount, FoodSuggestion, LedgerPage, LogRow, Meal, Program, Reports, Review } from './contracts.ts';
import { field, Notices, ProgramBadge, programApi, useTask } from './admin-common.tsx';

function FoodAmounts({ foods }: { foods: FoodAmount[] }): ReactNode {
    return <ul className="plain-list food-amounts">{foods.map((food, index) => <li key={index}>
        <span>{food.name}</span><b>{food.quantity.toLocaleString()} {unitLabel(food.unit, food.quantity)}</b>
    </li>)}</ul>;
}

function ProgramReport({ program, totals }: { program: Program; totals?: Reports }): ReactNode {
    return <section className="program-report section-stack" aria-label="Program report">
        <header className="panel section-stack">
            <div className="section-heading"><h1>{program.name}</h1><ProgramBadge program={program}/></div>
            <dl className="program-dates">
                <div><dt>First service date</dt><dd>{program.startsOn}</dd></div>
                <div><dt>Last service date</dt><dd>{program.endsOn}</dd></div>
                <div><dt>Timezone</dt><dd>{program.timezone}</dd></div>
            </dl>
            {program.endedAt && <p className="muted">Ended {formatProgramTime(program.endedAt, program.timezone)}</p>}
        </header>
        {totals && <div className="two-columns report-totals">
            <section className="metric-panel section-stack">
                <dl className="program-dates report-counts">
                    <div><dt>Unique people served</dt><dd>{totals.people.toLocaleString()}</dd></div>
                    <div><dt>Handouts</dt><dd>{totals.handouts.toLocaleString()}</dd></div>
                </dl>
                {totals.byDay.length > 0 && <ul className="plain-list">{totals.byDay.map(day => <li key={day.serviceDate}>
                    {day.serviceDate} <b>{day.people} {day.people === 1 ? 'person' : 'people'} · {day.handouts} {day.handouts === 1 ? 'handout' : 'handouts'}</b>
                </li>)}</ul>}
            </section>
            <section className="panel section-stack">
                <h2>Food distribution</h2>
                {totals.byFood.length ? <FoodAmounts foods={totals.byFood}/> : <p>No food distributed yet.</p>}
            </section>
            {totals.byRound.length > 0 && <section className="panel section-stack">
                <h2>Handouts by round</h2>
                <ul className="plain-list">{totals.byRound.map(round => <li key={round.serviceDate + round.round}>
                    {round.serviceDate} · {round.round} <b>{round.handouts} {round.handouts === 1 ? 'handout' : 'handouts'}</b>
                </li>)}</ul>
            </section>}
        </div>}
    </section>;
}

const decisions = { keep: 'Uphold handout', void: 'Void handout', quantity: 'Correct quantity', match: 'Match food name' } as const;

function reviewDescription(review: Review, row: LogRow): string {
    const line = review.lineIndex === null ? undefined : row.foods?.[review.lineIndex];
    if (review.decision === 'quantity') return `${line?.name ?? 'Food unspecified'} updated to ${review.quantity} ${unitLabel(line?.unit ?? 'package', review.quantity ?? 0)}`;
    if (review.decision === 'match') return `${line?.name ?? 'Food'} matched to ${review.food}`;
    return decisions[review.decision];
}

export function ProgramDetail({ program }: { program: Program }): ReactNode {
    const task = useTask(), path = programApi(program);
    const detail = useRef<HTMLElement>(null);
    const [data, setData] = useState<LedgerPage | null>(null), [rounds, setRounds] = useState<Meal[]>([]), [suggestions, setSuggestions] = useState<FoodSuggestion[]>([]);
    const [query, setQuery] = useState(new URLSearchParams()), [review, setReview] = useState<LogRow | null>(null);
    const [decision, setDecision] = useState('keep'), [lineIndex, setLineIndex] = useState(0);
    const current = data?.program ?? program;
    const currentFood = review?.effectiveFoods?.[lineIndex];
    function fetchLog(params: URLSearchParams): Promise<LedgerPage> { return api<LedgerPage>(path + '/logs?' + params); }
    async function load(params: URLSearchParams): Promise<void> { setData(await fetchLog(params)); }
    useEffect(() => {
        void load(new URLSearchParams()).catch(cause => task.setError(message(cause)));
        void api<Meal[]>(path + '/meals').then(setRounds, cause => task.setError(message(cause)));
        void api<FoodSuggestion[]>(path + '/foods').then(rows => setSuggestions(rows.filter(row => row.active)), cause => task.setError(message(cause)));
    }, [path]);
    function print(): void {
        void task.run(async () => {
            const report = await fetchLog(query);
            if (!detail.current) return;
            flushSync(() => setData(report));
            window.print();
        });
    }
    function filter(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const next = new URLSearchParams();
        for (const [key,value] of new FormData(event.currentTarget)) if (typeof value === 'string' && value.trim()) next.set(key,value.trim());
        setQuery(next);
        void task.run(() => load(next));
    }
    function submitReview(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        if (!review) return;
        const fields = new FormData(event.currentTarget);
        void task.run(async () => {
            await api(path + '/reviews', 'POST', { eventId: review.id, decision, reason: field(fields, 'reason'),
                ...(decision === 'quantity' ? { quantity: Number(fields.get('quantity')), ...(review.foods ? { lineIndex } : {}) } : {}),
                ...(decision === 'match' ? { foodId: field(fields, 'food'), lineIndex } : {}) });
            await load(query); setReview(null);
        }, 'Review saved and totals updated.');
    }
    function page(offset: number): void {
        const next = new URLSearchParams(query);
        next.set('offset', String(offset)); setQuery(next);
        void task.run(() => load(next));
    }
    return <section className="program-detail section-stack" ref={detail}>
        <button onClick={print} disabled={!data || task.busy}>Print report</button>
        <ProgramReport program={current} totals={data?.totals}/>
        <h2>Distribution log</h2>
        <Notices {...task}/>
        <form className="panel section-stack" onSubmit={filter}>
            <div className="field-grid">
                <label>Date<input name="date" type="date"/></label>
                <label>Round<select name="mealId"><option value="">All rounds</option>{rounds.map(round => <option key={round.id} value={round.id}>{round.serviceDate} · {round.name}</option>)}</select></label>
                <label>Participant name or ID<input name="participant"/></label>
                <label>Officer username<input name="officer"/></label>
                <label>Receipt ID<input name="receipt"/></label>
            </div>
            <label className="check-row"><input type="checkbox" name="unmatched" value="1"/>Unmatched food names</label>
            <button disabled={task.busy}>Filter log</button>
        </form>
        {review && <form className="panel section-stack" onSubmit={submitReview}>
            <h3>Review {review.participant ?? review.lookupId}’s handout</h3>
            <div className="field-grid">
                <label>Decision<select value={decision} onChange={event => setDecision(event.target.value)}>
                    <option value="keep">{decisions.keep}</option><option value="void">{decisions.void}</option><option value="quantity">{decisions.quantity}</option>
                    {review.foods && <option value="match" disabled={!suggestions.length}>{decisions.match}</option>}
                </select></label>
                {!!review.foods?.length && (decision === 'quantity' || decision === 'match') && <label>Food line<select value={lineIndex} onChange={event => setLineIndex(Number(event.target.value))}>
                    {review.foods.map((food, index) => <option key={index} value={index}>{food.name} · {food.unit}</option>)}
                </select></label>}
                {decision === 'quantity' && <label>Actual quantity<input key={lineIndex} name="quantity" type="number" min={1} max={1000} required defaultValue={currentFood?.quantity ?? review.effectiveQuantity ?? review.quantity ?? 1}/></label>}
                {decision === 'match' && <label>Standard food<select name="food" required defaultValue=""><option value="">Choose a food</option>
                    {suggestions.map(food => <option key={food.id} value={food.id}>{food.name} · {food.unit}</option>)}
                </select></label>}
                <label>Reason<input name="reason" maxLength={100} required/></label>
            </div>
            {decision === 'match' && <p className="muted">The report will use the standard name and the officer’s recorded unit.</p>}
            <div className="button-row"><button disabled={task.busy}>Save review</button><button type="button" className="secondary" onClick={() => setReview(null)}>Cancel</button></div>
        </form>}
        <section className="panel section-stack">
            <h3>Scans and handouts</h3>
            {data?.rows.length ? <div className="table-wrap"><table>
                <thead><tr><th>Participant</th><th>Round</th><th>Original time</th><th>Officer and station</th><th>Record</th></tr></thead>
                <tbody>{data.rows.map(row => <tr key={row.id}>
                    <td>{row.participant ?? 'Unresolved lookup'}<small>{row.lookupId}</small></td><td>{row.meal}<small>{row.serviceDate}</small></td>
                    <td>{formatProgramTime(row.capturedAt, program.timezone)}<small>Received {formatProgramTime(row.receivedAt, program.timezone)}</small></td>
                    <td>{row.officer}<small>{row.device}</small></td><td>
                        {row.kind === 'scan' ? 'Scan' : row.voided ? 'Voided handout' : <FoodAmounts foods={handoutFoods(row.effectiveFoods, row.effectiveQuantity)}/>}
                        {row.needsReview && <small className="warning">{row.clockWarning ? 'Check device time' : 'Repeat serving to review'}</small>}
                        {row.repeatAcknowledged && <small>Additional serving confirmed</small>}
                        {row.foods?.some((food, index) => !food.foodId && !row.reviews.some(entry => entry.lineIndex === index && entry.decision === 'match')) && <small>Typed food name</small>}
                        {row.recoveredBy && <small>Recovered by {row.recoveredBy} · {row.recoveryReason}</small>}
                        <details><summary>Receipt and reviews</summary><code>{row.id}</code>
                            {row.parentId && <small>Scan {row.parentId}</small>}
                            {row.kind === 'handover' && <><small>Originally recorded</small><FoodAmounts foods={handoutFoods(row.foods, row.quantity)}/></>}
                            {row.reviews.map(entry => <small key={entry.id}>{reviewDescription(entry, row)} · {entry.reviewer} · {entry.reason} · {formatProgramTime(entry.reviewedAt, program.timezone)}</small>)}
                        </details>
                        {row.kind === 'handover' && <button className="secondary compact" onClick={() => { setReview(row); setDecision('keep'); setLineIndex(0); }}>Review</button>}
                    </td>
                </tr>)}</tbody>
            </table></div> : <p>{data ? 'No records match.' : 'Loading records…'}</p>}
            <div className="button-row">
                {Number(query.get('offset') ?? 0) > 0 && <button className="secondary" disabled={task.busy} onClick={() => page(Math.max(0, Number(query.get('offset')) - 50))}>Previous page</button>}
                {data?.nextOffset != null && <button className="secondary" disabled={task.busy} onClick={() => page(data.nextOffset!)}>Next page</button>}
            </div>
        </section>
    </section>;
}
