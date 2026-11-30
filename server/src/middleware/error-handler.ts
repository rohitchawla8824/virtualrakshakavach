import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { logger } from '../config/logger.js';

export const notFoundHandler: RequestHandler = (request, _response, next) => {
  const error = Object.assign(new Error(`No route for ${request.method} ${request.path}`), {
    statusCode: 404,
    code: 'NOT_FOUND',
  });
  next(error);
};

export const errorHandler: ErrorRequestHandler = (error: unknown, request, response, _next) => {
  void _next;
  if (error instanceof ZodError) {
    response.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed.',
        details: error.issues.map(({ path, message }) => ({ path: path.join('.'), message })),
      },
    });
    return;
  }

  if (error instanceof SyntaxError && 'body' in error) {
    response
      .status(400)
      .json({ error: { code: 'INVALID_JSON', message: 'Request body must contain valid JSON.' } });
    return;
  }

  const candidate = error as {
    statusCode?: number;
    code?: string | number;
    codeName?: string;
    keyPattern?: Record<string, number>;
    message?: string;
  };
  const transactionUnavailable =
    candidate.code === 20 ||
    (typeof candidate.message === 'string' &&
      /Transaction numbers are only allowed|does not support transactions/i.test(
        candidate.message,
      ));
  const emailUnavailable =
    candidate.statusCode === 503 &&
    ['EMAIL_NOT_CONFIGURED', 'EMAIL_DELIVERY_FAILED', 'SMTP_AUTH_FAILED'].includes(
      String(candidate.code ?? ''),
    );
  const statusCode =
    candidate.statusCode && candidate.statusCode >= 400 && candidate.statusCode < 500
      ? candidate.statusCode
      : transactionUnavailable
        ? 503
        : emailUnavailable
          ? 503
          : 500;
  const code = transactionUnavailable
    ? 'TRANSACTIONS_UNAVAILABLE'
    : statusCode === 404
      ? 'NOT_FOUND'
      : (candidate.code ?? 'INTERNAL_SERVER_ERROR');
  if (statusCode >= 500) {
    const stackFrames =
      error instanceof Error ? error.stack?.split('\n').slice(1, 9).join('\n') : undefined;
    const safeMessage = candidate.message
      ?.replace(/mongodb(?:\+srv)?:\/\/\S+/gi, '[database connection redacted]')
      .replace(/dup key:\s*\{[^}]*\}/gi, 'dup key: [values redacted]')
      .slice(0, 500);
    logger.error(
      {
        errorName: error instanceof Error ? error.name : 'UnknownError',
        errorCode: candidate.code,
        errorCodeName: candidate.codeName,
        errorMessage: safeMessage,
        errorKeyPattern: candidate.keyPattern,
        requestId: request.id,
        stackFrames,
      },
      'Unhandled request error',
    );
  }
  response.status(statusCode).json({
    error: {
      code,
      requestId: request.id,
      message: transactionUnavailable
        ? 'This action needs MongoDB transaction support. Use a replica set or MongoDB Atlas, then retry.'
        : statusCode === 404
          ? 'The requested endpoint was not found.'
          : emailUnavailable
            ? candidate.code === 'EMAIL_NOT_CONFIGURED'
              ? 'Account email delivery is not configured. Configure SMTP on the server.'
              : candidate.code === 'SMTP_AUTH_FAILED'
                ? 'SMTP authentication failed. Check the SMTP username and password configured on the server.'
                : 'Email delivery failed. Verify the server SMTP settings and try again.'
            : statusCode >= 500
              ? 'An unexpected server error occurred.'
              : (candidate.message ?? 'The request could not be processed.'),
    },
  });
};
