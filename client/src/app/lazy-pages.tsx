import { lazy } from 'react';

export const LoginPage = lazy(() =>
  import('@/features/auth/auth-pages').then((page) => ({ default: page.LoginPage })),
);
export const WelcomePage = lazy(() =>
  import('@/features/auth/welcome-page').then((page) => ({ default: page.WelcomePage })),
);
export const FirstLoginPasswordPage = lazy(() =>
  import('@/features/auth/auth-pages').then((page) => ({
    default: page.FirstLoginPasswordPage,
  })),
);
export const ForgotPasswordPage = lazy(() =>
  import('@/features/auth/auth-pages').then((page) => ({ default: page.ForgotPasswordPage })),
);
export const InvitationAcceptPage = lazy(() =>
  import('@/features/auth/auth-pages').then((page) => ({ default: page.InvitationAcceptPage })),
);
export const PasswordResetPage = lazy(() =>
  import('@/features/auth/auth-pages').then((page) => ({ default: page.PasswordResetPage })),
);
export const EmailChangeConfirmPage = lazy(() =>
  import('@/features/auth/auth-pages').then((page) => ({ default: page.EmailChangeConfirmPage })),
);
export const CustomerManagementPage = lazy(() =>
  import('@/features/customers/customer-page').then((page) => ({
    default: page.CustomerManagementPage,
  })),
);
export const SubscriptionsPage = lazy(() =>
  import('@/features/subscriptions/subscriptions-page').then((page) => ({
    default: page.SubscriptionsPage,
  })),
);
export const FinancePage = lazy(() =>
  import('@/features/finance/finance-page').then((page) => ({ default: page.FinancePage })),
);
export const CustomerPaymentsPage = lazy(() =>
  import('@/features/finance/customer-payments-page').then((page) => ({
    default: page.CustomerPaymentsPage,
  })),
);
export const InvoiceDetailPage = lazy(() =>
  import('@/features/finance/invoice-detail-page').then((page) => ({
    default: page.InvoiceDetailPage,
  })),
);
export const PortalLayout = lazy(() =>
  import('@/features/portals/portal-layout').then((page) => ({ default: page.PortalLayout })),
);
export const EmployeeProfilePage = lazy(() =>
  import('@/features/portals/portal-pages').then((page) => ({ default: page.EmployeeProfilePage })),
);
export const PortalDashboard = lazy(() =>
  import('@/features/portals/portal-pages').then((page) => ({ default: page.PortalDashboard })),
);
export const ReportsPage = lazy(() =>
  import('@/features/reports/reports-page').then((page) => ({ default: page.ReportsPage })),
);
export const AdminDashboardPage = lazy(() =>
  import('@/features/workspace/admin-dashboard').then((page) => ({
    default: page.AdminDashboardPage,
  })),
);
export const EmployeeManagementPage = lazy(() =>
  import('@/features/workspace/employee-management-page').then((page) => ({
    default: page.EmployeeManagementPage,
  })),
);
export const AdminSecurityPage = lazy(() =>
  import('@/features/workspace/admin-security-page').then((page) => ({
    default: page.AdminSecurityPage,
  })),
);
export const EmployeeSalaryPage = lazy(() =>
  import('@/features/salaries/employee-salary-pages').then((page) => ({
    default: page.EmployeeSalaryPage,
  })),
);
export const EmployeeBankDetailsPage = lazy(() =>
  import('@/features/salaries/employee-salary-pages').then((page) => ({
    default: page.EmployeeBankDetailsPage,
  })),
);
