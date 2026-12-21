import { randomUUID } from 'node:crypto';
import mongoose, { model, Schema } from 'mongoose';
import { z } from 'zod';
import { queueEnquiryCreated } from './enquiry.notifications.js';

export const enquiryStatuses = [
  'New',
  'Contacted',
  'Interested',
  'Follow-up Required',
  'Site Visit Scheduled',
  'Quotation Sent',
  'Converted to Customer',
  'Not Interested',
  'Closed',
] as const;
export const enquiryPriorities = ['Low', 'Normal', 'High', 'Urgent'] as const;

export const enquiryInput = z.strictObject({
  fullName: z.string().trim().min(2).max(100),
  mobileNumber: z
    .string()
    .trim()
    .max(24)
    .transform((value) => value.replace(/[\s()-]/g, '').replace(/^(?:\+91|91|0)(?=\d{10}$)/, ''))
    .pipe(z.string().regex(/^[6-9]\d{9}$/))
    .transform((value) => `+91${value}`),
  email: z.union([z.literal(''), z.email().max(254)]).default(''),
  companyName: z.string().trim().max(120).default(''),
  propertyType: z.string().trim().min(2).max(80),
  location: z.string().trim().min(2).max(250),
  numberOfCameras: z.number().int().min(1).max(10000).nullable().default(null),
  serviceInterest: z.string().trim().min(2).max(100),
  selectedPlan: z.enum(['', 'monthly', 'quarterly', 'half-yearly', 'annual']).default(''),
  message: z.string().trim().max(1500).default(''),
  consent: z.literal(true),
});

const activitySchema = new Schema(
  {
    action: { type: String, required: true },
    previous: Schema.Types.Mixed,
    next: Schema.Types.Mixed,
    performedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    performedAt: { type: Date, required: true },
  },
  { _id: false },
);

const enquirySchema = new Schema(
  {
    _id: { type: String, required: true },
    enquiryId: { type: String, required: true },
    fullName: { type: String, required: true },
    mobileNumber: { type: String, required: true },
    email: String,
    companyName: String,
    propertyType: { type: String, required: true },
    location: { type: String, required: true },
    numberOfCameras: Number,
    serviceInterest: { type: String, required: true },
    selectedPlan: String,
    message: String,
    consent: { type: Boolean, required: true },
    consentTimestamp: Date,
    enquirySource: { type: String, default: 'Public Website' },
    status: { type: String, enum: enquiryStatuses, default: 'New' },
    priority: { type: String, enum: enquiryPriorities, default: 'Normal' },
    assignedEmployee: { type: Schema.Types.ObjectId, ref: 'Employee', default: null },
    assignedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    assignedAt: Date,
    followUpDate: Date,
    followUpNotes: String,
    siteVisitDate: Date,
    internalNotes: {
      type: [
        new Schema({
          text: String,
          author: { type: Schema.Types.ObjectId, ref: 'User' },
          createdAt: Date,
        }),
      ],
      default: [],
    },
    activityHistory: { type: [activitySchema], default: [] },
    convertedCustomerId: String,
    conversionStartedAt: Date,
    archivedAt: Date,
    revision: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false },
);
enquirySchema.index({ createdAt: -1 });
enquirySchema.index({ enquiryId: 1 }, { unique: true });
enquirySchema.index({ assignedEmployee: 1, archivedAt: 1, createdAt: -1 });

export const Enquiry = model('PublicEnquiry', enquirySchema);

export async function backfillEnquiryDefaults() {
  return Enquiry.updateMany(
    { status: { $exists: false } },
    [{
      $set: {
        status: 'New',
        priority: 'Normal',
        enquirySource: 'Public Website',
        consentTimestamp: '$createdAt',
        revision: 0,
        activityHistory: [{ action: 'Received', next: 'New', performedAt: '$createdAt' }],
      },
    }],
    { updatePipeline: true, timestamps: false },
  );
}
const EnquirySequence = model(
  'EnquirySequence',
  new Schema(
    {
      _id: String,
      value: { type: Number, required: true },
    },
    { versionKey: false },
  ),
);

export class EnquiryConflict extends Error {}

export async function saveEnquiry(
  input: z.infer<typeof enquiryInput>,
  idempotencyKey: string = randomUUID(),
) {
  const year = new Intl.DateTimeFormat('en', {
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  }).format();
  const persist = () =>
    mongoose.connection.transaction(async (session) => {
      const existing = await Enquiry.findById(idempotencyKey).session(session).lean();
      if (existing) {
        if (
          Object.entries(input).some(
            ([key, value]) => existing[key as keyof typeof input] !== value,
          )
        ) {
          throw new EnquiryConflict();
        }
        return existing.enquiryId;
      }

      const sequence = await EnquirySequence.findOneAndUpdate(
        { _id: year },
        { $inc: { value: 1 } },
        { upsert: true, returnDocument: 'after', session },
      ).orFail();
      const enquiryId = `VRK-ENQ-${year}-${String(sequence.value).padStart(6, '0')}`;
      const now = new Date();
      await Enquiry.create(
        [
          {
            ...input,
            _id: idempotencyKey,
            enquiryId,
            consentTimestamp: now,
            activityHistory: [{ action: 'Received', next: 'New', performedAt: now }],
          },
        ],
        { session },
      );
      await queueEnquiryCreated(enquiryId, input, now, session);
      return enquiryId;
    });
  try {
    return await persist();
  } catch (error) {
    // Simultaneous requests can race on a first upsert or idempotency key.
    if (error instanceof mongoose.mongo.MongoServerError && error.code === 11000) return persist();
    throw error;
  }
}
