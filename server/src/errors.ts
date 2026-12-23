// errors.ts — PROTOCOL §1 error contract: HTTP status + `{ error: { code, message, details? } }`; the same object rides in WS `ack.error`.
import type { ErrorCode } from './protocol.ts';

export const STATUS_OF: Record<ErrorCode, number> = {
  unauthorized: 401, forbidden: 403, not_found: 404, invalid_request: 400, conflict: 409, busy: 409, rate_limited: 429, gone: 410, server_error: 500, unavailable: 503,
};

export class ApiError extends Error {
  constructor(public readonly code: ErrorCode, message: string, public readonly details?: Record<string, unknown>, public readonly status: number = STATUS_OF[code]) {
    super(message);
    this.name = 'ApiError';
  }
  toJSON(): { error: { code: ErrorCode; message: string; details?: Record<string, unknown> } } {
    return { error: { code: this.code, message: this.message, ...(this.details ? { details: this.details } : {}) } };
  }
}
export const apiError = (code: ErrorCode, message: string, details?: Record<string, unknown>): ApiError => new ApiError(code, message, details);
