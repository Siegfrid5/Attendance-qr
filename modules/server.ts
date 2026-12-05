// Import trusted modules/<id>/server/routes.ts here and add their ServerModule exports.
import type { ServerModule } from '../server/modules.ts';
import { feedingRoutes } from './feeding/server/routes.ts';
export default [feedingRoutes] satisfies readonly ServerModule[];
