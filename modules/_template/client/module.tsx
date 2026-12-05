// This view also opens inside the admin/Overwatch module inspector.
import type { ClientModule } from '../../../client/src/components/common.tsx';
import type { ModuleDescriptor } from '../../../server/runtime.ts';
function ModuleView({ module }: { module: ModuleDescriptor }): import('react').ReactNode {
    return <section><h1>{module.name}</h1><p>Your module is ready for development.</p></section>;
}
export default { id: '__MODULE_ID__', View: ModuleView } satisfies ClientModule;
