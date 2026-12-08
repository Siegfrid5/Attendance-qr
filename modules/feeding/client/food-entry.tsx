import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { foodUnits, MAX_FOOD_LINES, MAX_FOOD_NAME_LENGTH, MAX_PACKAGE_QUANTITY, unitLabel } from './contracts.ts';
import type { FoodLine, FoodSuggestion, FoodUnit } from './contracts.ts';

export function FoodUnitSelect({ value, onChange }: { value: FoodUnit; onChange: (unit: FoodUnit) => void }): ReactNode {
    return <select value={value} onChange={event => {
        const unit = foodUnits.find(item => item === event.target.value);
        if (unit) onChange(unit);
    }}>{foodUnits.map(unit => <option key={unit}>{unit}</option>)}</select>;
}

export function FoodEntry({ foods, suggestions, onChange, onDraftChange, disabled }: {
    foods: FoodLine[]; suggestions: FoodSuggestion[]; onChange: (foods: FoodLine[]) => void;
    onDraftChange: (hasDraft: boolean) => void; disabled: boolean;
}): ReactNode {
    const [typed, setTyped] = useState(''), [adding, setAdding] = useState(true), [custom, setCustom] = useState(false);
    const [unit, setUnit] = useState<FoodUnit>('piece');
    const input = useRef<HTMLInputElement>(null);
    const name = typed.trim().normalize('NFC'), search = name.toLocaleLowerCase('en');
    const matches = search ? suggestions.filter(food => food.name.toLocaleLowerCase('en').includes(search)).slice(0, 6) : [];
    const canAdd = foods.length < MAX_FOOD_LINES;

    function setQuantity(index: number, quantity: number): void {
        onChange(foods.map((food, i) => i === index ? { ...food, quantity } : food));
    }
    function add(food: Omit<FoodLine, 'quantity'>): void {
        const index = foods.findIndex(line => line.name.toLocaleLowerCase('en') === food.name.toLocaleLowerCase('en') && line.unit === food.unit);
        if (index >= 0) setQuantity(index, Math.min(MAX_PACKAGE_QUANTITY, Math.max(1, foods[index].quantity + 1)));
        else if (canAdd) onChange([...foods, { ...food, quantity: 1 }]);
        setAdding(false); setTyped(''); setCustom(false); onDraftChange(false);
    }

    return <fieldset className="food-entry section-stack" disabled={disabled}>
        <legend className={adding || !foods.length ? 'visually-hidden' : undefined}>Food given</legend>
        {foods.length > 0 && <ul className="food-lines plain-list">{foods.map((food, index) => <li key={food.name + '|' + food.unit}>
            <div><strong>{food.name}</strong><small>{unitLabel(food.unit, food.quantity)}</small></div>
            <div className="food-quantity">
                <label className="visually-hidden" htmlFor={'food-quantity-' + index}>Quantity of {food.name} in {unitLabel(food.unit, 2)}</label>
                <input id={'food-quantity-' + index} type="number" min={1} max={MAX_PACKAGE_QUANTITY} required value={food.quantity || ''}
                    onChange={event => setQuantity(index, Number(event.target.value))}/>
                <button type="button" className="secondary" aria-label={'Add one ' + food.unit + ' of ' + food.name}
                    disabled={food.quantity >= MAX_PACKAGE_QUANTITY} onClick={() => setQuantity(index, Math.max(1, food.quantity + 1))}>+</button>
                <button type="button" className="secondary" aria-label={'Remove ' + food.name + ' in ' + unitLabel(food.unit, 2)}
                    onClick={() => onChange(foods.filter((_, i) => i !== index))}>Remove</button>
            </div>
        </li>)}</ul>}
        {canAdd && (adding || foods.length === 0) && <div className="section-stack">
            <label>Food given<input ref={input} value={typed} placeholder="Search or type a food" maxLength={MAX_FOOD_NAME_LENGTH} autoComplete="off"
                onChange={event => { setTyped(event.target.value); setCustom(false); onDraftChange(!!event.target.value.trim()); }}
                onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (name) setCustom(true); } }}/></label>
            {!custom && name && <div className="button-row">
                {matches.map(food => <button type="button" className="secondary" key={food.id}
                    onClick={() => add({ name: food.name, unit: food.unit, foodId: food.id })}>{food.name} · {food.unit}</button>)}
                <button type="button" className="secondary" onClick={() => setCustom(true)}>Use “{name}”</button>
            </div>}
            {custom && name && <div className="button-row">
                <label>Unit<FoodUnitSelect value={unit} onChange={setUnit}/></label>
                <button type="button" onClick={() => add({ name, unit, foodId: null })}>Add food</button>
            </div>}
        </div>}
        {canAdd && !adding && foods.length > 0 && <button className="secondary" type="button" onClick={() => { setAdding(true); requestAnimationFrame(() => input.current?.focus()); }}>Add another food</button>}
        {!canAdd && <small>This handout has {MAX_FOOD_LINES} food lines.</small>}
    </fieldset>;
}
