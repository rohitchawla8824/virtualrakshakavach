import { z } from 'zod';

export const passwordSchema = z
  .string()
  .min(6, 'Password must be between 6 and 12 characters.')
  .max(12, 'Password must be between 6 and 12 characters.');
