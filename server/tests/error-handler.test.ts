import { describe, expect, it, vi } from 'vitest';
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
  errorHandler(
    error,
    { id: 'error-handler-test' } as never,
    response as never,
    vi.fn(),
  );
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
      },
    });
  });
});
