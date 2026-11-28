# Business Decision Log

This log is the source of truth for business rules. **Agreed** decisions guide implementation.
**Pending** decisions must remain configurable or blocked; do not infer a value from examples or
common practice. Record future approvals here with date, owner, and affected modules.

## Agreed decisions

| Area                  | Decision                                                                                                                                                                                                   | Implementation guardrail                                                                                                                       |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Product identity      | Virtual Raksha Kavach business management system; responsive web only; Admin, Employee, Customer; English UI; INR; Asia/Kolkata; navy/white/cyan brand                                                     | No Android app in this scope; format display values consistently                                                                               |
| Tax configuration     | Architecture must support configurable tax-inclusive and tax-exclusive prices                                                                                                                              | Do not calculate actual GST or claim legal GST invoice compliance yet                                                                          |
| Payment allocation    | FIFO by oldest outstanding invoice by default; authorized Admin/Employee may select invoices; partial payment supported; excess remains customer advance                                                   | Use allocation records and auditable immutable payment history; no direct payment deletion                                                     |
| Subscription renewal  | Before expiry extends from existing expiry; after expiry starts from new payment/activation date; configurable grace period                                                                                | Keep historical periods and renewal events; repeated jobs must be safe                                                                         |
| Cancellation/refund   | Mid-period cancellation does not auto-refund; refund requires Admin approval                                                                                                                               | Record refund/reversal as a separate auditable transaction                                                                                     |
| Account provisioning  | Email is the login ID for user accounts; phone is optional. Admin creates Employees. Admin or any Employee creates customer records without login accounts; already-linked Customer accounts remain active | Hash passwords for login accounts; never return or store plaintext. Only Admin may archive customers.                                          |
| Customer identity     | Customer profiles use an immutable, atomic, globally unique `VRK000001`-style Customer ID. Email is optional contact information for new records; new customer login provisioning is disabled.             | Keep the MongoDB ObjectId internal; backfill existing records and install the sparse unique index before resuming writes. Confirmed 2026-11-28 |
| Customer email change | Customer or authorized staff may request a customer's primary email change; update only after confirmation at the new address                                                                              | Confirmation link expires in 24 hours; successful change revokes all sessions. Confirmed on 2026-11-15                                         |
| Employee access       | A customer may have multiple assigned employees and one primary employee                                                                                                                                   | Enforce role/permission checks and assignment checks on the backend                                                                            |
| Online payments       | Razorpay sandbox/test mode only; online checkout, server verification and signed webhooks implemented in Phase 9                                                                                           | Live mode remains disabled and requires explicit client approval; server accepts only rzp_test_ key IDs and keeps the test secret server-side  |
| Reminders             | Start with in-app and email notifications                                                                                                                                                                  | SMS/WhatsApp are blocked pending provider selection and client consent                                                                         |
| Data safety           | Do not use real client/customer data in development or tests                                                                                                                                               | Use synthetic records only if later explicitly labeled as test/demo fixtures                                                                   |

## Pending decisions and module dependencies

| Pending decision                                                                                                             | Owner to confirm  | Blocked or conditional modules                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------- |
| Business invoice profile: registered business name, address, contact details, payment instructions, and any applicable GSTIN | Client            | Completion of branded business identity details; GSTIN remains omitted unless supplied and confirmed applicable |
| GST applicability, rates, tax rules, inclusive/exclusive calculation details, and compliant invoice format                   | Client/accountant | Tax calculations, tax invoice rendering, invoice tax labels and totals                                          |
| Live Razorpay credentials, account ownership, activation approval and production webhook configuration                       | Client            | Live payment mode and production collection; sandbox work may proceed                                           |
| SMS/WhatsApp provider, templates, consent and cost approval                                                                  | Client            | SMS/WhatsApp delivery; in-app/email may proceed                                                                 |

## Rules for handling unresolved items

- Keep affected capabilities disabled or explicitly configurable until approval is documented.
- Do not encode placeholder tax rates as defaults or present sandbox payments as real collections.
- Do not invent business address, contact details, or GSTIN; invoices must state when business contact details are not configured.
- When a pending decision is approved, record the chosen rule, approver, and date here before
  implementation; update the architecture and API docs if contracts change.
- Customer email invitations were approved on 2026-11-15 and superseded on 2026-11-26 by staff-set
  temporary passwords for new login accounts. The 2026-11-28 Customer ID decision supersedes
  temporary-password provisioning for newly created customer records; existing linked accounts and
  previously issued invitation links remain valid only until their original expiry.
