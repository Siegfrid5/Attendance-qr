// Current creator identity and role govern cross-viewing; UID formatting grants no authority.
import type { PolicyActor, PostResource, PolicyConfig } from './policy-engine.ts';
export function canViewOtherMember({ creator, post, module, config }: { creator?: Pick<PolicyActor, 'uid' | 'role'>; post: PostResource; module: string; config: PolicyConfig }): boolean {
  const enabled = config.permissions.modules[module]?.membersViewOtherMembers
    ?? config.permissions.membersViewOtherMembers;
  return enabled && creator?.uid === post.creatorUid && creator.role === 'member';
}
