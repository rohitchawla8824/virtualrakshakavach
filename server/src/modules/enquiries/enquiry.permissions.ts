import { Types } from 'mongoose';
import { AuthError } from '../auth/auth.errors.js';
import type { AuthContext } from '../auth/auth.types.js';

export const enquiryPermissions = [
  'enquiries:view',
  'enquiries:view-all',
  'enquiries:status',
  'enquiries:notes',
  'enquiries:follow-ups',
  'enquiries:site-visits',
  'enquiries:convert',
] as const;

export function canUseEnquiries(auth: AuthContext, permission = 'enquiries:view') {
  return (
    auth.role === 'ADMIN' ||
    (auth.role === 'EMPLOYEE' &&
      Boolean(auth.employeeId) &&
      auth.permissions.includes('enquiries:view') &&
      auth.permissions.includes(permission))
  );
}

export function requireEnquiryPermission(auth: AuthContext, permission = 'enquiries:view') {
  if (!canUseEnquiries(auth, permission))
    throw new AuthError(403, 'ENQUIRY_FORBIDDEN', 'Enquiry access is required.');
}

export function enquiryScope(auth: AuthContext) {
  requireEnquiryPermission(auth);
  if (auth.role === 'ADMIN' || auth.permissions.includes('enquiries:view-all')) return {};
  return { assignedEmployee: new Types.ObjectId(auth.employeeId) };
}
