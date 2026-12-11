export class HttpError extends Error {
  constructor(public status: number, message: string, public code = 'error', public details?: unknown) {
    super(message);
  }
}
export const notFound = (what = 'Not found') => new HttpError(404, what, 'not_found');
export const forbidden = () => new HttpError(403, 'You do not have access to this resource', 'forbidden');
export const conflict = (msg: string, details?: unknown) => new HttpError(409, msg, 'conflict', details);
export const badRequest = (msg: string, details?: unknown) => new HttpError(400, msg, 'bad_request', details);
