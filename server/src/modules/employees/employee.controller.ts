import type { RequestHandler } from 'express';
import {
  createEmployeeAccount,
  listAssignableEmployees,
  getOwnEmployeeProfile,
  listEmployees,
  updateEmployee,
  setEmployeeStatus,
  requestEmployeePasswordReset,
} from './employee.service.js';
import { AuthError } from '../auth/auth.errors.js';

export const createEmployeeAccountController: RequestHandler = async (request, response) => {
  const authenticated = auth(request);
  const employee = await createEmployeeAccount(request.body, authenticated.userId);
  response.status(201).json({ employee });
};

export const listAssignableEmployeesController: RequestHandler = async (request, response) => {
  const { page, limit } = request.query as unknown as { page: number; limit: number };
  response.status(200).json(await listAssignableEmployees(page, limit));
};

export const listEmployeesController: RequestHandler = async (request, response) => {
  const { page, limit } = request.query as unknown as { page: number; limit: number };
  response.status(200).json(await listEmployees(page, limit));
};

export const updateEmployeeController: RequestHandler = async (request, response) => {
  const employee = await updateEmployee(String(request.params.employeeId), request.body, auth(request).userId);
  response.status(200).json({ employee });
};

export const setEmployeeStatusController: RequestHandler = async (request, response) => {
  const result = await setEmployeeStatus(String(request.params.employeeId), request.body.status, auth(request).userId);
  response.status(200).json(result);
};

export const resetEmployeePasswordController: RequestHandler = async (request, response) => {
  const result = await requestEmployeePasswordReset(String(request.params.employeeId), auth(request).userId);
  if (!result.sent) {
    response.status(503).json({ code: 'EMAIL_DELIVERY_UNAVAILABLE', message: 'Password reset email could not be sent. Check the configured email service.' });
    return;
  }
  response.status(202).json({ message: 'Password reset link sent to the employee email.' });
};

function auth(request: Parameters<RequestHandler>[0]) {
  if (!request.auth) throw new AuthError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
  return request.auth;
}

export const ownEmployeeProfileController: RequestHandler = async (request, response) => {
  response.status(200).json({ profile: await getOwnEmployeeProfile(auth(request)) });
};
