import type { RequestHandler } from 'express';
import { AuthError } from '../auth/auth.errors.js';
import {
  activateExistingCustomerAccount,
  archiveCustomer,
  unarchiveCustomer,
  permanentlyDeleteCustomer,
  setCustomerStatus,
  requestCustomerPasswordReset,
  createCustomer,
  cancelCustomerReferral,
  correctCustomerReferrer,
  listEligibleReferrers,
  getCustomer,
  getOwnCustomer,
  listCustomerRecords,
  listCustomers,
  requestCustomerEmailChange,
  requestOwnEmailChange,
  updateCustomer,
} from './customer.service.js';

function publicCustomer(value: Record<string, unknown>) {
  const fields = { ...value };
  const id = String(fields._id);
  const hasLogin = Boolean(fields.userId);
  delete fields._id;
  delete fields.userId;
  delete fields.__v;
  const mapEmployee = (employee: unknown) => {
    if (typeof employee !== 'object' || employee === null) return String(employee);
    const record = employee as Record<string, unknown>;
    return { id: String(record._id), displayName: record.displayName, status: record.status };
  };
  return {
    id,
    ...fields,
    hasLogin,
    ...(Array.isArray(fields.assignedEmployeeIds)
      ? { assignedEmployeeIds: fields.assignedEmployeeIds.map(mapEmployee) }
      : {}),
    ...(fields.primaryEmployeeId
      ? { primaryEmployeeId: mapEmployee(fields.primaryEmployeeId) }
      : { primaryEmployeeId: null }),
  };
}

function customerAuth(request: Parameters<RequestHandler>[0]) {
  if (!request.auth) throw new AuthError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
  return request.auth;
}

export const listCustomersController: RequestHandler = async (request, response) => {
  const result = await listCustomers(customerAuth(request), request.query as never);
  response.status(200).json({
    items: result.items.map((item) => publicCustomer(item as unknown as Record<string, unknown>)),
    pagination: result.pagination,
  });
};

export const getCustomerController: RequestHandler = async (request, response) => {
  const result = await getCustomer(String(request.params.customerId), customerAuth(request));
  response.status(200).json({
    customer: publicCustomer(result.customer as unknown as Record<string, unknown>),
    financialSummary: result.financialSummary,
  });
};

export const getOwnCustomerController: RequestHandler = async (request, response) => {
  const result = await getOwnCustomer(customerAuth(request));
  response.status(200).json({
    customer: publicCustomer(result.customer as unknown as Record<string, unknown>),
    financialSummary: result.financialSummary,
  });
};

export const createCustomerController: RequestHandler = async (request, response) => {
  const customer = await createCustomer(request.body, customerAuth(request));
  response.status(201).json({
    customerId: customer.customerId,
    email: customer.email,
    delivery: customer.delivery,
  });
};

export const listReferrersController: RequestHandler = async (request, response) => {
  response.json({ items: await listEligibleReferrers(String(request.query.q ?? ''), customerAuth(request)) });
};

export const cancelReferralController: RequestHandler = async (request, response) => {
  await cancelCustomerReferral(String(request.params.customerId), request.body.reason, customerAuth(request));
  response.json({ cancelled: true });
};
export const correctReferrerController: RequestHandler = async (request, response) => {
  await correctCustomerReferrer(
    String(request.params.customerId), request.body.referrerId, request.body.reason, customerAuth(request),
  );
  response.json({ updated: true });
};

export const activateExistingCustomerAccountController: RequestHandler = async (
  request,
  response,
) => {
  const account = await activateExistingCustomerAccount(
    String(request.params.customerId),
    request.body.password,
    customerAuth(request),
  );
  response.status(201).json(account);
};

export const updateCustomerController: RequestHandler = async (request, response) => {
  const customer = await updateCustomer(
    String(request.params.customerId),
    request.body,
    customerAuth(request),
  );
  response.status(200).json({
    customer: publicCustomer(customer as unknown as Record<string, unknown>),
  });
};

export const unarchiveCustomerController: RequestHandler = async (request, response) => {
  await unarchiveCustomer(String(request.params.customerId), customerAuth(request));
  response.status(204).end();
};

export const permanentlyDeleteCustomerController: RequestHandler = async (request, response) => {
  await permanentlyDeleteCustomer(String(request.params.customerId), customerAuth(request));
  response.status(204).end();
};

export const archiveCustomerController: RequestHandler = async (request, response) => {
  const customer = await archiveCustomer(String(request.params.customerId), customerAuth(request));
  response.status(200).json({
    customer: publicCustomer(customer.toObject() as unknown as Record<string, unknown>),
  });
};

export const setCustomerStatusController: RequestHandler = async (request, response) => {
  const customer = await setCustomerStatus(
    String(request.params.customerId),
    request.body.status,
    customerAuth(request),
  );
  response
    .status(200)
    .json({ customer: publicCustomer(customer as unknown as Record<string, unknown>) });
};

export const resetCustomerPasswordController: RequestHandler = async (request, response) => {
  await requestCustomerPasswordReset(
    String(request.params.customerId),
    request.body.password,
    customerAuth(request),
  );
  response
    .status(200)
    .json({ message: 'Customer password reset successfully. Existing sessions were revoked.' });
};

export const requestCustomerEmailChangeController: RequestHandler = async (request, response) => {
  const result = await requestCustomerEmailChange(
    String(request.params.customerId),
    request.body.email,
    customerAuth(request),
  );
  response
    .status(202)
    .json({ result, message: 'A confirmation link was sent to the new address.' });
};

export const requestOwnEmailChangeController: RequestHandler = async (request, response) => {
  const result = await requestOwnEmailChange(request.body.email, customerAuth(request));
  response
    .status(202)
    .json({ result, message: 'A confirmation link was sent to the new address.' });
};

export const listCustomerRecordsController: RequestHandler = async (request, response) => {
  const kind = request.params.kind;
  if (kind !== 'subscriptions' && kind !== 'invoices' && kind !== 'payments')
    throw new AuthError(404, 'NOT_FOUND', 'The requested endpoint was not found.');
  const result = await listCustomerRecords(
    String(request.params.customerId),
    kind,
    request.query as never,
    customerAuth(request),
  );
  response.status(200).json(result);
};

export const listOwnCustomerRecordsController: RequestHandler = async (request, response) => {
  const auth = customerAuth(request);
  if (!auth.customerId)
    throw new AuthError(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
  const kind = request.params.kind;
  if (kind !== 'subscriptions' && kind !== 'invoices' && kind !== 'payments')
    throw new AuthError(404, 'NOT_FOUND', 'The requested endpoint was not found.');
  const result = await listCustomerRecords(auth.customerId, kind, request.query as never, auth);
  response.status(200).json(result);
};
