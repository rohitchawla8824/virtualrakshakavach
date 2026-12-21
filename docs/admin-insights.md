# Virtual Raksha Kavach · Admin insights delivery

## Access and navigation

Open Admin → Overview for the dashboard or Admin → Reports for detailed records. The dashboard uses the existing branded shell, session user, mobile navigation, notifications, logout and salary overview. When the Admin account has no display name, the greeting uses the signed-in email. The account menu opens Account security.

Cards open the corresponding records. Awaiting verification goes to the existing Finance review section. The separate pending report lists all currently pending submissions. The chart compares billing and collections, billing components, and payment events. Select daily, weekly or monthly buckets, bars or lines, or expand the accessible source links. The latest ten activities come from audit and subscription event history. Opening the dashboard does not process renewals or send reminders.

The report selector includes current and archived accounts, inactive accounts with confirmation-based reactivation, new customers, staff customer additions, subscription cohorts, camera totals, upcoming expiries, billing, voids, tax, receipts, method and employee groupings, pending and rejected submissions, processed refunds, outstanding balances, overdue customers, salary history and activity. Existing Reports continues to supply referral, refund approval history and periodic collection summaries. Existing customer, ledger, subscription, verification, notification, employee and invoice forms handle operational actions. A reminder opens a draft. Staff must review and send it.

## Interfaces and storage

See [API specification](api-specification.md#admin-business-insights). The three analytics GET endpoints are protected by existing authentication and an additional Admin role check including exports. No new collection or account permission is required. Employee and customer portals do not receive analytics access.

New manual and approved UPI allocations carry an optional immutable breakdownPaise object on the existing PaymentAllocation record. Its sub, install, other and tax values are integer paise. Historical documents remain unchanged. Legacy reads use the receipt balance snapshot when available, otherwise prior successful allocations ordered by creation and ID. This last fallback cannot establish the precise timing of historical refunds without a snapshot. Compare such cases to original receipts before making any correction through the existing audited workflow.

Additional schema indexes cover previousSubscriptionId on subscriptions, createdAt on audit logs and invoiceId plus status on refunds. If automatic indexing is disabled, review and create those named indexes through the normal database rollout process. No migration, backfill, production query, push or deployment was performed.

## Financial definitions

- Account totals exclude archived profiles. Inactive means a non-archived INACTIVE account. A late bill does not change account status. Subscription metrics use active non-archived accounts. Expiries and pending renewals use recorded coverage dates and successor subscriptions. A pending renewal is an ended, non-cancelled period without a non-cancelled successor.
- Period days start at midnight in Asia/Kolkata. The comparison window immediately precedes the selected range and contains the same number of days. Current balances, status counts and pending queue are current observations. New-account growth counts existing non-archived records by creation date.
- Billed is the sum of issued invoice totals excluding draft and void. A consolidated statement is a presentation of existing invoices and adds no billing. Components are after discounts, excluding recorded tax. Tax is displayed separately. The system does not infer GST rates, recognize accounting revenue or calculate profit. There is no separate credit-note model.
- Gross receipts count each SUCCEEDED payment once by received time, falling back to creation time. This follows All Collections, including successful sandbox entries if those exist in that ledger. Rejected submissions use verification time. Net deducts processed refunds by their recorded update time. Salary is separate. Unassigned advances are grouped with other receipts.
- Customer balances sum positive invoice balances after successful allocations and processed invoice refunds. The same open subscription period contributes its recorded duration once, even for a partial balance. Ageing uses the oldest open due date in India. The overdue report includes only past due periods. Monthly equivalent is the saved subscription amount divided by its duration, rounded to paise.
- Payment allocations retain the existing invoice selection and line order. Component tax is split by differences of cumulative integer shares, so the last receipt includes any rounding remainder. Finance's gross line amounts include applicable tax while dashboard components show tax separately. No charge, payment or tax configuration is changed by viewing a report.

## Files

New application and test files

- client/src/features/reports/insights.tsx and insights.css
- server/src/modules/reports/insights.ts and insights-export.ts
- server/tests/insights.test.ts
- docs/admin-insights.md

Existing files updated

- client/src/app/router.tsx and lazy-pages.tsx
- client/src/features/workspace/admin-dashboard.tsx
- client/src/features/reports/reports-page.tsx
- client/src/features/customers/customer-page.tsx
- client/src/features/finance/finance-page.tsx
- client/src/features/subscriptions/subscriptions-page.tsx and subscription-api.ts
- client/src/features/portals/notifications-page.tsx
- server/src/modules/reports/report.routes.ts and report.service.ts
- server/src/modules/finance/finance.calculations.ts, finance.service.ts and finance.model.ts
- server/src/modules/operations/operations.model.ts and server/src/modules/subscriptions/subscription.model.ts
- package.json and package-lock.json for Recharts, ExcelJS and isolated test tooling
- eslint.config.js for Node built-ins in CommonJS build scripts
- docs/api-specification.md

## Verification and limits

The production build covers client TypeScript, Vite and server TypeScript. Run the backend suite with VRK_INTEGRATION=1 to include the MongoDB memory server tests. First use may require a MongoDB binary download. Browser checks used isolated data served only to a temporary local headless Edge process. Dashboard and record-table overflow checks covered 360, 375, 390, 412, 430, 768, 1024, 1366, 1440 and 1920 pixels. Bar/line and chart tab interactions were exercised.

Exports cover up to 5,000 filtered records. Narrow the date range or customer filter for larger reports. Browser print covers the displayed page. Salary history is at employee-month granularity. PDF exports use the existing PDFKit stack with standard Latin fonts. Historical names or inactive reasons absent from the source cannot be reconstructed. Production data reconciliation, large Atlas workload performance, every individual shortcut and a full idle-timeout run in a signed-in browser were not verified. Before release, compare a closed period to the ledger, reconcile legacy receipts missing snapshots, and check indexes and query latency on staging.

The full server suite passed 265 tests in 20 files. After the final installation-balance change, all seven targeted insights tests passed, including the additional tax and line-order regression. The production build and final server compile passed. Lint reported zero errors and three existing React Fast Refresh warnings.
