import { createBrowserRouter, Navigate } from 'react-router-dom';
import { AuthGuard, PermissionGuard } from '@/features/auth/auth-guard';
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
  ForgotPasswordPage,
  FirstLoginPasswordPage,
  InvitationAcceptPage,
  LoginPage,
  PasswordResetPage,
  PortalDashboard,
  PortalLayout,
  ReportsPage,
  SubscriptionsPage,
  WelcomePage,
  EmployeeSalaryPage,
  EmployeeBankDetailsPage,
} from './lazy-pages';

export const router = createBrowserRouter([
  { path: '/', element: <Navigate to="/admin" replace /> },
  { path: '/login', element: <LoginPage /> },
  { path: '/welcome', element: <WelcomePage /> },
  { path: '/first-login-password', element: <FirstLoginPasswordPage /> },
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  { path: '/reset-password', element: <PasswordResetPage /> },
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
    element: (
      <AuthGuard role="ADMIN">
        <ReportsPage />
      </AuthGuard>
    ),
  },
  {
    path: '/admin/invoices',
    element: (
      <AuthGuard role="ADMIN">
        <FinancePage role="ADMIN" />
      </AuthGuard>
    ),
  },
  {
    path: '/admin/invoices/:invoiceId',
    element: (
      <AuthGuard role="ADMIN">
        <InvoiceDetailPage role="ADMIN" />
      </AuthGuard>
    ),
  },
  {
    path: '/admin/payments',
    element: (
      <AuthGuard role="ADMIN">
        <FinancePage role="ADMIN" />
      </AuthGuard>
    ),
  },
  {
    path: '/admin/subscriptions',
    element: (
      <AuthGuard role="ADMIN">
        <SubscriptionsPage role="ADMIN" />
      </AuthGuard>
    ),
  },
  {
    path: '/admin/customers',
    element: (
      <AuthGuard role="ADMIN">
        <CustomerManagementPage role="ADMIN" />
      </AuthGuard>
    ),
  },
  {
    path: '/admin/customers/:customerId',
    element: (
      <AuthGuard role="ADMIN">
        <CustomerManagementPage role="ADMIN" />
      </AuthGuard>
    ),
  },
  {
    path: '/admin/employees',
    element: (
      <AuthGuard role="ADMIN">
        <EmployeeManagementPage />
      </AuthGuard>
    ),
  },
  {
    path: '/admin/security',
    element: (
      <AuthGuard role="ADMIN">
        <AdminSecurityPage />
      </AuthGuard>
    ),
  },
  {
    path: '/admin',
    element: (
      <AuthGuard role="ADMIN">
        <AdminDashboardPage />
      </AuthGuard>
    ),
  },
  { path: '*', element: <Navigate to="/admin" replace /> },
]);
