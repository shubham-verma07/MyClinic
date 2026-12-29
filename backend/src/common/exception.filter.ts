import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Prisma } from '../generated/prisma/client.js';
import { AppError } from './errors.js';

interface ErrorBody {
  code: string;
  message: string;
  details?: unknown;
  requestId?: string;
}

const CODES: Record<number, string> = {
  400: 'BAD_REQUEST', 401: 'UNAUTHENTICATED', 403: 'FORBIDDEN', 404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED', 413: 'PAYLOAD_TOO_LARGE', 503: 'UNAVAILABLE',
};

/** Single exit for every error. Internal details go to the log, never to the client. */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exception');

  catch(exception: unknown, host: ArgumentsHost): void {
    const req = host.switchToHttp().getRequest<Request & { id?: string }>();
    const res = host.switchToHttp().getResponse<Response>();
    const { status, body } = this.translate(exception);

    if (status >= 500) {
      this.logger.error(
        `${req.method} ${req.path} failed`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }
    if (res.headersSent) return;
    if (exception instanceof AppError && exception.retryAfter) {
      res.setHeader('Retry-After', String(exception.retryAfter));
    }
    res.status(status).json({ error: { ...body, requestId: req.id } });
  }

  private translate(e: unknown): { status: number; body: ErrorBody } {
    if (e instanceof AppError) {
      return {
        status: e.getStatus(),
        body: { code: e.code, message: e.message, ...(e.details !== undefined ? { details: e.details } : {}) },
      };
    }
    if (e instanceof HttpException) {
      const status = e.getStatus();
      const payload = e.getResponse();
      const raw = typeof payload === 'object' ? (payload as { message?: unknown }).message : payload;
      if (Array.isArray(raw)) {
        return {
          status,
          body: { code: 'VALIDATION_FAILED', message: 'Some fields are invalid.', details: raw.map(String) },
        };
      }
      return {
        status,
        body: {
          code: CODES[status] ?? 'ERROR',
          message: status >= 500 ? 'Something went wrong on our side.' : e.message,
        },
      };
    }
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (e.code === 'P2002') {
        return { status: 409, body: { code: 'ALREADY_EXISTS', message: 'A record with these details already exists.' } };
      }
      if (e.code === 'P2025') {
        return { status: 404, body: { code: 'NOT_FOUND', message: 'Record not found.' } };
      }
    }
    // body-parser errors carry a 4xx status but are not HttpExceptions
    const status = (e as { status?: unknown })?.status;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return { status, body: { code: CODES[status] ?? 'BAD_REQUEST', message: 'The request could not be read.' } };
    }
    return { status: 500, body: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our side.' } };
  }
}
