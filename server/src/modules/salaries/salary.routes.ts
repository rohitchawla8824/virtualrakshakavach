import { Router } from 'express';
import { validateRequest } from '../../middleware/validate-request.js';
import { authenticateUser, requireCsrf, requireRole } from '../auth/auth.middleware.js';
import {
  adminBankDetailsController,
  adminEmployeeUpiIdController,
  adminEmployeeSalaryController,
  confirmSalaryController,
  mySalaryController,
  ownBankDetailsController,
  ownEmployeeUpiIdController,
  prepareSalaryController,
  salaryOverviewController,
  salaryPaymentsController,
  salaryReceiptController,
  setEmployeeSalaryController,
} from './salary.controller.js';
import {
  bankDetailsBody,
  employeeUpiIdBody,
  confirmSalaryBody,
  employeeIdParams,
  monthQuery,
  prepareSalaryBody,
  salaryIdParams,
  salaryReceiptQuery,
  salaryListQuery,
  setSalaryBody,
} from './salary.schemas.js';

export const salaryRouter = Router();
salaryRouter.use(authenticateUser);
salaryRouter.get('/me', requireRole('EMPLOYEE'), mySalaryController);
salaryRouter.post(
  '/me/bank-details',
  requireRole('EMPLOYEE'),
  requireCsrf,
  validateRequest({ body: bankDetailsBody }),
  ownBankDetailsController,
);
salaryRouter.post(
  '/me/upi-id',
  requireRole('EMPLOYEE'),
  requireCsrf,
  validateRequest({ body: employeeUpiIdBody }),
  ownEmployeeUpiIdController,
);
salaryRouter.get(
  '/me/payments/:salaryId/receipt.pdf',
  requireRole('EMPLOYEE'),
  validateRequest({ params: salaryIdParams, query: salaryReceiptQuery }),
  salaryReceiptController,
);
salaryRouter.get(
  '/overview',
  requireRole('ADMIN'),
  validateRequest({ query: monthQuery }),
  salaryOverviewController,
);
salaryRouter.get(
  '/payments',
  requireRole('ADMIN'),
  validateRequest({ query: salaryListQuery }),
  salaryPaymentsController,
);
salaryRouter.get(
  '/employees/:employeeId',
  requireRole('ADMIN'),
  validateRequest({ params: employeeIdParams, query: monthQuery }),
  adminEmployeeSalaryController,
);
salaryRouter.put(
  '/employees/:employeeId/monthly-salary',
  requireRole('ADMIN'),
  requireCsrf,
  validateRequest({ params: employeeIdParams, body: setSalaryBody }),
  setEmployeeSalaryController,
);
salaryRouter.put(
  '/employees/:employeeId/bank-details',
  requireRole('ADMIN'),
  requireCsrf,
  validateRequest({ params: employeeIdParams, body: bankDetailsBody }),
  adminBankDetailsController,
);
salaryRouter.put(
  '/employees/:employeeId/upi-id',
  requireRole('ADMIN'),
  requireCsrf,
  validateRequest({ params: employeeIdParams, body: employeeUpiIdBody }),
  adminEmployeeUpiIdController,
);
salaryRouter.post(
  '/employees/:employeeId/payments',
  requireRole('ADMIN'),
  requireCsrf,
  validateRequest({ params: employeeIdParams, body: prepareSalaryBody }),
  prepareSalaryController,
);
salaryRouter.patch(
  '/payments/:salaryId/confirm',
  requireRole('ADMIN'),
  requireCsrf,
  validateRequest({ params: salaryIdParams, body: confirmSalaryBody }),
  confirmSalaryController,
);
salaryRouter.get(
  '/payments/:salaryId/receipt.pdf',
  requireRole('ADMIN'),
  validateRequest({ params: salaryIdParams, query: salaryReceiptQuery }),
  salaryReceiptController,
);
