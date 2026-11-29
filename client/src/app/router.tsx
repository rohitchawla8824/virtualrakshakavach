import type { ReactNode } from 'react';
import { createBrowserRouter, Navigate } from 'react-router-dom';
import { AuthGuard, PermissionGuard } from '@/features/auth/auth-guard';
import { BusinessContactPage } from '@/components/business-contact/business-contact';
import {
  CustomerManagementPage,
  CustomerPaymentsPage,
  AdminDashboardPage,
  AdminSecurityPage,
  EmployeeManagementPage,
  EmailChangeConfirmPage,
  EmployeeProfilePage,
  FinancePage,
  InvoiceDetailPage,
  FirstLoginPasswordPage,
  InvitationAcceptPage,
  LoginPage,
  PortalDashboard,
  PortalLayout,
  ReportsPage,
  SubscriptionsPage,
  WelcomePage,
  EmployeeSalaryPage,
  EmployeeBankDetailsPage,
} from './lazy-pages';

function adminPage(page: ReactNode) {
  return <AuthGuard role="ADMIN">{page}</AuthGuard>;
}

export const router = createBrowserRouter([
  { path: '/', element: <Navigate to="/admin" replace /> },
  { path: '/login', element: <LoginPage /> },
  { path: '/contact', element: <BusinessContactPage /> },
  { path: '/welcome', element: <WelcomePage /> },
  { path: '/first-login-password', element: <FirstLoginPasswordPage /> },
  { path: '/invite/accept', element: <InvitationAcceptPage /> },
  { path: '/verify-email-change', element: <EmailChangeConfirmPage /> },
  {
    path: '/employee',
    element: (
      <AuthGuard role="EMPLOYEE">
        <PortalLayout role="EMPLOYEE" />
      </AuthGuard>
    ),
    children: [
      {
        index: true,
        element: (
          <PermissionGuard anyOf={['dashboard:read']}>
            <PortalDashboard role="EMPLOYEE" />
          </PermissionGuard>
        ),
      },
      {
        path: 'customers',
        element: (
          <PermissionGuard anyOf={['customers:read']}>
            <CustomerManagementPage role="EMPLOYEE" />
          </PermissionGuard>
        ),
      },
      {
        path: 'customers/:customerId',
        element: (
          <PermissionGuard anyOf={['customers:read']}>
            <CustomerManagementPage role="EMPLOYEE" />
          </PermissionGuard>
        ),
      },
      {
        path: 'subscriptions',
        element: (
          <PermissionGuard anyOf={['subscriptions:read']}>
            <SubscriptionsPage role="EMPLOYEE" />
          </PermissionGuard>
        ),
      },
      {
        path: 'collections',
        element: (
          <PermissionGuard anyOf={['finance:read']} allOf={['customers:read', 'payments:record']}>
            <FinancePage role="EMPLOYEE" />
          </PermissionGuard>
        ),
      },
      {
        path: 'payment-verification',
        element: (
          <PermissionGuard anyOf={['payments:verify']}>
            <FinancePage role="EMPLOYEE" />
          </PermissionGuard>
        ),
      },
      {
        path: 'invoices',
        element: (
          <PermissionGuard anyOf={['finance:read', 'invoices:create']}>
            <FinancePage role="EMPLOYEE" />
          </PermissionGuard>
        ),
      },
      {
        path: 'invoices/:invoiceId',
        element: (
          <PermissionGuard anyOf={['finance:read', 'invoices:create']}>
            <InvoiceDetailPage role="EMPLOYEE" />
          </PermissionGuard>
        ),
      },
      { path: 'profile', element: <EmployeeProfilePage /> },
      { path: 'salary', element: <EmployeeSalaryPage /> },
      { path: 'bank-details', element: <EmployeeBankDetailsPage /> },
    ],
  },
  {
    path: '/portal',
    element: (
      <AuthGuard role="CUSTOMER">
        <PortalLayout role="CUSTOMER" />
      </AuthGuard>
    ),
    children: [
      { index: true, element: <PortalDashboard role="CUSTOMER" /> },
      { path: 'profile', element: <CustomerManagementPage role="CUSTOMER" /> },
      { path: 'subscriptions', element: <SubscriptionsPage role="CUSTOMER" /> },
      { path: 'invoices', element: <FinancePage role="CUSTOMER" /> },
      { path: 'invoices/:invoiceId', element: <InvoiceDetailPage role="CUSTOMER" /> },
      { path: 'payments', element: <CustomerPaymentsPage /> },
    ],
  },
  {
    path: '/admin/reports',
    element: adminPage(<ReportsPage />),
  },
  {
    path: '/admin/invoices',
    element: adminPage(<FinancePage role="ADMIN" />),
  },
  {
    path: '/admin/invoices/:invoiceId',
    element: adminPage(<InvoiceDetailPage role="ADMIN" />),
  },
  {
    path: '/admin/payments',
    element: adminPage(<FinancePage role="ADMIN" />),
  },
  {
    path: '/admin/subscriptions',
    element: adminPage(<SubscriptionsPage role="ADMIN" />),
  },
  {
    path: '/admin/customers',
    element: adminPage(<CustomerManagementPage role="ADMIN" />),
  },
  {
    path: '/admin/customers/:customerId',
    element: adminPage(<CustomerManagementPage role="ADMIN" />),
  },
  {
    path: '/admin/employees',
    element: adminPage(<EmployeeManagementPage />),
  },
  {
    path: '/admin/security',
    element: adminPage(<AdminSecurityPage />),
  },
  {
    path: '/admin',
    element: adminPage(<AdminDashboardPage />),
  },
  { path: '*', element: <Navigate to="/admin" replace /> },
]);
