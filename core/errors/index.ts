// Small framework errors. Keep policy reasons separate from validation/storage failures.
import type { ReasonCode } from '../rbac/reason-codes.ts';
export class DovetailError extends Error {
  constructor(message: string, options?: ErrorOptions) { super(message, options); this.name = new.target.name; }
}
export class ConfigurationError extends DovetailError {}
export class InvalidUidError extends DovetailError {}
export class DatabaseError extends DovetailError {}
export class NotImplementedError extends DovetailError {}
export class InputValidationError extends DovetailError {}
export class AccountConflictError extends DovetailError {}
export class AccountSlotError extends DovetailError {}
export class AccountNotFoundError extends DovetailError {}
export class PasswordError extends DovetailError {}
export class AuthorizationError extends DovetailError {
  declare reason: ReasonCode;
  constructor(reason: ReasonCode) { super('Authorization denied'); this.reason = reason; }
}

export class SessionError extends DovetailError {}
export class GuestCapacityError extends DovetailError {}
export class CsrfError extends DovetailError {}

export class PostNotFoundError extends DovetailError {}
export class PostConflictError extends DovetailError {
  readonly expectedRevision:string;readonly actualRevision:string;
  constructor(expectedRevision:string,actualRevision:string){super('Post revision conflict');this.expectedRevision=expectedRevision;this.actualRevision=actualRevision;}
}
export class StorageError extends DovetailError {}
export class StorageQuotaError extends StorageError {}
export class CleanupConflictError extends DovetailError {}

export class AuthenticationError extends DovetailError {constructor(){super('Invalid credentials');}}
export class RateLimitError extends DovetailError {constructor(readonlyRetryAfter:number){super('Request limit reached');this.retryAfter=readonlyRetryAfter;}readonly retryAfter:number;}
export class AdmissionError extends DovetailError {}
export class HttpInputError extends DovetailError {constructor(message:string,readonlyStatus:number){super(message);this.status=readonlyStatus;}readonly status:number;}
