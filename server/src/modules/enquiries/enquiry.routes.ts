import { Router, type RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import { z } from 'zod';
import { authenticateUser, requireCsrf } from '../auth/auth.middleware.js';
import { enquiryInput, EnquiryConflict, saveEnquiry } from './enquiry.service.js';
import {
  eligibleEmployees,
  enquiryAction,
  enquiryDetails,
  enquiryNotices,
  enquiryStats,
  exportEnquiries,
  listQuery,
  listWorkspaceEnquiries,
  markEnquiryRead,
  parseReference,
  updateWorkspaceEnquiry,
} from './enquiry.workspace.js';
import { convertEnquiry, createCustomerSchema } from './enquiry.conversion.js';
import { requireEnquiryPermission } from './enquiry.permissions.js';

export const publicEnquiryRouter = Router();
publicEnquiryRouter.post(
  '/',
  rateLimit({
    windowMs: 10 * 60_000,
    limit: 12,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
  }),
  async (request, response, next) => {
    const parsed = enquiryInput.safeParse(request.body);
    const key = z.uuid().optional().safeParse(request.get('Idempotency-Key'));
    if (!parsed.success || !key.success) {
      response.status(400).json({ success: false });
      return;
    }
    if (mongoose.connection.readyState !== 1) {
      response.status(503).json({ success: false });
      return;
    }
    try {
      const enquiryId = await saveEnquiry(parsed.data, key.data);
      response.status(201).json({ success: true, enquiryId });
    } catch (error) {
      if (error instanceof EnquiryConflict) response.status(409).json({ success: false });
      else next(error);
    }
  },
);

export const adminEnquiryRouter = Router();
adminEnquiryRouter.use(authenticateUser, (request, response, next) => {
  requireEnquiryPermission(request.auth!);
  response.set('Cache-Control', 'no-store');
  next();
});
adminEnquiryRouter.get('/', async (request, response) => {
  response.json(await listWorkspaceEnquiries(request.auth!, listQuery.parse(request.query)));
});
adminEnquiryRouter.get('/stats', async (request, response) => {
  response.json(await enquiryStats(request.auth!));
});
adminEnquiryRouter.get('/employees', async (request, response) => {
  response.json({ items: await eligibleEmployees(request.auth!) });
});
adminEnquiryRouter.get('/notifications', async (request, response) => {
  response.json(await enquiryNotices(request.auth!));
});
const streamEnquiryChanges: RequestHandler = (request, response) => {
  response.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  });
  response.flushHeaders();
  response.write('retry: 2000\n\n');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let previous = '';
  const cleanup = () => {
    clearTimeout(timer);
    clearTimeout(expiry);
  };
  const end = () => {
    cleanup();
    response.end();
  };
  const expiry = setTimeout(end, 55_000);
  response.on('close', cleanup);
  async function tick() {
    if (response.destroyed || response.writableEnded) return;
    try {
      // Re-read the active session and employee grants before every feed check.
      await new Promise<void>((resolve, reject) => {
        void authenticateUser(request, response, (error?: unknown) =>
          error ? reject(error) : resolve(),
        );
      });
      const feed = await enquiryNotices(request.auth!);
      const revision = JSON.stringify([
        request.auth!.permissions.filter((permission) => permission.startsWith('enquiries:')).sort(),
        feed.unread,
        feed.items.map((item: { _id: string; readAt?: Date }) => [item._id, item.readAt]),
      ]);
      if (response.destroyed || response.writableEnded) return;
      if (revision !== previous) {
        previous = revision;
        response.write('event: enquiries-changed\ndata: {}\n\n');
      } else response.write(': heartbeat\n\n');
      timer = setTimeout(() => void tick(), 2500);
    } catch {
      if (!response.destroyed && !response.writableEnded)
        response.write('event: enquiries-disconnected\ndata: {}\n\n');
      end();
    }
  }
  void tick();
};
adminEnquiryRouter.get('/events', streamEnquiryChanges);
adminEnquiryRouter.get('/export', async (request, response) => {
  response
    .attachment('vrk-enquiries.csv')
    .type('text/csv')
    .send(await exportEnquiries(request.auth!, listQuery.parse(request.query)));
});
adminEnquiryRouter.get('/:id', async (request, response) => {
  response.json(await enquiryDetails(request.auth!, parseReference(request.params.id)));
});
adminEnquiryRouter.post('/:id/read', requireCsrf, async (request, response) => {
  await markEnquiryRead(request.auth!, parseReference(request.params.id));
  response.status(204).end();
});
adminEnquiryRouter.patch('/:id', requireCsrf, async (request, response) => {
  response.json(
    await updateWorkspaceEnquiry(
      request.auth!,
      parseReference(request.params.id),
      enquiryAction.parse(request.body),
    ),
  );
});
adminEnquiryRouter.post('/:id/convert', requireCsrf, async (request, response) => {
  response
    .status(201)
    .json(
      await convertEnquiry(
        request.auth!,
        parseReference(request.params.id),
        createCustomerSchema.parse(request.body),
      ),
    );
});
