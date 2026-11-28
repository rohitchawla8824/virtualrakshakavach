import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { env } from '../src/config/env.js';
import { CustomerCounterModel, CustomerModel } from '../src/modules/identity/identity.model.js';

const counterId = 'customer-number';
const customerNumberPattern = /^VRK(\d{6,})$/;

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
  return `VRK${String(counter.value).padStart(6, '0')}`;
}

async function backfillCustomerNumbers() {
  if (!env.MONGODB_URI) throw new Error('Configure MONGODB_URI before running this migration.');
  await connectDatabase();

  await CustomerModel.collection.updateMany(
    { customerNumber: null },
    { $unset: { customerNumber: '' } },
  );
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
  console.info(`Customer ID backfill complete. Assigned ${assigned} IDs.`);
}

backfillCustomerNumbers()
  .catch((error: unknown) => {
    console.error(
      `Customer ID migration failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
    );
    process.exitCode = 1;
  })
  .finally(disconnectDatabase);
