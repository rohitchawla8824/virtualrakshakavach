import { Router } from 'express';
import { z } from 'zod';
import mongoose from 'mongoose';
import { AuthError } from '../auth/auth.errors.js';
import { requireCsrf } from '../auth/auth.middleware.js';
import type { AuthContext } from '../auth/auth.types.js';
import { CustomerModel, EmployeeModel, UserModel } from '../identity/identity.model.js';
import { NotificationModel } from './operations.model.js';

const objectId = z.string().regex(/^[a-f0-9]{24}$/i);
const sendSchema = z
  .object({
    role: z.enum(['EMPLOYEE', 'CUSTOMER']),
    all: z.boolean(),
    ids: z.array(objectId).max(1000),
    title: z.string().trim().min(1).max(120),
    message: z.string().trim().min(1).max(300),
  })
  .strict()
  .refine((x) => (x.all ? !x.ids.length : x.ids.length > 0));

const forbidden = () =>
  new AuthError(403, 'FORBIDDEN', 'You cannot perform this notification action.');
export function authorizeSend(auth: AuthContext, role: string, all = false, count = 1) {
  if (auth.role === 'ADMIN') return;
  if (
    auth.role !== 'EMPLOYEE' ||
    role !== 'CUSTOMER' ||
    !auth.employeeId ||
    all ||
    (count > 1 && !auth.permissions.includes('notifications:bulk'))
  )
    throw forbidden();
}

async function recipients(auth: AuthContext, role: 'EMPLOYEE' | 'CUSTOMER', ids?: string[]) {
  const filter: Record<string, unknown> = {
    status: 'ACTIVE',
    ...(ids ? { _id: { $in: ids } } : {}),
    ...(auth.role === 'EMPLOYEE' ? { assignedEmployeeIds: auth.employeeId } : {}),
  };
  const profiles =
    role === 'CUSTOMER'
      ? await CustomerModel.find(filter).select('userId displayName').lean()
      : await EmployeeModel.find(filter).select('userId displayName').lean();
  const users = await UserModel.find({
    _id: { $in: profiles.flatMap((x) => (x.userId ? [x.userId] : [])) },
    role,
    status: { $in: ['ACTIVE', 'INVITED'] },
  })
    .select('_id')
    .lean();
  const enabled = new Set(users.map((x) => String(x._id)));
  return profiles
    .filter((x) => enabled.has(String(x.userId)))
    .map((x) => ({ id: String(x._id), userId: x.userId, name: x.displayName }));
}

export const managementRoutes = Router();
managementRoutes.get('/recipients', async (req, res) => {
  const role = z.enum(['EMPLOYEE', 'CUSTOMER']).safeParse(req.query.role);
  if (!role.success) throw new AuthError(400, 'INVALID_ROLE', 'Choose a recipient role.');
  authorizeSend(req.auth!, role.data);
  res.json({
    items: (await recipients(req.auth!, role.data)).map(({ id, name }) => ({ id, name })),
  });
});
managementRoutes.post('/send', requireCsrf, async (req, res) => {
  const body = sendSchema.safeParse(req.body);
  if (!body.success)
    throw new AuthError(
      400,
      'INVALID_NOTIFICATION',
      'Enter a title, a message up to 300 characters, and valid recipients.',
    );
  const auth = req.auth!;
  const { role, all, title, message } = body.data;
  const ids = [...new Set(body.data.ids)];
  authorizeSend(auth, role, all, ids.length);
  const targets = await recipients(auth, role, all ? undefined : ids);
  if (!targets.length || (!all && targets.length !== ids.length))
    throw new AuthError(
      422,
      'RECIPIENT_UNAVAILABLE',
      'One or more recipients are unavailable or outside your assigned customers.',
    );
  const sender =
    auth.role === 'EMPLOYEE'
      ? await EmployeeModel.findById(auth.employeeId).select('displayName').lean()
      : null;
  const user = await UserModel.findById(auth.userId).select('email').lean();
  await mongoose.connection.transaction(async (session) => {
    await NotificationModel.insertMany(
      targets.map((x) => ({
        userId: x.userId,
        receiverName: x.name,
        receiverRole: role,
        senderId: auth.userId,
        senderRole: auth.role,
        senderName: sender?.displayName ?? user?.email ?? 'Admin',
        title,
        message,
        channel: 'IN_APP',
        type: 'MANUAL',
        status: 'SENT',
        sentAt: new Date(),
      })),
      { session },
    );
  });
  res.status(201).json({ count: targets.length });
});
export function historyScope(auth: AuthContext, tab: string) {
  if (tab === 'all' && auth.role === 'ADMIN') return {};
  if (tab === 'sent' && auth.role !== 'CUSTOMER') return { senderId: auth.userId };
  if (tab === 'inbox') return { userId: auth.userId, status: { $in: ['SENT', 'READ'] } };
  throw forbidden();
}
managementRoutes.get('/', async (req, res) => {
  const auth = req.auth!;
  const tab = String(req.query.tab ?? 'inbox');
  const filter: Record<string, unknown> = {
    channel: 'IN_APP',
    ...historyScope(auth, tab),
    ...(auth.role === 'ADMIN' && ['EMPLOYEE', 'CUSTOMER'].includes(String(req.query.role))
      ? { receiverRole: req.query.role }
      : {}),
  };
  const receiver = objectId.safeParse(req.query.receiver);
  if (auth.role === 'ADMIN' && receiver.success) Object.assign(filter, { userId: receiver.data });
  const page = Math.max(1, Math.min(100000, Number(req.query.page) || 1));
  const [items, total, unread] = await Promise.all([
    NotificationModel.find(filter)
      .select(
        'title message type senderName senderRole receiverName receiverRole userId status createdAt',
      )
      .sort({ createdAt: -1, _id: -1 })
      .skip((Math.floor(page) - 1) * 30)
      .limit(30)
      .lean(),
    NotificationModel.countDocuments(filter),
    NotificationModel.countDocuments({ channel: 'IN_APP', userId: auth.userId, status: 'SENT' }),
  ]);
  res.json({ items: items.map(({ _id, ...x }) => ({ ...x, id: String(_id) })), total, unread });
});
managementRoutes.patch('/:id', requireCsrf, async (req, res) => {
  const input = z.object({ read: z.boolean() }).strict().safeParse(req.body);
  const id = objectId.safeParse(req.params.id);
  if (!input.success || !id.success)
    throw new AuthError(400, 'INVALID_NOTIFICATION', 'Invalid notification update.');
  const item = await NotificationModel.findOneAndUpdate(
    {
      _id: id.data,
      userId: req.auth!.userId,
      channel: 'IN_APP',
      status: { $in: ['SENT', 'READ'] },
    },
    { $set: { status: input.data.read ? 'READ' : 'SENT' } },
  );
  if (!item) throw new AuthError(404, 'NOTIFICATION_NOT_FOUND', 'Notification not found.');
  res.sendStatus(204);
});
