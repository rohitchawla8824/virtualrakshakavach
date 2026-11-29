import { Router } from 'express';
import { z } from 'zod';
import { validateRequest } from '../../middleware/validate-request.js';
import {
  authenticateUser,
  requireCsrf,
  requirePermission,
  requireRole,
} from '../auth/auth.middleware.js';
import { passwordSchema } from '../auth/auth.schemas.js';
import {
  createEmployeeAccountController,
  listEmployeesController,
  listAssignableEmployeesController,
  ownEmployeeProfileController,
  updateEmployeeController,
  setEmployeeStatusController,
  resetEmployeePasswordController,
} from './employee.controller.js';
import { employeePermissionCatalog } from './employee.service.js';

const querySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(100),
  })
  .strict();

export const employeeRouter = Router();
const employeeIdSchema = z.object({ employeeId: z.string().regex(/^[a-f\d]{24}$/i) }).strict();
const permissionSchema = z.enum(employeePermissionCatalog);
const updateEmployeeSchema = z
  .object({
    displayName: z.string().trim().min(1).max(160).optional(),
    phone: z.union([z.string().trim().max(32), z.null()]).optional(),
    permissions: z.array(permissionSchema).max(employeePermissionCatalog.length).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0);
const employeeStatusSchema = z.object({ status: z.enum(['ACTIVE', 'INACTIVE']) }).strict();
const createEmployeeSchema = z
  .object({
    email: z.string().trim().email().max(254),
    displayName: z.string().trim().min(1).max(160),
    phone: z.string().trim().max(32).optional(),
    permissions: z.array(permissionSchema).max(employeePermissionCatalog.length),
    temporaryPassword: passwordSchema,
  })
  .strict();
employeeRouter.post(
  '/',
  authenticateUser,
  requireCsrf,
  requireRole('ADMIN'),
  requirePermission('users:invite'),
  validateRequest({ body: createEmployeeSchema }),
  createEmployeeAccountController,
);
employeeRouter.get('/me', authenticateUser, ownEmployeeProfileController);
employeeRouter.get(
  '/',
  authenticateUser,
  requireRole('ADMIN'),
  validateRequest({ query: querySchema }),
  listEmployeesController,
);
employeeRouter.patch(
  '/:employeeId',
  authenticateUser,
  requireCsrf,
  requireRole('ADMIN'),
  validateRequest({ params: employeeIdSchema, body: updateEmployeeSchema }),
  updateEmployeeController,
);
employeeRouter.patch(
  '/:employeeId/status',
  authenticateUser,
  requireCsrf,
  requireRole('ADMIN'),
  validateRequest({ params: employeeIdSchema, body: employeeStatusSchema }),
  setEmployeeStatusController,
);
employeeRouter.post(
  '/:employeeId/password-reset',
  authenticateUser,
  requireCsrf,
  requireRole('ADMIN'),
  validateRequest({
    params: employeeIdSchema,
    body: z.object({ password: passwordSchema }).strict(),
  }),
  resetEmployeePasswordController,
);
employeeRouter.get(
  '/assignable',
  authenticateUser,
  requireRole('ADMIN'),
  validateRequest({ query: querySchema }),
  listAssignableEmployeesController,
);
