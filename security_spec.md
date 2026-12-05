# YT Bible Firestore Security Specification

## 1. Data Invariants
1. Every document lives under `/users/{userId}/...` where `{userId}` matches `request.auth.uid` and `request.auth.token.email_verified == true`.
2. Every workspace entity stores an immutable `ownerId` (or `userId` on private profile) verified equal to `request.auth.uid` on create and unchanged on update.
3. PII (`email`, `displayName`, `photoUrl`) is isolated in `/users/{userId}/private/{docId}` and never exposed to list queries or other users.
4. All timestamps (`createdAt`, `updatedAt`) must equal `request.time` on creation, `createdAt` is immutable on update, and `updatedAt` must equal `request.time` on update.
5. `JobRecord` documents enforce terminal state locking: once `status` becomes `'done'` or `'failed'`, no further updates are permitted.
6. All string fields enforce `.size()` bounds and all list fields enforce `.size() <= MAX` bounds to prevent resource exhaustion.

## 2. The "Dirty Dozen" Attack Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated read/write**: `get(/users/uid1/channels/ch1)` with `auth == null` -> `PERMISSION_DENIED`.
2. **Unverified email write**: `create /users/uid1/channels/ch1` with `auth.uid == 'uid1'` and `email_verified == false` -> `PERMISSION_DENIED`.
3. **Cross-tenant read**: `get(/users/uid2/channels/ch1)` with `auth.uid == 'uid1'` -> `PERMISSION_DENIED`.
4. **Cross-tenant PII snooping**: `get(/users/uid2/private/profile)` with `auth.uid == 'uid1'` -> `PERMISSION_DENIED`.
5. **Identity spoofing on create**: `create /users/uid1/channels/ch1` with `ownerId: 'uid2'` -> `PERMISSION_DENIED`.
6. **Shadow / ghost field injection**: `create /users/uid1/channels/ch1` adding `isAdmin: true` -> `PERMISSION_DENIED` (`hasOnly` blocks unknown fields).
7. **Owner reassignment on update**: `update /users/uid1/channels/ch1` changing `ownerId` -> `PERMISSION_DENIED`.
8. **ID poisoning**: `create /users/uid1/channels/bad$id.with/chars` -> `PERMISSION_DENIED` (`isValidId` rejects non `[a-zA-Z0-9_-]`).
9. **Spoofed timestamp**: `create /users/uid1/videos/vid1` with hardcoded past ISO/Timestamp instead of `request.time` -> `PERMISSION_DENIED`.
10. **Terminal job mutation**: `update /users/uid1/jobs/j1` when existing `status == 'done'` -> `PERMISSION_DENIED`.
11. **Oversized payload / string bomb**: `create /users/uid1/videoDetails/v1` with 2MB `transcript` -> `PERMISSION_DENIED`.
12. **Blanket root collection query**: `list /users` or `get /test/connection` -> `PERMISSION_DENIED`.
