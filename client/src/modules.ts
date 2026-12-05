// Only client bindings enter this map; server definitions remain outside the browser bundle.
import type { ClientModule } from './components/common.tsx';
const entries = import.meta.glob<ClientModule>(['../../modules/**/client/module.tsx', '!../../modules/_template/**'], { eager: true, import: 'default' });
export const moduleViews = new Map(Object.values(entries).map(entry => [entry.id, entry.View]));
