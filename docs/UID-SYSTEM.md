# UID system

Default persisted-account UIDs are `001-YYYY-MM-NNNN` (IT), `002-YYYY-MM-NNNN` (admin),
`003-YYYY-MM-NNNN` (member), and `004-YYYY-MM-RRRR-NNNN` (view-only).
One account counter is shared across these roles. Anonymous guests use the view-only format
but a separate guest counter and create no account row. Persisted view-only accounts use
random values 0000–4999; anonymous guests use 5000–9999. These disjoint ranges prevent
the two counter streams from generating the same full UID. Guest issuance stores that identity
in its session row, not an account row. At capacity, public anonymous fallback has neither a
UID nor a stored session.

Post UIDs are `<creator-uid>::<post-number>` with one global post counter and at least six
digits. Account/guest values have at least four digits. Values grow rather than wrap or
truncate, and remain bigint throughout. The database raises an error at its signed-bigint
limit instead of wrapping. Guest randomness uses Web Crypto rejection sampling, including
leading zeroes. The random part is for identity variation, never authentication.

UTC determines year/month by default; change `timezone` to another Intl/IANA timezone.
IT/admin/member codes can be changed to letters. Config validation rejects duplicate codes,
invalid widths/timezones, and unsupported strategies. Letter codes use the default formatter;
the separate alphabetical and hashed strategies remain unimplemented.

```ts
import entry from '../dovetail.config.ts';
import { validateConfig } from '../core/lib/validate.ts';
import { createUidGenerator } from '../core/uid/generator.ts';
import { createPostUid } from '../core/uid/post-uid.ts';

const config = validateConfig(entry);
// counter is an already-configured database adapter.
const identities = createUidGenerator({ counter, config: config.uid });
const memberUid = await identities.account('member');
const guestUid = await identities.guest();
const postUid = await createPostUid({ creatorUid: memberUid, counter, config: config.uid });
```

Standalone `nextCounter` performs atomic UPDATE/RETURNING and commits before returning;
failed later work can leave permanent gaps. Phase 2 account creation instead uses the
transaction callback's `nextCounter`: authorization, validation, counter increment, account
insert and audit commit together. Rejected creations roll back the increment. This approved
atomic behavior supersedes Phase 1's separate-allocation rule for service-created accounts.
Committed allocations are never recycled or derived from account counts/maxima. Counter
triggers prevent resetting, renaming, deleting and truncating the three counter rows.

Role changes preserve the existing UID and its historical prefix. Authorization uses current
roles and configured grants, never UID prefixes. Cross-member reads require the cross-view
switch, a creator identity matching the post, the creator's current member role and permitted
visibility. An admin changed to member follows the same rules as other members without an
ID rewrite. Changing configured role codes does not change access to older records.

Dates, counter access, and a random draw can be injected for unit testing. Injected random
sources return integers 0–4999; the generator adds 5000 for guests. Allocation fails closed if the
counter row is missing. Public UID helpers expect validated configuration. UID strings
identify and trace only; authentication uses opaque bearer tokens whose SHA-256 digests are
stored in sessions.

Phase 3 guest issuance binds the injected UID counter to its session/selected-visit
transaction. Audit failure rolls back that guest allocation. Capacity fallback consumes
no UID and has no fabricated anonymous identifier. Standalone guest allocations keep
their independently committed behavior. This supplements Phase 2's account allocation rule.

Phase 4 post creation also uses the transaction-bound counter, after authorization and content
validation. UID allocation, insertion and mandatory audit commit together; rollback consumes no
post number. Updates, soft deletion, restoration and version restoration preserve the post UID
and creator. Physical post/version cleanup never resets any counter. Revisions and version IDs
are separate decimal-string concurrency/history identifiers, not part of the UID format.

## Developer-owned UID strategies

The default scheme is the only implemented strategy. Letter IT/admin/member codes already work
inside it. The alphabetical and hashed files are fail-fast extension stubs, not selectable
implementations or promised framework features. A hashed identifier is an identity choice,
not an authentication credential or a replacement for authoritative role checks.

Before implementing a different scheme in a fork:

1. Define uniqueness, collision handling, allowed characters, public exposure and compatibility
   with existing IDs. Preserve committed identities, foreign references and audit traces;
   support mixed old/new formats deliberately rather than automatically rewriting stored UIDs.
2. Update [config validation](../core/lib/validate.ts), the UID config and
   [generator wiring](../core/uid/generator.ts). Validation currently accepts only default and
   the generator imports its formatter directly; adding a file or changing a string is insufficient.
   Account creation and guest issuance construct the generator within their service transactions.
3. Review [post-ID validation](../core/uid/post-uid.ts), which expects the current creator-UID
   format before appending the global post number. Review every consumer of the new representation.
4. Preserve [member visibility checks](../core/rbac/member-visibility.ts): the cross-view switch,
   matching persisted creator identity, current member role and permitted visibility still apply.
   UID formatting and historical prefixes do not determine authorization; a new representation
   must preserve exact identity matching without adding permissions through its format.
5. Keep the existing transaction-bound counters where used: rejected mutations roll back
   allocations, committed allocations are never recycled and role changes preserve identity.
   Hashing an allocated value does not remove those allocation or collision responsibilities.
6. Verify configuration rejection, uniqueness/collisions, account/guest separation, post IDs,
   rollback and concurrent allocation, mixed-format reads, role changes and member visibility.
   Extend [UID unit tests](../tests/unit/uid.test.ts) and the relevant
   [shared service contracts](../adapters/contract-tests/); update policy vectors deliberately
   only if the developer explicitly chooses a different authorization policy.

This guide adds no strategy selection API, formatter hook or migration. Committed identities
are never rewritten automatically.
