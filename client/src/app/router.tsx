import { NotificationsPage } from '@/features/portals/notifications-page';
import { PaidInvoicesPage } from '@/features/finance/paid-invoices-page';
import { lazy, Suspense } from 'react';
import { createBrowserRouter, Navigate } from 'react-router-dom';
import { StaffSessionMonitor } from '@/features/auth/staff-session-monitor';
import { AuthGuard, PermissionGuard } from '@/features/auth/auth-guard';
import { BusinessContactPage } from '@/components/business-contact/business-contact';
import { Skeleton } from '@/components/ui/primitives';
import {
  CustomerManagementPage,
  CustomerPaymentsPage,
  AdminDashboardPage,
  InsightRecords,
  AdminSecurityPage,
  EmployeeManagementPage,
  EmailChangeConfirmPage,
  EmployeeProfilePage,
  FinancePage,
  InvoiceDetailPage,
  FirstLoginPasswordPage,
  InvitationAcceptPage,
  LoginPage,
  CameraWorkspace,
  PortalDashboard,
  PortalLayout,
  ReportsPage,
  SubscriptionsPage,
  WelcomePage,
  EmployeeSalaryPage,
  EmployeeBankDetailsPage,
} from './lazy-pages';

const EnquiriesPage = lazy(() => import('@/features/enquiries/enquiries-page').then(({ EnquiriesPage }) => ({ default: EnquiriesPage })));

const routes = [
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
        <Suspense fallback={<Skeleton className="mx-4 mt-6 h-32" />}>
          <PortalLayout role="EMPLOYEE" />
        </Suspense>
      </AuthGuard>
    ),
    children: [
      { path: 'notifications', element: <NotificationsPage role="EMPLOYEE" /> },
      { path: 'enquiries/:id?', element: <EnquiriesPage role="EMPLOYEE" /> },
      { path: 'cameras', element: <CameraWorkspace role="EMPLOYEE" /> },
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
            <FinancePage role="EMPLOYEE" collectionsOnly />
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
        <Suspense fallback={<Skeleton className="mx-4 mt-6 h-32" />}>
          <PortalLayout role="CUSTOMER" />
        </Suspense>
      </AuthGuard>
    ),
    children: [
      { path: 'notifications', element: <NotificationsPage role="CUSTOMER" /> },
      { index: true, element: <PortalDashboard role="CUSTOMER" /> },
      { path: 'live-cam', element: <CameraWorkspace role="CUSTOMER" /> },
      { path: 'profile', element: <CustomerManagementPage role="CUSTOMER" /> },
      { path: 'subscriptions', element: <SubscriptionsPage role="CUSTOMER" /> },
      { path: 'invoices', element: <PaidInvoicesPage /> },
      { path: 'payments/dues/:invoiceId', element: <InvoiceDetailPage role="CUSTOMER" /> },
      { path: 'payments', element: <CustomerPaymentsPage /> },
    ],
  },
  {
    path: '/admin',
    element: (
      <AuthGuard role="ADMIN">
        <Suspense fallback={<Skeleton className="mx-4 mt-6 h-32" />}>
          <PortalLayout role="ADMIN" />
        </Suspense>
      </AuthGuard>
    ),
    children: [
      { path: 'notifications', element: <NotificationsPage role="ADMIN" /> },
      { path: 'enquiries/:id?', element: <EnquiriesPage role="ADMIN" /> },
      { index: true, element: <AdminDashboardPage /> },
      { path: 'reports', element: <ReportsPage /> },
{ path: 'reports/records', element: <InsightRecords /> },
      { path: 'invoices', element: <FinancePage role="ADMIN" /> },
      { path: 'invoices/:invoiceId', element: <InvoiceDetailPage role="ADMIN" /> },
      { path: 'payments', element: <FinancePage role="ADMIN" /> },
      { path: 'subscriptions', element: <SubscriptionsPage role="ADMIN" /> },
      { path: 'customers', element: <CustomerManagementPage role="ADMIN" /> },
      { path: 'customers/:customerId', element: <CustomerManagementPage role="ADMIN" /> },
      { path: 'employees', element: <EmployeeManagementPage /> },
      { path: 'cameras', element: <CameraWorkspace role="ADMIN" /> },
      { path: 'security', element: <AdminSecurityPage /> },
    ],
  },
  { path: '*', element: <Navigate to="/admin" replace /> },
];

export const router = createBrowserRouter([{ element: <StaffSessionMonitor />, children: routes }]);
