import { describe, expect, it, vi } from 'vitest';
import { logger } from '../src/config/logger.js';
import { errorHandler } from '../src/middleware/error-handler.js';

function runErrorHandler(error: unknown) {
  const response = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  errorHandler(error, { id: 'error-handler-test' } as never, response as never, vi.fn());
  return response;
}

describe('error handler', () => {
  it('explains when a database does not support transactions', () => {
    const response = runErrorHandler(
      Object.assign(new Error('Transaction numbers are only allowed on a replica set member'), {
        code: 20,
      }),
    );

    expect(response.statusCode).toBe(503);
    expect(response.body).toEqual({
      error: {
        code: 'TRANSACTIONS_UNAVAILABLE',
        message:
          'This action needs MongoDB transaction support. Use a replica set or MongoDB Atlas, then retry.',
        requestId: 'error-handler-test',
      },
    });
  });

  it('returns a request reference for unexpected errors and logs stack frames', () => {
    const error = new TypeError('Unexpected model operation');
    const errorLog = vi.spyOn(logger, 'error');
    const response = runErrorHandler(error);

    expect(response.statusCode).toBe(500);
    expect(response.body).toEqual({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected server error occurred.',
        requestId: 'error-handler-test',
      },
    });
    expect(errorLog).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'error-handler-test', stackFrames: expect.any(String) }),
      'Unhandled request error',
    );
    errorLog.mockRestore();
  });

  it('logs useful MongoDB failure details while redacting connection strings and duplicate values', () => {
    const errorLog = vi.spyOn(logger, 'error');
    const error = Object.assign(
      new Error(
        'E11000 duplicate key error collection: app.payments index: payments_reference_unique dup key: { referenceKey: "private-utr" } mongodb://user:secret@db.example/app',
      ),
      { name: 'MongoServerError', code: 11000, codeName: 'DuplicateKey', keyPattern: { referenceKey: 1 } },
    );

    runErrorHandler(error);

    const logged = errorLog.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(logged).toMatchObject({
      errorCode: 11000,
      errorCodeName: 'DuplicateKey',
      errorKeyPattern: { referenceKey: 1 },
      errorMessage: expect.stringContaining('dup key: [values redacted]'),
    });
    expect(logged.errorMessage).not.toContain('private-utr');
    expect(logged.errorMessage).not.toContain('secret@db');
    errorLog.mockRestore();
  });
});
