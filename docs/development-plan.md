# Development Plan

This plan builds one verified vertical slice at a time. Phase 9 implements customer-submitted UPI
payments with staff verification; no payment gateway is connected.

| Phase                                   | Scope                                                                                                                                       | Completion evidence                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| 1. Project Foundation                   | Monorepo, React/Vite/Tailwind shell, Express/TypeScript health API, tooling and environment examples                                        | Client/API start, lint and production builds pass                                   |
| 2. Frontend Design System               | Approved branded shell, responsive primitives, route/layout patterns, accessible states                                                     | Login, role workspaces, reusable UI states, lint/build pass                         |
| 3. Backend and Database                 | Modular API foundation, MongoDB Atlas config, Mongoose connection, indexes, logging and errors                                              | API tests pass; Atlas verification requires configured URI                          |
| 4. Authentication and Permissions       | Cookie session, role-specific sign-in, employee permissions, ownership checks, activation and required password changes                     | Admin/employee/customer access tests pass                                           |
| 5. Customers and Employees              | Customer CRUD, atomic Customer IDs, customer activation accounts, admin-created employee credentials, assignments                           | Customer service/API tests and frontend lint/build pass; Atlas-backed UAT pending   |
| 6. Products and Services                | Product/service catalogue, categories, images, integer-paise pricing, stock, status, search/history                                         | Catalogue validation/API tests and responsive client build pass; Atlas UAT pending  |
| 7. Subscriptions                        | Plans, assignment, renewal, cancellation, history and expiry detection                                                                      | Date boundary and repeat-safe job scenarios pass                                    |
| 8. Invoices, Ledger and Manual Payments | Draft/issued invoices, immutable snapshots, configurable unapproved taxes, PDF/print, FIFO/manual allocations, partial payments and refunds | Lifecycle, reconciliation and PDF pagination scenarios pass                         |
| 9. UPI Payments and Notifications       | Static UPI QR, customer payment submissions, staff verification, idempotent ledger allocation, in-app/email reminders                       | Duplicate references, authorization, partial/full allocation, and status tests pass |
| 10. Employee and Customer Portals       | Separate responsive portals, ownership-scoped database APIs, account/profile controls                                                       | Role and ownership tests plus client build pass                                     |
| 11. Reports and Notifications           | MongoDB aggregations, date filters, CSV export, charts, deduplicated notifications and delivery state                                       | Known paise totals, access boundaries, delivery retries and builds pass             |
| 12. QA and Deployment Preparation       | UAT, security review, backups/restore, staging, monitoring and handover                                                                     | Release checklist and client acceptance completed                                   |

## Working rhythm

Implement a reviewable vertical slice across UI/API/data, then update decisions and acceptance notes.
Keep future modules visibly out of scope; do not add fake controls or hardcoded business records that
look real.

## Current phase boundary

Phase 1 established the client shell and API health endpoint. Phase 2 added the branded UI foundation
and explicitly labelled development-only sample presentation data. Phase 3 added MongoDB connection
infrastructure, schemas/indexes, validation, and API hardening. Phase 4 added session authentication
and authorization. Phase 5 includes customer management APIs, employee assignment scoping, customer self-service,
financial-history read views, permission-aware customer actions, and staff-created customer records
with immutable generated Customer IDs, customer-specific integer-paise installation charges, and
optional contact emails. Customer login uses Customer ID
and password; accounts are invited through hashed, single-use activation links. Public customer
signup is disabled. Admin-created employee accounts use hashed temporary passwords and required
first-login password changes. Employees need `customers:create` to create customer accounts; only
admins may archive customers.
Phase 6 adds catalogue models, permission-checked APIs, product/category audit history, invoice
snapshot protection, and responsive catalogue screens. Phase 7 adds plans, customer periods, renewal
and cancellation history, invoice association, expiry reconciliation and deduplicated in-app expiry
notifications. Phase 8 adds invoice drafts and issue/cancellation audit events, immutable
customer/product/installation-charge snapshots, one-time installation-charge billing protection,
integer-paise totals and balances, monthly numbering, optional configurable
taxes pending approval, A4 PDF/print, manual payment allocation, customer ledger, reserved refund
approvals, PDF receipts, overdue reconciliation, and role-scoped finance screens. Phase 9 adds static
UPI payment instructions, customer transaction submissions, optional bounded proof uploads,
permission- and assignment-scoped review, and transactional verified ledger allocation. Legacy
Razorpay orders, payments, and webhook events remain preserved as historical data with no active
checkout routes. Phase 10 adds separate responsive Employee and Customer portals backed by authorized
customer, subscription, invoice, payment, product snapshot, profile, receipt and notification APIs,
plus employee self-profile and password settings. Phase 11 adds MongoDB aggregation reports, date-range
filters, CSV export, report charts, event-deduplicated subscription/payment/invoice notices, and
tracked/retried in-app and configured email delivery.
Automated checks are included; Atlas-backed UAT remains pending until the database connection is
available. Tax legality, live payment, and SMS/WhatsApp remain subject to the
[Business Decision Log](business-decisions.md).

## Employee salary management

Added a separate salary vertical slice: compensation, encrypted bank details and salary payment records; Admin salary setup/payment confirmation; Employee own salary/bank-details screens; audit events, notification and receipt PDF. Salary accrues monthly, is due by the following month's 1st, supports recorded partial salary instalments and separately recorded advances, and applies advance credits to the next salary cycle. Atlas-backed integration/UAT and live deployment verification remain required.
