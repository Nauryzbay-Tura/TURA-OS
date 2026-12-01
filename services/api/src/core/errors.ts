export class HttpError extends Error {
  constructor(public status: number, public code: string, message?: string, public details?: unknown) {
    super(message ?? code);
  }
}
export const notFound = (what = 'resource') => new HttpError(404, 'not_found', `${what} not found`);
// 404 instead of 403 for records outside the caller's scope: do not reveal existence (IDOR hardening).
export const hidden = (what = 'resource') => notFound(what);
export const forbidden = (msg = 'forbidden') => new HttpError(403, 'forbidden', msg);
export const conflict = (msg: string, details?: unknown) => new HttpError(409, 'conflict', msg, details);
export const badRequest = (msg: string, details?: unknown) => new HttpError(400, 'bad_request', msg, details);
