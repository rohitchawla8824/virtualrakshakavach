import { z } from 'zod';

export const passwordSchema = z
  .string()
  .min(12)
  .max(128)
  .refine(
    (password) => Buffer.byteLength(password, 'utf8') <= 72,
    'Password must be no more than 72 UTF-8 bytes.',
  );
