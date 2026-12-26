import { ArgumentsHost, BadRequestException, Logger } from '@nestjs/common';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AppError } from './errors.js';
import { GlobalExceptionFilter } from './exception.filter.js';

function run(error: unknown) {
  const res = { headersSent: false, setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
  const host = { switchToHttp: () => ({ getRequest: () => ({ id: 'req-1', method: 'GET', path: '/x' }), getResponse: () => res }) };
  new GlobalExceptionFilter().catch(error, host as unknown as ArgumentsHost);
  return { status: res.status.mock.calls[0][0], error: res.json.mock.calls[0][0].error };
}

describe('GlobalExceptionFilter', () => {
  beforeAll(() => Logger.overrideLogger(false));

  it('hides the details of unexpected errors', () => {
    const { status, error } = run(new Error('password=hunter2 at db.internal'));
    expect(status).toBe(500);
    expect(error).toEqual({ code: 'INTERNAL_ERROR', message: 'Something went wrong on our side.', requestId: 'req-1' });
  });
  it('passes application errors through', () => {
    expect(run(AppError.conflict('TAKEN', 'Already taken.'))).toMatchObject({ status: 409, error: { code: 'TAKEN', message: 'Already taken.' } });
  });
  it('lists validation messages', () => {
    expect(run(new BadRequestException({ message: ['a is bad'] }))).toMatchObject({ status: 400, error: { code: 'VALIDATION_FAILED', details: ['a is bad'] } });
  });
});
