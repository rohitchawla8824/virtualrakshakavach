# Business Decision Log

This log is the source of truth for business rules. **Agreed** decisions guide implementation.
**Pending** decisions must remain configurable or blocked; do not infer a value from examples or
common practice. Record future approvals here with date, owner, and affected modules.

## Agreed decisions

| Area                              | Decision                                                                                                                                                                                | Implementation guardrail                                                                                                                                                                                                                                     |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Product identity                  | Virtual Raksha Kavach business management system; responsive web only; Admin, Employee, Customer; English UI; INR; Asia/Kolkata; navy/white/cyan brand                                  | No Android app in this scope; format display values consistently                                                                                                                                                                                             |
| Tax configuration                 | Architecture must support configurable tax-inclusive and tax-exclusive prices                                                                                                           | Do not calculate actual GST or claim legal GST invoice compliance yet                                                                                                                                                                                        |
| Payment allocation                | FIFO by oldest outstanding invoice by default; authorized Admin/Employee may select invoices; partial payment supported; excess remains customer advance                                | Use allocation records and auditable immutable payment history; no direct payment deletion                                                                                                                                                                   |
| Subscription renewal              | Before expiry extends from existing expiry; after expiry starts from new payment/activation date; configurable grace period                                                             | Keep historical periods and renewal events; repeated jobs must be safe                                                                                                                                                                                       |
| Cancellation/refund               | Mid-period cancellation does not auto-refund; refund requires Admin approval                                                                                                            | Record refund/reversal as a separate auditable transaction                                                                                                                                                                                                   |
| Account provisioning              | Admin/Employee accounts use email login. Customer accounts use Customer ID and password, created by Admin or Employees granted `customers:create`; public customer signup is disabled.  | Customer sets their password via a hashed, single-use activation link expiring in 24 hours. With no email delivery, staff securely hands off the link. Hash passwords; never return or store plaintext. Only Admin may archive customers.                    |
| Customer identity                 | Customer profiles use an immutable, atomic, globally unique `VRK-000001`-style Customer ID. Email remains optional contact information.                                                 | Preserve existing assigned IDs; backfill missing IDs, normalize names, and install the sparse unique Customer ID and email indexes before resuming writes. Confirmed 2026-11-28                                                                              |
| Installation charge               | Installation amount is configured per customer, may be zero, and is billed only when staff explicitly adds it to an invoice. It is a one-time charge.                                   | Store integer paise; retain immutable invoice snapshots; do not auto-add it to future invoices; prevent a second active issued charge for a customer.                                                                                                        |
| Customer name format              | Customer names are stored and displayed in uppercase; Shop Name and Shop Address retain entered casing.                                                                                 | Normalize on server writes and migrate customer records and invoice snapshots. Confirmed 2026-11-28                                                                                                                                                          |
| Customer email change             | Customer or authorized staff may request a customer's primary email change; update only after confirmation at the new address                                                           | Confirmation link expires in 24 hours; successful change revokes all sessions. Confirmed on 2026-11-15                                                                                                                                                       |
| Employee access                   | A customer may have multiple assigned employees and one primary employee                                                                                                                | Enforce role/permission checks and assignment checks on the backend                                                                                                                                                                                          |
| Customer UPI payments             | Payee `VIRTUAL RAKSHA KAVACH`; UPI ID `virtualrakshakavach@aubank`; client-supplied QR; server-generated outstanding-amount link; UTR, amount, date, optional proof; staff verification | Customer-submitted amounts are untrusted; authorized staff confirms the received amount. No automatic Paid status. The 30-minute verification window is informational, not guaranteed. Existing Razorpay records remain historical. Confirmed 2026-11-29     |
| Customer subscription at creation | Staff must select an active plan and start date when creating a customer; amount and period are derived from the plan.                                                                  | An unpaid subscription invoice is generated through the existing subscription workflow. Customer creation fails if no active plan is selected or subscription assignment is unauthorized. No custom plan amount is currently supported. Confirmed 2026-11-30 |
| Reminders                         | Start with in-app and email notifications                                                                                                                                               | SMS/WhatsApp are blocked pending provider selection and client consent                                                                                                                                                                                       |
| Data safety                       | Do not use real client/customer data in development or tests                                                                                                                            | Use synthetic records only if later explicitly labeled as test/demo fixtures                                                                                                                                                                                 |

## Pending decisions and module dependencies

Referral onboarding assigns the fixed First Month Free plan for one calendar month. Staff set the
start date and can assign a paid plan separately after the complimentary period ends.
Referrers must have been active customer records for at least 24 hours and must currently be active
and unarchived. The offer requires an Indian phone number; the original normalized phone and
optional email remain reserved for referral eligibility after profile edits or cancellation.
The company-sponsored installation amount is tracked for reporting as a promotional cost.
The fixed offer is recorded at ₹0. Existing referrals with a scheduled paid period retain their
saved pricing and billing schedule. Admin cancellation ends remaining free coverage and preserves
the referral history and any installation waiver already in effect.

| Pending decision                                                                                                             | Owner to confirm  | Blocked or conditional modules                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------- |
| Business invoice profile: registered business name, address, contact details, payment instructions, and any applicable GSTIN | Client            | Completion of branded business identity details; GSTIN remains omitted unless supplied and confirmed applicable |
| GST applicability, rates, tax rules, inclusive/exclusive calculation details, and compliant invoice format                   | Client/accountant | Tax calculations, tax invoice rendering, invoice tax labels and totals                                          |
| SMS/WhatsApp provider, templates, consent and cost approval                                                                  | Client            | SMS/WhatsApp delivery; in-app/email may proceed                                                                 |
| Customer invitation resend limits                                                                                            | Client            | Resending expired or lost customer activation links; one-time links expire after 24 hours                       |

## Rules for handling unresolved items

The owner supplied GSTIN `08HZXPS3852M1Z1` on 2026-12-15 for display and snapshotting.
GST Tax Invoice and Bill of Supply issuance still require verification of the registered supplier
name and address, approved HSN/SAC and tax treatments per service, place-of-supply and reverse
charge rules, and any applicable e-invoicing requirements. The Finance payment statement is
separate from statutory invoices. Its payment verification mark is a ledger status. Certificate
signing requires an authorized signatory certificate and a verified signing integration.

- Keep affected capabilities disabled or explicitly configurable until approval is documented.
- Do not encode placeholder tax rates as defaults or present sandbox payments as real collections.
- Do not invent business address, contact details, or GSTIN; invoices must state when business contact details are not configured.
- When a pending decision is approved, record the chosen rule, approver, and date here before
  implementation; update the architecture and API docs if contracts change.
- Customer email invitations were approved on 2026-11-15 and superseded on 2026-11-26 by staff-set
  temporary passwords for employee accounts. The 2026-11-28 decision enables customer accounts
  through one-time activation links; previously issued links remain valid only until their original
  expiry. Invitation resend limits remain pending and are not implemented.

## Employee salary management (2026-11-29; settlement workflow updated 2026-11-30)

Admin maintains monthly compensation, creates one salary record per employee/month and confirms only after completing the actual bank, UPI, or cash payment with date and applicable reference. Salary records use collections and APIs separate from customer invoice/payment records. Paid salary history is audited and cannot be edited or deleted through the application. Employees can view only their own salary history, submit bank details once, and add their own UPI ID once; Admin owns corrections. Admin UPI salary payments use the saved employee UPI ID. Account numbers are AES-256-GCM encrypted and masked in Employee responses. A UTR is a reference only and is not treated as proof of a completed transfer.

Salary accrues for each calendar month and the remaining balance is due by the 1st of the next month. Admin may record a salary instalment or a separate advance after the actual transfer. Prior-cycle advance credit is applied against the next month's salary; excess credit carries forward. This process is a manual ledger and does not send or initiate automatic transfers. Salary cycles must be prepared in chronological order so advances cannot skip an already prepared month.

Admin compensation changes use a calendar effective date in Asia/Kolkata and keep the previous amount, new amount, effective date, change timestamp, Admin ID and optional reason. Compensation stays fixed between effective dates. For an unprepared month, the full monthly rate effective at month-end applies. The latest saved change wins when multiple changes have the same effective date. Existing compensation uses its last saved business date as the starting point for effective-dated calculations. Prepared months retain their stored snapshots, including pending records and records created before effective dates were introduced.

New payment confirmations require a UTR for bank or UPI transfers and a recorded reference for cash. Fully paid months are closed to further entries. Advances can be recorded against a pending cycle and carry forward under the existing settlement rules.
