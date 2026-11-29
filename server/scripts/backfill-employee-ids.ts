import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { env } from '../src/config/env.js';
import { ensureEmployeeIdentifiers } from '../src/modules/employees/employee-id.js';

async function backfillEmployeeIds() {
  if (!env.MONGODB_URI) throw new Error('Configure MONGODB_URI before running this migration.');
  await connectDatabase({ autoIndex: false });
  const result = await ensureEmployeeIdentifiers();
  console.info(
    `Employee ID migration complete. Assigned ${result.assigned} IDs; ${result.existing} existing IDs were preserved.`,
  );
}

backfillEmployeeIds()
  .catch((error: unknown) => {
    console.error(
      `Employee ID migration failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
    );
    process.exitCode = 1;
  })
  .finally(disconnectDatabase);
