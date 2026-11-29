import { EmployeeCounterModel, EmployeeModel } from '../identity/identity.model.js';

const counterId = 'employee-code';
const employeeCodePattern = /^VRK-EMP(\d{2,})$/;

function isDuplicateKeyError(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

export function formatEmployeeCode(sequence: number) {
  if (!Number.isSafeInteger(sequence) || sequence < 1)
    throw new Error('Employee ID sequence is invalid.');
  return `VRK-EMP${String(sequence).padStart(2, '0')}`;
}

export async function nextEmployeeCode() {
  try {
    await EmployeeCounterModel.updateOne(
      { _id: counterId },
      { $setOnInsert: { value: 0 } },
      { upsert: true },
    );
  } catch (error) {
    // Another API worker may have initialized the single counter concurrently.
    if (!isDuplicateKeyError(error)) throw error;
  }
  const counter = await EmployeeCounterModel.findOneAndUpdate(
    { _id: counterId },
    { $inc: { value: 1 } },
    { returnDocument: 'after' },
  );
  if (!counter || !Number.isSafeInteger(counter.value) || counter.value < 1)
    throw new Error('Employee ID sequence is unavailable.');
  return formatEmployeeCode(counter.value);
}

/**
 * Assign stable public IDs to legacy employees, then advance the independent
 * employee counter beyond every ID already present. Only employeeCode is
 * touched, so login, salary, and other employee records remain intact.
 */
export async function ensureEmployeeIdentifiers() {
  await EmployeeModel.collection.updateMany(
    { employeeCode: { $in: [null, ''] } },
    { $unset: { employeeCode: '' } },
  );

  const existing = await EmployeeModel.find({ employeeCode: { $exists: true } })
    .select('employeeCode')
    .lean();
  let maxExisting = 0;
  const seen = new Set<string>();
  for (const employee of existing) {
    const employeeCode = employee.employeeCode ?? '';
    const match = employeeCodePattern.exec(employeeCode);
    const sequence = match ? Number(match[1]) : Number.NaN;
    if (!Number.isSafeInteger(sequence) || sequence < 1 || seen.has(employeeCode))
      throw new Error(
        'Existing employee IDs are invalid or duplicated; review the records before migration.',
      );
    seen.add(employeeCode);
    maxExisting = Math.max(maxExisting, sequence);
  }

  await EmployeeModel.collection.createIndex(
    { employeeCode: 1 },
    { unique: true, sparse: true, name: 'employees_code_unique' },
  );
  await EmployeeCounterModel.updateOne(
    { _id: counterId },
    { $max: { value: maxExisting } },
    { upsert: true },
  );

  let assigned = 0;
  const cursor = EmployeeModel.find({ employeeCode: { $exists: false } })
    .select('_id')
    .sort({ createdAt: 1, _id: 1 })
    .cursor();
  for await (const employee of cursor) {
    const employeeCode = await nextEmployeeCode();
    const result = await EmployeeModel.collection.updateOne(
      { _id: employee._id, employeeCode: { $exists: false } },
      { $set: { employeeCode } },
    );
    assigned += result.modifiedCount;
  }

  const missing = await EmployeeModel.countDocuments({ employeeCode: { $exists: false } });
  if (missing > 0) throw new Error(`Employee ID migration incomplete: ${missing} records remain.`);
  return { assigned, existing: existing.length };
}
