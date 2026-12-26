import { HttpException, HttpStatus } from '@nestjs/common';

/** Expected failure with a stable machine-readable code and a message safe to show users. */
export class AppError extends HttpException {
  constructor(
    status: HttpStatus,
    readonly code: string,
    message: string,
    readonly retryAfter?: number,
  ) {
    super(message, status);
  }

  static badRequest = (code: string, message: string) => new AppError(400, code, message);
  static unauthorized = (code: string, message: string) => new AppError(401, code, message);
  static forbidden = (code: string, message: string) => new AppError(403, code, message);
  static notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found.`);
  static conflict = (code: string, message: string) => new AppError(409, code, message);
  static tooManyRequests = (retryAfter: number) =>
    new AppError(429, 'RATE_LIMITED', `Too many attempts. Try again in ${retryAfter} seconds.`, retryAfter);
}
