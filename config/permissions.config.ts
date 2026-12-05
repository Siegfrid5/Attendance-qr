// Explicit role -> module -> action[] grants. Subsets restrict the admin role's grants.
import type { PermissionsConfig } from '../core/lib/validate.ts';
export default ({
  grants: {
    admin:{accounts:['view','create','update','delete'],news:['view','create','update','delete'],landing:['view'],'sign-in':['view'],'admin-panel':['view']},
    member:{news:['view','create','update','delete'],landing:['view'],'sign-in':['view']},
    'view-only':{news:['view'],landing:['view'],'sign-in':['view']},
  },
  membersViewOtherMembers: true,
  modules: {},
  cleanupModules: null,
} satisfies PermissionsConfig) as PermissionsConfig;
