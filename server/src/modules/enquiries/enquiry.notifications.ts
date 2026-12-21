import { model, Schema, type ClientSession } from 'mongoose';
import { env } from '../../config/env.js';
import { UserModel } from '../identity/identity.model.js';
import { NotificationModel } from '../operations/operations.model.js';

const noticeSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    enquiryId: { type: String, required: true },
    kind: {
      type: String,
      required: true,
      enum: ['New enquiry', 'Enquiry assigned', 'Follow-up due', 'Site visit due'],
    },
    dueAt: { type: Date, required: true },
    readAt: Date,
    deduplicationKey: { type: String, required: true, unique: true },
  },
  { timestamps: true, versionKey: false },
);
noticeSchema.index({ userId: 1, dueAt: -1 });
export const EnquiryNotice = model('EnquiryNotice', noticeSchema);

export async function queueEnquiryCreated(
  enquiryId: string,
  details: { propertyType: string; serviceInterest: string },
  now: Date,
  session: ClientSession,
) {
  const admins = await UserModel.find({ role: 'ADMIN', status: 'ACTIVE' })
    .select('_id')
    .session(session)
    .lean();
  if (!admins.length) return;
  await EnquiryNotice.insertMany(
    admins.map(({ _id }) => ({
      userId: _id,
      enquiryId,
      kind: 'New enquiry',
      dueAt: now,
      deduplicationKey: `received:${enquiryId}:${_id}`,
    })),
    { session },
  );
  if (!env.ADMIN_NOTIFICATION_EMAIL) return;
  const portal = new URL(`/admin/enquiries/${enquiryId}`, env.PORTAL_URL || env.FRONTEND_URL);
  const date = new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
  }).format(now);
  await NotificationModel.create(
    [
      {
        userId: admins[0]._id,
        channel: 'EMAIL',
        type: 'PUBLIC_ENQUIRY_RECEIVED',
        message: 'New website enquiry received.',
        emailRecipient: env.ADMIN_NOTIFICATION_EMAIL,
        emailSubject: `Virtual Raksha Kavach | New enquiry ${enquiryId}`,
        emailBody: `Virtual Raksha Kavach\n\nNew Website Enquiry Received\n\nReference: ${enquiryId}\nProperty: ${details.propertyType}\nService: ${details.serviceInterest}\nSubmitted: ${date} IST\n\nOpen in the secure Admin Portal:\n${portal.href}`,
        scheduledAt: now,
        deduplicationKey: `enquiry-email:${enquiryId}`,
      },
    ],
    { session },
  );
}
