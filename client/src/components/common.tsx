// Accessible presentation helpers, without a component framework.
import type { ReactNode, ComponentType } from 'react';
import type { ModuleDescriptor } from '../../../server/runtime.ts';
export function ErrorNotice({ text }: {
    text: string;
}) { return text ? <p className="notice error" role="alert">{text}</p> : null; }
export function Empty({ children }: {
    children: ReactNode;
}) { return <p className="empty">{children}</p>; }
export interface ClientModule {
    id: string;
    View: ComponentType<{
        module: ModuleDescriptor;
    }>;
}
