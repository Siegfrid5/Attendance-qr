// Pure default-deny policy. Inputs come from trusted database/registry boundaries.
import type { Action, ReasonCode } from './reason-codes.ts';
import type { Role, AccountStatus, GrantMap, RolesConfig, PermissionsConfig } from '../lib/validate.ts';
import { ACTIONS, REASONS as R } from './reason-codes.ts';
import { ownsPost } from './ownership.ts';
import { canViewOtherMember } from './member-visibility.ts';

export function grantActions(map: GrantMap = {}, module: string): Action[] {
  return Object.hasOwn(map, module) ? map[module] : (Object.hasOwn(map, '*') ? map['*'] : []);
}
export function effectiveActions(account: PermissionSubject, module: string, config: PolicyConfig): Action[] {
  if (account.role === 'IT') return [...ACTIONS];
  const map = Object.hasOwn(config.permissions.grants, account.role) ? config.permissions.grants[account.role] : {};
  const base = grantActions(map, module);
  const allowed = account.role === 'view-only' ? base.filter(action => action === 'view') : base;
  if (account.role !== 'admin' || account.subset == null) return allowed;
  if (!Object.hasOwn(config.roles.subsets, account.subset)) return [];
  const subset = grantActions(config.roles.subsets[account.subset].grants, module);
  return allowed.filter(action => subset.includes(action));
}
export function canDelegate(actor: PermissionSubject, target: PermissionSubject, config: PolicyConfig) {
  const modules = new Set(['*', 'accounts', ...Object.keys(config.permissions.modules)]);
  // Config validation rejects undefined maps; omitted roles have no entry here.
  for (const map of Object.values(config.permissions.grants)) for (const module of Object.keys(map!)) modules.add(module);
  for (const subset of Object.values(config.roles.subsets)) for (const module of Object.keys(subset.grants)) modules.add(module);
  return [...modules].every(module => effectiveActions(target, module, config)
    .every(action => effectiveActions(actor, module, config).includes(action)));
}
const decision = (reason: ReasonCode): PolicyDecision => ({ allowed: reason.startsWith('ALLOW_'), reason });
const validRole = (role: string) => ['IT', 'admin', 'member', 'view-only'].includes(role);
export function evaluatePolicy(input: PolicyInput, config: PolicyConfig): PolicyDecision;
export function evaluatePolicy(input: unknown, config: PolicyConfig): PolicyDecision;
export function evaluatePolicy(input: unknown, config: PolicyConfig): PolicyDecision {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return decision(R.DENY_INVALID_ACTOR);
  const { actor, action, module, resource, creator, proposed } = input as PolicyInput;
  if (!actor || typeof actor.uid !== 'string' || !actor.uid || !validRole(actor.role)) return decision(R.DENY_INVALID_ACTOR);
  if (actor.status !== 'active') return decision(R.DENY_INACTIVE_ACTOR);
  if (!ACTIONS.includes(action)) return decision(R.DENY_UNKNOWN_ACTION);
  if (typeof module !== 'string' || !module || module === '*') return decision(R.DENY_INVALID_RESOURCE);
  if (resource != null && (!['post', 'account'].includes(resource.kind) || typeof resource.uid !== 'string' || !resource.uid)) return decision(R.DENY_INVALID_RESOURCE);
  if (resource?.kind === 'account' && (module !== 'accounts' || !validRole(resource.role))) return decision(R.DENY_INVALID_RESOURCE);
  if (resource?.kind === 'post' && (resource.module !== module || typeof resource.creatorUid !== 'string' || !resource.creatorUid
    || !['owner', 'members', 'module'].includes(resource.visibility))) return decision(R.DENY_INVALID_RESOURCE);
  if (['update', 'delete'].includes(action) && !resource) return decision(R.DENY_INVALID_RESOURCE);
  if (proposed != null && (typeof proposed !== 'object' || !validRole(proposed.role))) return decision(R.DENY_INVALID_RESOURCE);
  if (module === 'accounts') {
    if (resource && resource.kind !== 'account') return decision(R.DENY_INVALID_RESOURCE);
    if (resource?.role === 'IT' && (actor.role !== 'IT' || action === 'delete'
      || (proposed && (proposed.role !== 'IT' || proposed.status !== 'active')))) return decision(R.DENY_PROTECTED_IT);
    if (proposed?.role === 'IT' && resource?.role !== 'IT') return decision(R.DENY_PROTECTED_IT);
  }
  if (actor.role === 'IT') return decision(R.ALLOW_IT);
  if (actor.role === 'view-only' && action !== 'view') return decision(R.DENY_READ_ONLY);
  if (module === 'accounts' && actor.role !== 'admin') return decision(R.DENY_HIERARCHY);
  if (!effectiveActions(actor, module, config).includes(action)) return decision(R.DENY_MISSING_GRANT);
  if (module === 'accounts' && action !== 'view') {
    const peer = resource?.role === 'admin' && resource.uid !== actor.uid;
    const createsPeer = proposed?.role === 'admin' && resource?.uid !== actor.uid;
    if (!config.roles.adminManagesAdmins && (peer || createsPeer)) return decision(R.DENY_ADMIN_PEER_DISABLED);
    if ((resource?.role === 'admin' && !canDelegate(actor, resource, config))
      || (proposed && !canDelegate(actor, proposed, config))) return decision(R.DENY_DELEGATION);
  }
  if (resource?.kind !== 'post') return decision(R.ALLOW_GRANT);
  const owner = ownsPost(actor, resource);
  if (actor.role === 'admin') return decision(R.ALLOW_GRANT);
  if (action !== 'view') return decision(owner ? R.ALLOW_OWNER : R.DENY_OWNERSHIP);
  if (owner) return decision(R.ALLOW_OWNER);
  if (actor.role === 'member' && !canViewOtherMember({ creator, post: resource, module, config })) return decision(R.DENY_MEMBER_SCOPE);
  if (resource.visibility === 'owner' || (resource.visibility === 'members' && actor.role !== 'member')) return decision(R.DENY_VISIBILITY);
  return decision(R.ALLOW_GRANT);
}

export interface PermissionSubject { role: Role; subset?: string | null; }
export interface PolicyActor extends PermissionSubject { uid: string; status: AccountStatus; }
export interface PostResource {
  kind: 'post'; uid: string; module: string; creatorUid: string; visibility: 'owner' | 'members' | 'module';
  role?: never;
}
export interface AccountResource extends PermissionSubject { kind: 'account'; uid: string; status?: AccountStatus; }
export interface PolicyInput {
  actor?: PolicyActor; action: Action; module: string; resource?: PostResource | AccountResource;
  creator?: Pick<PolicyActor, 'uid' | 'role'>; proposed?: PermissionSubject & { status?: AccountStatus };
}
export interface PolicyDecision { allowed: boolean; reason: ReasonCode; }
export interface PolicyConfig {
  roles: Pick<RolesConfig, 'adminManagesAdmins' | 'subsets'>;
  permissions: Omit<PermissionsConfig, 'cleanupModules'>;
}
