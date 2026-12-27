import compression from 'compression';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import express from 'express';
import { cameraRouter } from './modules/cameras/camera.routes.js';
import { existsSync } from 'node:fs';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { env } from './config/env.js';
import { requestLogger } from './config/request-logger.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { healthRouter } from './modules/health/health.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { customerRouter } from './modules/customers/customer.routes.js';
import { employeeRouter } from './modules/employees/employee.routes.js';
import { categoryRouter, productRouter } from './modules/catalogue/catalogue.routes.js';
import { subscriptionRouter } from './modules/subscriptions/subscription.routes.js';
import {
  invoiceRouter,
  ledgerRouter,
  paymentRouter,
  refundRouter,
  taxRouter,
} from './modules/finance/finance.routes.js';
import { notificationRouter } from './modules/operations/notification.routes.js';
import { reportRouter } from './modules/reports/report.routes.js';
import { salaryRouter } from './modules/salaries/salary.routes.js';
import { adminEnquiryRouter, publicEnquiryRouter } from './modules/enquiries/enquiry.routes.js';

export const app = express();
const allowedOrigins = new Set(
  env.CORS_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
);

if (env.SERVE_CLIENT === 'true' && process.env.RENDER_EXTERNAL_URL) {
  allowedOrigins.add(new URL(process.env.RENDER_EXTERNAL_URL).origin);
}

app.disable('x-powered-by');
app.set('trust proxy', env.NODE_ENV === 'production' ? 1 : false);
app.use(requestLogger);
app.use((request, response, next) => {
  response.setHeader('x-request-id', String(request.id));
  next();
});
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        mediaSrc: ["'self'", "blob:"],
        imgSrc: ["'self'", 'data:', 'https:'],
      },
    },
  }),
);
app.use(
  cors({
    credentials: true,
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) callback(null, true);
      else
        callback(
          Object.assign(new Error('Origin is not allowed by CORS.'), {
            statusCode: 403,
            code: 'CORS_ORIGIN_DENIED',
          }),
        );
    },
  }),
);
app.use(
  express.json({
    limit: '100kb',
    strict: true,
  }),
);
app.use(express.urlencoded({ extended: false, limit: '20kb' }));
app.use(cookieParser());
app.use(
  '/api',
  rateLimit({
    skip: (req) => req.method === 'GET' && /^\/v1\/cameras\/trial\/media\//.test(req.path),
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    limit: env.RATE_LIMIT_MAX,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      error: { code: 'RATE_LIMITED', message: 'Too many requests. Please try again later.' },
    },
  }),
);

const apiRouter = express.Router();
app.use('/api/enquiries', publicEnquiryRouter);
apiRouter.use('/enquiries', adminEnquiryRouter);
apiRouter.use('/cameras', cameraRouter);
apiRouter.use('/health', healthRouter);
apiRouter.use('/auth', authRouter);
apiRouter.use('/customers', customerRouter);
apiRouter.use('/employees', employeeRouter);
apiRouter.use('/products', productRouter);
apiRouter.use('/categories', categoryRouter);
apiRouter.use('/subscriptions', subscriptionRouter);
apiRouter.use('/invoices', invoiceRouter);
apiRouter.use('/payments', paymentRouter);
apiRouter.use('/ledger', ledgerRouter);
apiRouter.use('/refunds', refundRouter);
apiRouter.use('/tax-configurations', taxRouter);
apiRouter.use('/notifications', notificationRouter);
apiRouter.use('/reports', reportRouter);
apiRouter.use('/salary', salaryRouter);
app.use('/api/v1', apiRouter);

if (env.SERVE_CLIENT === 'true') {
  const clientDir = fileURLToPath(new URL('../../client/dist/', import.meta.url));
  const index = fileURLToPath(new URL('../../client/dist/index.html', import.meta.url));
  if (!existsSync(index)) throw new Error('Client build is missing. Run npm run build.');

  app.use('/api', notFoundHandler);
  app.use(
    compression({
      filter: (request, response) =>
        !response.getHeader('Content-Range') && compression.filter(request, response),
    }),
  );
  app.use(
    express.static(clientDir, {
      index: false,
      redirect: false,
      setHeaders(response, path) {
        if (path.replaceAll('\\', '/').startsWith(clientDir.replaceAll('\\', '/') + 'assets/')) {
          response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );
  app.get('/{*path}', (request, response, next) => {
    if (extname(request.path) || !request.accepts('html')) return next();
    response.setHeader('Cache-Control', 'no-cache');
    response.sendFile(index);
  });
}

app.use(notFoundHandler);
app.use(errorHandler);
