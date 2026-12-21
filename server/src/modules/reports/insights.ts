import { Router } from 'express';
import { z } from 'zod';
import { type PipelineStage } from 'mongoose';
import { requireRole } from '../auth/auth.middleware.js';
import {
  AuditLogModel,
  CustomerModel,
  InvoiceModel,
  PaymentModel,
  PaymentSubmissionModel,
  RefundModel,
  SubscriptionModel,
  SalaryPaymentModel,
} from '../models.js';
import { dateRange, invoiceOutstandingPipeline } from './report.service.js';
import { SubscriptionStatementModel, PaymentAllocationModel } from '../finance/finance.model.js';
import { AuthError } from '../auth/auth.errors.js';
import { exportRows } from './insights-export.js';

const day = 86400000,
  zone = 'Asia/Kolkata';
const sources = {
  billing: InvoiceModel,
  payments: PaymentModel,
  pending: PaymentSubmissionModel,
  rejected: PaymentSubmissionModel,
  refunds: RefundModel,
  customers: CustomerModel,
  subscriptions: SubscriptionModel,
  outstanding: InvoiceModel,
  activity: AuditLogModel,
  salaries: SalaryPaymentModel,
};
const query = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    group: z.enum(['day', 'week', 'month']).default('day'),
    source: z
      .enum([
        'billing',
        'payments',
        'pending',
        'rejected',
        'refunds',
        'customers',
        'subscriptions',
        'outstanding',
        'activity',
        'salaries',
      ])
      .default('billing'),
    filter: z
      .enum([
        '',
        'active',
        'inactive',
        'new',
        'removed',
        'renewed',
        'expired',
        'today',
        'week',
        'soon',
        'custom',
        'complimentary',
        'waiting',
        'installation',
        'subscription',
        'overdue',
        'void',
        'additions',
        'verification',
        'cameras',
        'method',
        'employee',
        'plan',
        'submitted',
        'partialPayment',
        'net',
        'tax',
      ])
      .default(''),
    search: z.string().trim().max(80).default(''),
    customer: z.string().trim().max(80).default(''),
    employee: z.string().trim().max(80).default(''),
    method: z.string().max(32).default(''),
    status: z.string().max(32).default(''),
    plan: z.string().trim().max(80).default(''),
    page: z.coerce.number().int().min(1).max(100000).default(1),
    sort: z
      .enum([
        'count',
        'date',
        'customer',
        'billedPaise',
        'totalPaise',
        'amountPaise',
        'outstandingPaise',
        'endsAt',
      ])
      .default('date'),
    order: z.enum(['asc', 'desc']).default('desc'),
    format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json'),
  })
  .strict();
type Q = z.infer<typeof query>;
type Doc = Record<string, unknown>;
const run = (source: Q['source'], steps: Doc[]) =>
  sources[source]
    .aggregate(steps as unknown as PipelineStage[])
    .option({ maxTimeMS: 30000, allowDiskUse: true })
    .exec();
export function bounds(q: Pick<Q, 'from' | 'to'>, now = new Date()) {
  const { start, endExclusive: end } = dateRange({ ...q, page: 1, limit: 20, period: 'daily' });
  const today = new Date(
    new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(now) + 'T00:00:00+05:30',
  );
  const shift = (n: number) => new Date(+today + n * day);
  const month = shift(
    1 - Number(new Intl.DateTimeFormat('en-US', { day: 'numeric', timeZone: zone }).format(now)),
  );
  const year = new Date(
    new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: zone }).format(now) +
      '-01-01T00:00:00+05:30',
  );
  return {
    start,
    end,
    previous: new Date(+start - (+end - +start)),
    now,
    today,
    tomorrow: shift(1),
    week: shift(-((today.getUTCDay() + 7) % 7)),
    month,
    year,
    seven: shift(8),
    thirty: shift(31),
  };
}
type B = ReturnType<typeof bounds>;
const range = (b: B) => ({ $gte: b.start, $lt: b.end });
const join = (from: string, localField: string, as: string) => [
  { $lookup: { from, localField, foreignField: '_id', as } },
  { $set: { [as]: { $first: '$' + as } } },
];
const customer = {
  customerId: 1,
  customer: '$c.displayName',
  customerNumber: '$c.customerNumber',
  shop: '$c.shopName',
};
const approved = { status: 'SUCCEEDED' };
const valid = { status: { $nin: ['DRAFT', 'VOID'] } };
const receiptDate = { $ifNull: ['$receivedAt', '$createdAt'] };
const installation = { $eq: ['$$this.chargeType', 'INSTALLATION_CHARGE'] };
const sum = (fields: string[]) => Object.fromEntries(fields.map((k) => [k, { $sum: '$' + k }]));
const billed = [
  'billedPaise',
  'subscriptionPaise',
  'installationPaise',
  'otherPaise',
  'discountPaise',
  'taxablePaise',
  'taxPaise',
];
const splitBilling = {
  $set: {
    billedPaise: '$totalPaise',
    taxablePaise: { $subtract: ['$totalPaise', { $ifNull: ['$taxPaise', 0] }] },
    ...Object.fromEntries(
      ['subscription', 'installation', 'other'].map((name, i) => [
        name + 'Paise',
        {
          $sum: {
            $map: {
              input: '$lines',
              in: {
                $cond: [
                  i === 1
                    ? installation
                    : {
                        $and: [
                          { $not: [installation] },
                          i === 0 ? { $toBool: '$subscriptionId' } : { $not: ['$subscriptionId'] },
                        ],
                      },
                  { $subtract: ['$$this.lineTotalPaise', { $ifNull: ['$$this.taxPaise', 0] }] },
                  0,
                ],
              },
            },
          },
        },
      ]),
    ),
  },
};
const balances = {
  $set: {
    outstandingPaise: { $toLong: '$outstandingPaise' },
    approvedPaise: { $toLong: '$allocatedPaise' },
    refundedPaise: { $toLong: '$refundedPaise' },
  },
};
const subscriptionFields = {
  plan: {
    $ifNull: [
      '$s.planNameSnapshot',
      { $cond: ['$subscriptionId', { $first: '$lines.nameSnapshot' }, null] },
    ],
  },
  cameras: '$s.cameraCount',
  startsAt: { $ifNull: ['$serviceStartsAt', '$s.startsAt'] },
  endsAt: { $ifNull: ['$serviceEndsAt', '$s.endsAt'] },
};
const active = (b: B) => ({
  status: { $in: ['ACTIVE', 'UPCOMING'] },
  referralBillingPending: { $ne: true },
  startsAt: { $lte: b.now },
  endsAt: { $gt: b.now },
});
function subscriptionFilters(b: B): Record<string, Doc> {
  return {
    active: active(b),
    cameras: active(b),
    expired: {
      $or: [{ status: 'EXPIRED' }, { status: { $ne: 'CANCELLED' }, endsAt: { $lte: b.now } }],
    },
    ...Object.fromEntries(
      [
        ['today', b.tomorrow],
        ['week', b.seven],
        ['soon', b.thirty],
      ].map(([key, end]) => [String(key), { ...active(b), endsAt: { $gt: b.now, $lt: end } }]),
    ),
    renewed: { previousSubscriptionId: { $ne: null }, createdAt: range(b) },
    custom: {
      $or: [
        { customPrice: true },
        { customDuration: true },
        { planId: null, complimentary: { $ne: true } },
      ],
    },
    complimentary: { ...active(b), complimentary: true },
    waiting: {
      endsAt: { $lte: b.now },
      status: { $ne: 'CANCELLED' },
      'next.0': { $exists: false },
    },
  };
}
const nextSubscription = {
  $lookup: {
    from: 'subscriptions',
    localField: '_id',
    foreignField: 'previousSubscriptionId',
    pipeline: [
      { $match: { status: { $ne: 'CANCELLED' } } },
      { $limit: 1 },
      { $project: { _id: 1 } },
    ],
    as: 'next',
  },
};
const liveCustomer = { 'c.status': 'ACTIVE', 'c.archivedAt': null };
const customerMatch = (filter: string, b: B) =>
  filter === 'removed'
    ? { archivedAt: { $ne: null } }
    : {
        archivedAt: null,
        ...(filter === 'active' || filter === 'inactive'
          ? { status: filter.toUpperCase() }
          : filter === 'new'
            ? { createdAt: range(b) }
            : {}),
      };
const overdue = (b: B) => ({ dueAt: { $lt: b.today } });
const activityMatch = {
  action:
    /^(CUSTOMER|SUBSCRIPTION|PAYMENT|MANUAL|UPI|INVOICE|REFUND|EMPLOYEE|SALARY|REFERRAL|ACCOUNT_ACTIVATED|ACCOUNT_DEACTIVATED)/,
};
const actor = (field: string, as: string) => [
  { $lookup: { from: 'employees', localField: field, foreignField: 'userId', as } },
  ...join('users', field, as + 'Login'),
  {
    $set: {
      [as]: {
        $ifNull: [
          { $first: '$' + as + '.displayName' },
          '$' + as + 'Login.email',
          { $toString: '$' + field },
        ],
      },
    },
  },
];
function events(b: B): Doc[] {
  return [
    { $match: { ...activityMatch, createdAt: range(b) } },
    {
      $unionWith: {
        coll: 'subscriptionevents',
        pipeline: [
          {
            $match: {
              occurredAt: range(b),
              type: { $in: ['ASSIGNED', 'RENEWED', 'STATUS_CHANGED', 'CANCELLED'] },
            },
          },
          {
            $project: {
              createdAt: '$occurredAt',
              entityType: { $literal: 'Subscription' },
              entityId: '$subscriptionId',
              actorUserId: 1,
              action: {
                $cond: [
                  '$metadata.referralRewardFor',
                  'REFERRAL_REWARD_SCHEDULED',
                  { $concat: ['SUBSCRIPTION_', { $ifNull: ['$metadata.status', '$type'] }] },
                ],
              },
            },
          },
        ],
      },
    },
  ];
}
function activity(filter: string) {
  return [
    {
      $match:
        filter === 'additions'
          ? { action: { $in: ['CUSTOMER_ACCOUNT_CREATED', 'CUSTOMER_PROFILE_CREATED'] } }
          : activityMatch,
    },
    ...actor('actorUserId', 'employee'),
    ...join('payments', 'entityId', 'payment'),
    {
      $lookup: {
        from: 'paymentsubmissions',
        localField: 'entityId',
        foreignField: '_id',
        pipeline: [{ $project: { customerId: 1, amountPaise: 1 } }],
        as: 'submission',
      },
    },
    { $set: { submission: { $first: '$submission' } } },
    ...join('invoices', 'entityId', 'invoice'),
    ...join('subscriptions', 'entityId', 'sub'),
    ...join('salarypayments', 'entityId', 'salary'),
    {
      $set: {
        related: {
          $ifNull: [
            '$payment.customerId',
            '$submission.customerId',
            '$invoice.customerId',
            '$sub.customerId',
            '$metadata.customerId',
          ],
        },
      },
    },
    ...join('customers', 'entityId', 'direct'),
    ...join('customers', 'related', 'linked'),
    {
      $project: {
        date: '$createdAt',
        action: 1,
        entityType: 1,
        entityId: 1,
        employee: 1,
        customer: {
          $ifNull: [
            '$direct.displayName',
            '$linked.displayName',
            '$metadata.customerName',
            '$salary.employeeNameSnapshot',
          ],
        },
        customerId: { $ifNull: ['$direct._id', '$linked._id'] },
        amountPaise: {
          $convert: {
            input: {
              $ifNull: [
                '$metadata.amountPaise',
                '$payment.amountPaise',
                '$submission.amountPaise',
                '$invoice.totalPaise',
                '$sub.amountPaise',
                '$salary.paidAmountPaise',
              ],
            },
            to: 'long',
            onError: null,
            onNull: null,
          },
        },
      },
    },
  ];
}
const monthlyFields = {
  pendingMonths: {
    $cond: [
      { $and: ['$subscriptionId', { $gt: ['$outstandingPaise', 0] }] },
      { $ifNull: ['$s.durationMonths', 0] },
      0,
    ],
  },
  daysOverdue: {
    $max: [
      0,
      { $dateDiff: { startDate: '$dueAt', endDate: '$$NOW', unit: 'day', timezone: zone } },
    ],
  },
};
async function invoices(q: Q, b: B) {
  const open = q.source === 'outstanding';
  return [
    ...(await invoiceOutstandingPipeline(
      open
        ? { ...valid, ...(q.filter === 'overdue' ? overdue(b) : {}) }
        : { ...(q.filter === 'void' ? { status: 'VOID' } : valid), issuedAt: range(b) },
      !open,
    )),
    balances,
    splitBilling,
    ...join('subscriptions', 'subscriptionId', 's'),
    { $set: { c: { $ifNull: ['$customerSnapshot', '$customer'] } } },
    {
      $project: {
        ...customer,
        ...subscriptionFields,
        ...monthlyFields,
        monthlyPaise: {
          $cond: [
            { $gt: ['$s.durationMonths', 0] },
            {
              $toLong: {
                $round: [{ $divide: [{ $toDecimal: '$s.amountPaise' }, '$s.durationMonths'] }, 0],
              },
            },
            null,
          ],
        },
        phone: '$c.phone',
        date: '$issuedAt',
        dueAt: 1,
        invoiceNumber: 1,
        invoiceId: '$_id',
        status: 1,
        ...Object.fromEntries(billed.map((k) => [k, 1])),
        approvedPaise: 1,
        refundedPaise: 1,
        outstandingPaise: { $cond: [{ $eq: ['$status', 'VOID'] }, 0, '$outstandingPaise'] },
        installationDuePaise: {
          $cond: [
            { $eq: ['$status', 'VOID'] },
            0,
            {
              $let: {
                vars: {
                  split: {
                    $reduce: {
                      input: '$lines',
                      initialValue: {
                        covered: { $max: [0, { $subtract: ['$totalPaise', '$outstandingPaise'] }] },
                        due: 0,
                      },
                      in: {
                        covered: {
                          $max: [0, { $subtract: ['$$value.covered', '$$this.lineTotalPaise'] }],
                        },
                        due: {
                          $add: [
                            '$$value.due',
                            {
                              $cond: [
                                installation,
                                {
                                  $max: [
                                    0,
                                    { $subtract: ['$$this.lineTotalPaise', '$$value.covered'] },
                                  ],
                                },
                                0,
                              ],
                            },
                          ],
                        },
                      },
                    },
                  },
                },
                in: '$$split.due',
              },
            },
          ],
        },
      },
    },
    ...(open
      ? [
          { $sort: { dueAt: 1, _id: 1 } },
          {
            $group: {
              _id: '$customerId',
              customerId: { $first: '$customerId' },
              customer: { $first: '$customer' },
              customerNumber: { $first: '$customerNumber' },
              shop: { $first: '$shop' },
              phone: { $first: '$phone' },
              plan: { $first: '$plan' },
              monthlyPaise: { $first: '$monthlyPaise' },
              status: {
                $first: { $cond: [{ $gt: ['$daysOverdue', 0] }, 'OVERDUE', 'OUTSTANDING'] },
              },
              date: { $first: '$dueAt' },
              daysOverdue: { $max: '$daysOverdue' },
              ...sum(['pendingMonths', 'outstandingPaise', 'installationDuePaise']),
              periods: {
                $push: {
                  invoiceId: '$_id',
                  invoiceNumber: '$invoiceNumber',
                  plan: '$plan',
                  startsAt: '$startsAt',
                  endsAt: '$endsAt',
                  dueAt: '$dueAt',
                  outstandingPaise: '$outstandingPaise',
                  status: '$status',
                },
              },
            },
          },
          {
            $lookup: {
              from: 'payments',
              localField: 'customerId',
              foreignField: 'customerId',
              pipeline: [
                { $match: approved },
                { $project: { date: receiptDate } },
                { $sort: { date: -1 } },
                { $limit: 1 },
              ],
              as: 'last',
            },
          },
          {
            $set: {
              lastPayment: { $first: '$last.date' },
              age: {
                $switch: {
                  branches: [0, 7, 15, 30, 60, 90].map((n, i) => ({
                    case: { $lte: ['$daysOverdue', n] },
                    then: ['Not yet due', '1–7', '8–15', '16–30', '31–60', '61–90'][i],
                  })),
                  default: '90+',
                },
              },
            },
          },
          { $unset: 'last' },
        ]
      : []),
  ];
}

// Follow the ledger's line order. Cumulative tax rounding keeps split receipts additive.
const taxAt = (amount: unknown) => ({
  $cond: [
    { $gt: ['$$this.lineTotalPaise', 0] },
    {
      $toLong: {
        $floor: {
          $divide: [
            { $multiply: [{ $toDecimal: amount }, { $ifNull: ['$$this.taxPaise', 0] }] },
            '$$this.lineTotalPaise',
          ],
        },
      },
    },
    0,
  ],
});
const allocationLookup = {
  $lookup: {
    from: 'paymentallocations',
    localField: '_id',
    foreignField: 'paymentId',
    let: { snapshots: '$receiptBalanceSnapshots' },
    pipeline: [
      ...join('invoices', 'invoiceId', 'bill'),
      {
        $set: {
          snap: {
            $first: {
              $filter: { input: '$$snapshots', cond: { $eq: ['$$this.invoiceId', '$invoiceId'] } },
            },
          },
        },
      },
      {
        $lookup: {
          from: 'paymentallocations',
          localField: 'invoiceId',
          foreignField: 'invoiceId',
          let: {
            id: '$_id',
            at: '$createdAt',
            legacy: { $eq: [{ $ifNull: ['$snap', null] }, null] },
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    '$$legacy',
                    {
                      $or: [
                        { $lt: ['$createdAt', '$$at'] },
                        { $and: [{ $eq: ['$createdAt', '$$at'] }, { $lt: ['$_id', '$$id'] }] },
                      ],
                    },
                  ],
                },
              },
            },
            ...join('payments', 'paymentId', 'pay'),
            { $match: { 'pay.status': 'SUCCEEDED' } },
            { $group: { _id: null, value: { $sum: '$amountPaise' } } },
          ],
          as: 'prior',
        },
      },
      {
        $set: {
          offset: {
            $max: [
              0,
              {
                $ifNull: [
                  {
                    $subtract: [
                      { $ifNull: ['$snap.totalPayablePaise', '$bill.totalPaise'] },
                      '$snap.previousOutstandingPaise',
                    ],
                  },
                  { $first: '$prior.value' },
                  0,
                ],
              },
            ],
          },
        },
      },
      {
        $project: {
          invoiceNumber: '$bill.invoiceNumber',
          remaining: '$snap.remainingOutstandingPaise',
          split: {
            $ifNull: [
              '$breakdownPaise',
              {
                $reduce: {
                  input: '$bill.lines',
                  initialValue: {
                    offset: '$offset',
                    left: '$amountPaise',
                    sub: 0,
                    install: 0,
                    tax: 0,
                  },
                  in: {
                    $let: {
                      vars: {
                        used: {
                          $min: [
                            '$$value.left',
                            {
                              $max: [0, { $subtract: ['$$this.lineTotalPaise', '$$value.offset'] }],
                            },
                          ],
                        },
                        start: { $min: ['$$value.offset', '$$this.lineTotalPaise'] },
                      },
                      in: {
                        $let: {
                          vars: {
                            tax: {
                              $subtract: [taxAt({ $add: ['$$start', '$$used'] }), taxAt('$$start')],
                            },
                          },
                          in: {
                            offset: {
                              $max: [0, { $subtract: ['$$value.offset', '$$this.lineTotalPaise'] }],
                            },
                            left: { $subtract: ['$$value.left', '$$used'] },
                            tax: { $add: ['$$value.tax', '$$tax'] },
                            sub: {
                              $add: [
                                '$$value.sub',
                                {
                                  $cond: [
                                    { $and: ['$bill.subscriptionId', { $not: [installation] }] },
                                    { $subtract: ['$$used', '$$tax'] },
                                    0,
                                  ],
                                },
                              ],
                            },
                            install: {
                              $add: [
                                '$$value.install',
                                { $cond: [installation, { $subtract: ['$$used', '$$tax'] }, 0] },
                              ],
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            ],
          },
        },
      },
    ],
    as: 'alloc',
  },
};
const paymentComponents = [
  allocationLookup,
  {
    $set: {
      installationPaise: { $sum: '$alloc.split.install' },
      subscriptionPaise: { $sum: '$alloc.split.sub' },
      taxPaise: { $sum: '$alloc.split.tax' },
    },
  },
  {
    $set: {
      otherAndAdvancePaise: {
        $subtract: [
          '$amountPaise',
          { $add: ['$installationPaise', '$subscriptionPaise', '$taxPaise'] },
        ],
      },
    },
  },
];
async function pipeline(q: Q, b: B): Promise<Doc[]> {
  const { source, filter } = q;
  if (source === 'billing' || source === 'outstanding') return invoices(q, b);
  if (source === 'activity') return [...events(b), ...activity(filter)];
  if (source === 'salaries')
    return [
      { $match: { month: { $gte: q.from.slice(0, 7), $lte: q.to.slice(0, 7) } } },
      {
        $project: {
          date: '$month',
          employee: '$employeeNameSnapshot',
          amountPaise: 1,
          paidAmountPaise: 1,
          status: 1,
          paymentDate: 1,
          receiptNumber: 1,
        },
      },
    ];
  if (source === 'customers')
    return [
      { $match: customerMatch(filter, b) },
      {
        $lookup: {
          from: 'auditlogs',
          localField: '_id',
          foreignField: 'entityId',
          pipeline: [
            { $match: { action: 'CUSTOMER_DEACTIVATED' } },
            { $sort: { createdAt: -1 } },
            { $limit: 1 },
          ],
          as: 'inactive',
        },
      },
      {
        $lookup: {
          from: 'subscriptions',
          localField: '_id',
          foreignField: 'customerId',
          pipeline: [{ $sort: { startsAt: -1 } }, { $limit: 1 }],
          as: 'last',
        },
      },
      {
        $project: {
          customerId: '$_id',
          customer: '$displayName',
          customerNumber: 1,
          shop: '$shopName',
          phone: 1,
          status: 1,
          date: '$createdAt',
          archivedAt: 1,
          inactiveSince: {
            $cond: [{ $eq: ['$status', 'INACTIVE'] }, { $first: '$inactive.createdAt' }, '$REMOVE'],
          },
          plan: { $first: '$last.planNameSnapshot' },
          endsAt: { $first: '$last.endsAt' },
        },
      },
    ];
  if (source === 'subscriptions')
    return [
      ...(filter === 'waiting' ? [nextSubscription] : []),
      { $match: subscriptionFilters(b)[filter] ?? {} },
      ...join('customers', 'customerId', 'c'),
      { $match: liveCustomer },
      {
        $project: {
          ...customer,
          date: '$createdAt',
          plan: '$planNameSnapshot',
          cameras: '$cameraCount',
          startsAt: 1,
          endsAt: 1,
          referralBillingPending: 1,
          status: {
            $switch: {
              branches: [
                { case: { $eq: ['$status', 'CANCELLED'] }, then: 'CANCELLED' },
                {
                  case: { $lte: ['$endsAt', b.now] },
                  then: filter === 'waiting' ? 'RENEWAL PENDING' : 'EXPIRED',
                },
                { case: '$complimentary', then: 'COMPLIMENTARY' },
                {
                  case: { $and: [{ $lte: ['$startsAt', b.now] }, { $lt: ['$endsAt', b.thirty] }] },
                  then: 'EXPIRING SOON',
                },
              ],
              default: '$status',
            },
          },
          amountPaise: 1,
          complimentary: 1,
          daysLeft: {
            $dateDiff: { startDate: b.now, endDate: '$endsAt', unit: 'day', timezone: zone },
          },
        },
      },
    ];
  if (source === 'payments')
    return [
      {
        $match: {
          ...approved,
          $expr: { $and: [{ $gte: [receiptDate, b.start] }, { $lt: [receiptDate, b.end] }] },
        },
      },
      ...paymentComponents,
      ...join('customers', 'customerId', 'c'),
      {
        $lookup: {
          from: 'paymentsubmissions',
          localField: 'submissionId',
          foreignField: '_id',
          pipeline: [{ $project: { verifiedByUserId: 1, amountPaise: 1 } }],
          as: 'submission',
        },
      },
      { $set: { submission: { $first: '$submission' } } },
      ...actor('createdByUserId', 'employee'),
      ...actor('submission.verifiedByUserId', 'verifiedBy'),
      {
        $project: {
          ...customer,
          date: receiptDate,
          paymentId: '$_id',
          receipt: { $concat: ['VRK-RCP-', { $toUpper: { $toString: '$_id' } }] },
          invoiceNumber: '$alloc.invoiceNumber',
          amountPaise: 1,
          method: 1,
          status: 1,
          reference: 1,
          employee: 1,
          verifiedBy: 1,
          submittedPaise: '$submission.amountPaise',
          subscriptionPaise: 1,
          installationPaise: 1,
          taxPaise: 1,
          otherAndAdvancePaise: 1,
          remainingPaise: {
            $cond: [
              { $gt: [{ $size: { $ifNull: ['$receiptBalanceSnapshots', []] } }, 0] },
              { $sum: '$alloc.remaining' },
              null,
            ],
          },
        },
      },
      ...(filter === 'partialPayment' ? [{ $match: { remainingPaise: { $gt: 0 } } }] : []),
      ...(['installation', 'subscription'].includes(filter)
        ? [{ $match: { [filter + 'Paise']: { $gt: 0 } } }]
        : []),
    ];
  if (source === 'refunds')
    return [
      { $match: { status: 'PROCESSED', updatedAt: range(b) } },
      ...join('payments', 'paymentId', 'p'),
      { $set: { customerId: '$p.customerId' } },
      ...join('customers', 'customerId', 'c'),
      ...actor('approvedByUserId', 'employee'),
      {
        $project: {
          ...customer,
          date: '$updatedAt',
          paymentId: 1,
          invoiceId: 1,
          status: 1,
          employee: 1,
          amountPaise: 1,
          method: '$p.method',
        },
      },
    ];
  return [
    {
      $match:
        source === 'pending'
          ? {
              status: 'PENDING_VERIFICATION',
              ...(filter === 'submitted' ? { createdAt: range(b) } : {}),
            }
          : { status: 'REJECTED', verifiedAt: range(b) },
    },
    ...join('customers', 'customerId', 'c'),
    ...join('invoices', 'invoiceId', 'i'),
    ...actor('verifiedByUserId', 'employee'),
    {
      $project: {
        ...customer,
        date: source === 'pending' ? '$createdAt' : '$verifiedAt',
        invoiceId: 1,
        invoiceNumber: '$i.invoiceNumber',
        status: 1,
        amountPaise: 1,
        method: { $literal: 'UPI' },
        reference: '$transactionReference',
        employee: 1,
      },
    },
  ];
}
function regex(value: string) {
  return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}
const totals = [
  'paidAmountPaise',
  'amountPaise',
  ...billed,
  'approvedPaise',
  'outstandingPaise',
  'installationDuePaise',
  'otherAndAdvancePaise',
  'refundedPaise',
  'pendingMonths',
  'cameras',
];
export async function records(q: Q, b: B) {
  const steps = await pipeline(q, b);
  if (q.filter === 'net' && q.source === 'payments')
    steps.push({
      $unionWith: {
        coll: 'refunds',
        pipeline: [
          ...(await pipeline({ ...q, source: 'refunds', filter: '' }, b)),
          { $set: { amountPaise: { $multiply: [-1, '$amountPaise'] } } },
        ],
      },
    });
  for (const [key, fields] of [
    [
      'search',
      [
        'customer',
        'customerNumber',
        'shop',
        'phone',
        'invoiceNumber',
        'action',
        'employee',
        'reference',
        'plan',
        'receipt',
      ],
    ],
    ['customer', ['customer', 'customerNumber']],
    ['employee', ['employee', 'verifiedBy']],
    ['plan', ['plan']],
  ] as const) {
    if (q[key]) steps.push({ $match: { $or: fields.map((f) => ({ [f]: regex(q[key]) })) } });
  }
  if (q.filter === 'tax' && q.source === 'billing')
    steps.push({ $match: { taxPaise: { $gt: 0 } } });
  if (q.status) steps.push({ $match: { status: q.status } });
  if (q.method) steps.push({ $match: { method: q.method } });
  if (['employee', 'method', 'plan', 'verification', 'additions'].includes(q.filter)) {
    const field =
      q.filter === 'verification' ? 'verifiedBy' : q.filter === 'additions' ? 'employee' : q.filter;
    if (q.filter === 'verification') steps.push({ $match: { verifiedBy: { $ne: null } } });
    steps.push({
      $group: {
        _id: '$' + field,
        [field]: { $first: '$' + field },
        count: { $sum: 1 },
        ...sum(q.source === 'subscriptions' ? ['amountPaise', 'cameras'] : ['amountPaise']),
      },
    });
  }
  const limit = q.format === 'json' ? 20 : 5000;
  const [result] = await run(q.source, [
    ...steps,
    { $sort: { [q.sort]: q.order === 'asc' ? 1 : -1, _id: 1 } },
    {
      $facet: {
        summary: [{ $group: { _id: null, count: { $sum: 1 }, ...sum(totals) } }],
        rows: [{ $skip: limit === 20 ? (q.page - 1) * limit : 0 }, { $limit: limit }],
      },
    },
  ]);
  const summary = result.summary[0] ?? { count: 0 };
  delete summary._id;
  if (limit > 20 && summary.count > limit)
    throw new AuthError(400, 'EXPORT_LIMIT', 'Narrow the filter to 5,000 records or fewer.');
  for (const k of totals)
    if (!summary[k] && !result.rows.some((r: Doc) => k in r)) delete summary[k];
  if (
    ['customers', 'subscriptions'].includes(q.source) &&
    result.rows.length &&
    q.filter !== 'plan'
  ) {
    const balances = await run('billing', [
      ...(await invoiceOutstandingPipeline({
        ...valid,
        customerId: { $in: result.rows.map((r: Doc) => r.customerId) },
      })),
      { $group: { _id: '$customerId', value: { $sum: { $toLong: '$outstandingPaise' } } } },
    ]);
    const lookup = new Map(balances.map((r) => [String(r._id), r.value]));
    for (const row of result.rows) row.outstandingPaise = lookup.get(String(row.customerId)) ?? 0;
  }
  return { summary, rows: result.rows as Doc[] };
}

const countIf = (condition: unknown) => ({ $sum: { $cond: [condition, 1, 0] } });
export async function overview(q: Q, b: B) {
  const bucket = {
    $dateTrunc: {
      date: '$date',
      unit: q.group,
      timezone: zone,
      ...(q.group === 'week' ? { startOfWeek: 'Monday' } : {}),
    },
  };
  const period = { $gte: b.previous, $lt: b.end };
  const chart = (source: Q['source'], steps: Doc[], fields: string[]) =>
    run(source, [
      ...steps,
      {
        $group: {
          _id: { previous: { $lt: ['$date', b.start] }, bucket },
          ...sum(fields),
          count: { $sum: 1 },
        },
      },
    ]);
  const since = (start: Date) => ({
    $and: [{ $gte: ['$createdAt', start] }, { $lt: ['$createdAt', b.tomorrow] }],
  });
  const [
    customers,
    subs,
    bills,
    paid,
    pending,
    rejected,
    refunds,
    open,
    recent,
    expiring,
    activations,
  ] = await Promise.all([
    run('customers', [
      { $match: { archivedAt: null } },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          active: countIf({ $eq: ['$status', 'ACTIVE'] }),
          inactive: countIf({ $eq: ['$status', 'INACTIVE'] }),
          today: countIf(since(b.today)),
          week: countIf(since(b.week)),
          month: countIf(since(b.month)),
          added: countIf({
            $and: [{ $gte: ['$createdAt', b.start] }, { $lt: ['$createdAt', b.end] }],
          }),
          previous: countIf({
            $and: [{ $gte: ['$createdAt', b.previous] }, { $lt: ['$createdAt', b.start] }],
          }),
        },
      },
    ]),
    run('subscriptions', [
      ...join('customers', 'customerId', 'c'),
      { $match: liveCustomer },
      {
        $facet: Object.fromEntries(
          Object.entries(subscriptionFilters(b)).map(([key, match]) => [
            key,
            [
              ...(key === 'waiting' ? [nextSubscription] : []),
              { $match: match },
              { $group: { _id: null, value: { $sum: key === 'cameras' ? '$cameraCount' : 1 } } },
            ],
          ]),
        ),
      },
    ]),
    chart(
      'billing',
      [{ $match: { ...valid, issuedAt: period } }, splitBilling, { $set: { date: '$issuedAt' } }],
      billed,
    ),
    run('payments', [
      { $match: approved },
      { $set: { date: receiptDate } },
      {
        $match: {
          date: {
            $gte: new Date(Math.min(+b.year, +b.previous)),
            $lt: new Date(Math.max(+b.tomorrow, +b.end)),
          },
        },
      },
      {
        $facet: {
          chart: [
            { $match: { date: period } },
            {
              $group: {
                _id: { previous: { $lt: ['$date', b.start] }, bucket },
                collectedPaise: { $sum: '$amountPaise' },
                count: { $sum: 1 },
              },
            },
          ],
          breakdown: [
            { $match: { date: range(b) } },
            ...paymentComponents,
            {
              $group: {
                _id: null,
                ...sum([
                  'subscriptionPaise',
                  'installationPaise',
                  'otherAndAdvancePaise',
                  'taxPaise',
                ]),
              },
            },
          ],
          calendar: [
            {
              $group: {
                _id: null,
                ...Object.fromEntries(
                  ['today', 'month', 'year'].map((k) => [
                    k,
                    {
                      $sum: {
                        $cond: [
                          {
                            $and: [
                              { $gte: ['$date', b[k as 'today']] },
                              { $lt: ['$date', b.tomorrow] },
                            ],
                          },
                          '$amountPaise',
                          0,
                        ],
                      },
                    },
                  ]),
                ),
              },
            },
          ],
        },
      },
    ]),
    run('pending', [
      { $match: { status: 'PENDING_VERIFICATION' } },
      {
        $facet: {
          summary: [
            {
              $group: {
                _id: null,
                count: { $sum: 1 },
                amountPaise: { $sum: '$amountPaise' },
                oldest: { $min: '$createdAt' },
                late: countIf({ $lt: ['$createdAt', new Date(+b.now - 1800000)] }),
              },
            },
          ],
          chart: [
            { $match: { createdAt: period } },
            { $set: { date: '$createdAt' } },
            {
              $group: {
                _id: { previous: { $lt: ['$date', b.start] }, bucket },
                pendingPaise: { $sum: '$amountPaise' },
                count: { $sum: 1 },
              },
            },
          ],
        },
      },
    ]),
    chart(
      'rejected',
      [
        { $match: { status: 'REJECTED', verifiedAt: period } },
        { $set: { date: '$verifiedAt', rejectedPaise: '$amountPaise' } },
      ],
      ['rejectedPaise'],
    ),
    chart(
      'refunds',
      [
        { $match: { status: 'PROCESSED', updatedAt: period } },
        { $set: { date: '$updatedAt', refundPaise: '$amountPaise' } },
      ],
      ['refundPaise'],
    ),
    run('outstanding', [
      ...(await invoices({ ...q, source: 'outstanding', filter: '' }, b)),
      {
        $group: {
          _id: null,
          customers: { $sum: 1 },
          invoices: { $sum: { $size: '$periods' } },
          ...sum(['outstandingPaise', 'pendingMonths']),
          overduePaise: {
            $sum: {
              $sum: {
                $map: {
                  input: '$periods',
                  in: { $cond: [{ $lt: ['$$this.dueAt', b.today] }, '$$this.outstandingPaise', 0] },
                },
              },
            },
          },
        },
      },
    ]),
    run('activity', [...events(b), { $sort: { createdAt: -1 } }, { $limit: 10 }, ...activity('')]),
    records(
      {
        ...q,
        source: 'subscriptions',
        filter: 'soon',
        sort: 'endsAt',
        order: 'asc',
        format: 'json',
        page: 1,
        customer: '',
        employee: '',
        method: '',
        status: '',
        plan: '',
        search: '',
      },
      b,
    ),
    run('activity', [
      { $match: { action: 'CUSTOMER_ACTIVATED', createdAt: range(b) } },
      { $group: { _id: '$entityId' } },
      { $count: 'count' },
    ]),
  ]);
  const points = new Map<string, Record<string, number>>(),
    previous: Record<string, number> = {},
    current: Record<string, number> = {};
  for (const rows of [bills, paid[0].chart, pending[0].chart, rejected, refunds])
    for (const { _id, count, ...values } of rows) {
      const key = _id.bucket.toISOString(),
        target = _id.previous ? previous : current,
        point = points.get(key) ?? {};
      for (const [k, v] of Object.entries(values)) {
        target[k] = (target[k] ?? 0) + Number(v);
        if (!_id.previous) point[k] = Number(v);
      }
      if (!_id.previous && count) points.set(key, point);
    }
  for (const { _id, count } of bills) {
    const periodTotals = _id.previous ? previous : current;
    periodTotals.invoiceCount = (periodTotals.invoiceCount ?? 0) + Number(count);
  }
  const net = (r: Record<string, number>) => (r.collectedPaise ?? 0) - (r.refundPaise ?? 0);
  return {
    asOf: b.now,
    customers: { ...customers[0], activations: activations[0]?.count ?? 0 },
    subscriptions: Object.fromEntries(
      Object.keys(subscriptionFilters(b)).map((k) => [k, subs[0][k][0]?.value ?? 0]),
    ),
    recent,
    expiring: expiring.rows,
    open: open[0] ?? {},
    pending: pending[0].summary[0] ?? {},
    calendar: paid[0].calendar[0] ?? {},
    breakdown: paid[0].breakdown[0] ?? {},
    current: { ...current, netPaise: net(current) },
    previous: { ...previous, netPaise: net(previous) },
    points: [...points]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, r]) => ({ date, ...r, netPaise: net(r) })),
  };
}
export const insights = Router();
insights.use(requireRole('ADMIN'), (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
insights.get('/search', async (req, res) => {
  const term = z.string().trim().min(2).max(80).parse(req.query.q),
    pattern = regex(term);
  const [customers, invoices, statements, receipts] = await Promise.all([
    CustomerModel.find({
      archivedAt: null,
      $or: ['displayName', 'customerNumber', 'phone', 'shopName'].map((k) => ({ [k]: pattern })),
    })
      .select('displayName customerNumber shopName')
      .limit(6)
      .lean(),
    InvoiceModel.find({ invoiceNumber: pattern })
      .select('invoiceNumber customerSnapshot.displayName')
      .limit(6)
      .lean(),
    /^SUB-[a-f0-9]{24}$/i.test(term)
      ? SubscriptionStatementModel.findById(term.slice(4)).select('_id').lean()
      : null,
    /^VRK-[a-f0-9]{24}$/i.test(term)
      ? PaymentAllocationModel.findById(term.slice(4)).select('paymentId invoiceId').lean()
      : null,
  ]);
  res.json({
    customers,
    invoices,
    statement: statements ? term.slice(4) : undefined,
    receipt: receipts,
  });
});
insights.get('/summary', async (req, res) => {
  const q = query.parse(req.query);
  res.json(await overview(q, bounds(q)));
});
insights.get('/records', async (req, res) => {
  const q = query.parse(req.query),
    data = await records(q, bounds(q));
  if (q.format === 'json') res.json(data);
  else await exportRows(res, q.format, q.source, q.from, q.to, data.rows);
});
