import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { env } from '../src/config/env.js';
import {
  CustomerCounterModel,
  CustomerModel,
  UserModel,
} from '../src/modules/identity/identity.model.js';
import { InvoiceModel } from '../src/modules/finance/finance.model.js';

const counterId = 'customer-number';
const customerNumberPattern = /^VRK-?(\d{6,})$/;

function isDuplicateKeyError(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

async function nextCustomerNumber() {
  try {
    await CustomerCounterModel.updateOne(
      { _id: counterId },
      { $setOnInsert: { value: 0 } },
      { upsert: true },
    );
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
  }
  const counter = await CustomerCounterModel.findOneAndUpdate(
    { _id: counterId },
    { $inc: { value: 1 } },
    { returnDocument: 'after' },
  );
  if (!counter || !Number.isSafeInteger(counter.value) || counter.value < 1)
    throw new Error('Customer ID sequence is unavailable.');
  return `VRK-${String(counter.value).padStart(6, '0')}`;
}

async function updateUserEmailIndex() {
  await UserModel.collection.updateMany(
    { $or: [{ email: null }, { email: '' }] },
    { $unset: { email: '' } },
  );
  const indexes = await UserModel.collection.indexes();
  for (const index of indexes) {
    if (index.key.email === 1 && index.name !== 'users_email_unique')
      await UserModel.collection.dropIndex(index.name);
    else if (index.name === 'users_email_unique' && index.sparse !== true)
      await UserModel.collection.dropIndex(index.name);
  }
  await UserModel.collection.createIndex(
    { email: 1 },
    { unique: true, sparse: true, name: 'users_email_unique' },
  );
}

async function normalizeCustomerNames() {
  let updated = 0;
  const cursor = CustomerModel.find({ displayName: { $type: 'string' } })
    .select('displayName')
    .cursor();
  for await (const customer of cursor) {
    const displayName = customer.displayName.toUpperCase();
    if (displayName !== customer.displayName) {
      const result = await CustomerModel.collection.updateOne(
        { _id: customer._id },
        { $set: { displayName } },
      );
      updated += result.modifiedCount;
    }
  }
  return updated;
}

async function normalizeInvoiceCustomerSnapshots() {
  let updated = 0;
  const cursor = InvoiceModel.find({ 'customerSnapshot.displayName': { $type: 'string' } })
    .select('customerSnapshot.displayName')
    .cursor();
  for await (const invoice of cursor) {
    const displayName = invoice.customerSnapshot?.displayName.toUpperCase();
    if (displayName && displayName !== invoice.customerSnapshot?.displayName) {
      const result = await InvoiceModel.collection.updateOne(
        { _id: invoice._id },
        { $set: { 'customerSnapshot.displayName': displayName } },
      );
      updated += result.modifiedCount;
    }
  }
  return updated;
}

async function backfillCustomerIdentity() {
  if (!env.MONGODB_URI) throw new Error('Configure MONGODB_URI before running this migration.');
  await connectDatabase({ autoIndex: false });

  await CustomerModel.collection.updateMany(
    { customerNumber: null },
    { $unset: { customerNumber: '' } },
  );
  await updateUserEmailIndex();
  await CustomerModel.collection.updateMany(
    { customerNumber: '' },
    { $unset: { customerNumber: '' } },
  );

  const existing = await CustomerModel.find({ customerNumber: { $exists: true } })
    .select('customerNumber')
    .lean();
  let maxExistingNumber = 0;
  for (const customer of existing) {
    const match = customerNumberPattern.exec(customer.customerNumber ?? '');
    const numericPart = match ? Number(match[1]) : Number.NaN;
    if (!Number.isSafeInteger(numericPart) || numericPart < 1)
      throw new Error('Existing customer IDs are invalid; review the data before migration.');
    maxExistingNumber = Math.max(maxExistingNumber, numericPart);
  }

  await CustomerModel.collection.createIndex(
    { customerNumber: 1 },
    { unique: true, sparse: true, name: 'customers_number_unique' },
  );
  await CustomerCounterModel.updateOne(
    { _id: counterId },
    { $max: { value: maxExistingNumber } },
    { upsert: true },
  );

  let assigned = 0;
  const cursor = CustomerModel.find({ customerNumber: { $exists: false } })
    .select('_id')
    .sort({ _id: 1 })
    .cursor();
  for await (const customer of cursor) {
    const customerNumber = await nextCustomerNumber();
    const result = await CustomerModel.collection.updateOne(
      { _id: customer._id, customerNumber: { $exists: false } },
      { $set: { customerNumber } },
    );
    assigned += result.modifiedCount;
  }

  const missing = await CustomerModel.countDocuments({ customerNumber: { $exists: false } });
  if (missing > 0) throw new Error(`Customer ID migration incomplete: ${missing} records remain.`);
  const normalizedCustomers = await normalizeCustomerNames();
  const normalizedInvoices = await normalizeInvoiceCustomerSnapshots();
  console.info(
    `Customer identity migration complete. Assigned ${assigned} IDs, normalized ${normalizedCustomers} customer names and ${normalizedInvoices} invoice snapshots.`,
  );
}

backfillCustomerIdentity()
  .catch((error: unknown) => {
    console.error(
      `Customer ID migration failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
    );
    process.exitCode = 1;
  })
  .finally(disconnectDatabase);
