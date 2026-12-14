import mongoose from 'mongoose';
import { env } from './env.js';
import { logger } from './logger.js';

export async function connectDatabase(options: { autoIndex?: boolean } = {}) {
  if (!env.MONGODB_URI) {
    logger.warn('MONGODB_URI is not configured; database-dependent features are unavailable.');
    return false;
  }

  mongoose.set('strictQuery', true);
  try {
    await mongoose.connect(env.MONGODB_URI, {
      autoIndex: options.autoIndex ?? env.NODE_ENV !== 'production',
      serverSelectionTimeoutMS: 10_000,
    });
  } catch (error) {
    logger.error(
      { errorName: error instanceof Error ? error.name : 'UnknownError' },
      'MongoDB connection failed; database-dependent features are unavailable.',
    );
    if (env.NODE_ENV === 'production') throw error;
    return false;
  }
  logger.info({ database: mongoose.connection.name }, 'MongoDB connection established');
  return true;
}

export async function disconnectDatabase() {
  await mongoose.disconnect();
}
