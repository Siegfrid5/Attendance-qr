// Ownership uses exact persisted identifiers, never a prefix or caller assertion.
export function ownsPost(actor: { uid?: unknown } | null | undefined, post: { creatorUid?: unknown } | null | undefined) {
  return typeof actor?.uid === 'string' && actor.uid.length > 0 && actor.uid === post?.creatorUid;
}
