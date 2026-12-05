// Auth facade. Runtime detection and the only Argon2 import stay in core/lib/password.ts.
export { hashPassword, verifyPassword, needsRehash, validatePassword, rehashVerifiedPassword } from '../lib/password.ts';
