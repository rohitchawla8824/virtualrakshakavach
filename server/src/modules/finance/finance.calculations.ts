export type InvoiceTotals = {
  subtotalPaise: number;
  discountPaise: number;
  taxPaise: number;
  totalPaise: number;
};
export type InvoiceLineInput = {
  quantity: number;
  unitPricePaise: number;
  discountPaise?: number;
  taxRateBps?: number;
  taxMode?: 'EXCLUSIVE' | 'INCLUSIVE';
};
export type CalculatedInvoiceLine = InvoiceLineInput & {
  subtotalPaise: number;
  discountPaise: number;
  taxablePaise: number;
  taxPaise: number;
  totalPaise: number;
};
function safe(value: bigint) {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError('Financial amount is outside the supported range.');
  return Number(value);
}
export function canReserveAllocationRefund(
  allocatedPaise: number,
  alreadyReservedPaise: number,
  requestedPaise: number,
) {
  if (
    !Number.isSafeInteger(allocatedPaise) ||
    !Number.isSafeInteger(alreadyReservedPaise) ||
    !Number.isSafeInteger(requestedPaise) ||
    allocatedPaise < 0 ||
    alreadyReservedPaise < 0 ||
    requestedPaise < 1
  )
    return false;
  return BigInt(alreadyReservedPaise) + BigInt(requestedPaise) <= BigInt(allocatedPaise);
}
export function calculateInvoiceTotals(
  subtotalPaise: number,
  discountPaise: number,
  rateBps = 0,
  mode: 'EXCLUSIVE' | 'INCLUSIVE' = 'EXCLUSIVE',
): InvoiceTotals {
  for (const amount of [subtotalPaise, discountPaise, rateBps])
    if (!Number.isSafeInteger(amount) || amount < 0)
      throw new RangeError('Financial inputs must be non-negative integers.');
  if (rateBps > 10_000 || discountPaise > subtotalPaise)
    throw new RangeError('Tax rate or discount is invalid.');
  const net = BigInt(subtotalPaise - discountPaise);
  const rate = BigInt(rateBps);
  const tax =
    mode === 'INCLUSIVE'
      ? (net * rate + (10_000n + rate) / 2n) / (10_000n + rate)
      : (net * rate + 5_000n) / 10_000n;
  return {
    subtotalPaise,
    discountPaise,
    taxPaise: safe(tax),
    totalPaise: safe(mode === 'INCLUSIVE' ? net : net + tax),
  };
}
export function calculateInvoiceLines(lines: InvoiceLineInput[]) {
  if (!lines.length) throw new RangeError('An invoice must contain at least one line.');
  const calculated: CalculatedInvoiceLine[] = lines.map((line) => {
    const { quantity, unitPricePaise } = line;
    const discountPaise = line.discountPaise ?? 0;
    const rateBps = line.taxRateBps ?? 0;
    if (
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      !Number.isSafeInteger(unitPricePaise) ||
      unitPricePaise < 0 ||
      !Number.isSafeInteger(discountPaise) ||
      discountPaise < 0 ||
      !Number.isSafeInteger(rateBps) ||
      rateBps < 0 ||
      rateBps > 10_000
    )
      throw new RangeError('Invoice line values must be valid non-negative integers.');
    const subtotal = BigInt(quantity) * BigInt(unitPricePaise);
    if (subtotal > BigInt(Number.MAX_SAFE_INTEGER) || BigInt(discountPaise) > subtotal)
      throw new RangeError('Invoice line amount or discount is outside the supported range.');
    const totals = calculateInvoiceTotals(
      Number(subtotal),
      discountPaise,
      rateBps,
      line.taxMode ?? 'EXCLUSIVE',
    );
    return {
      ...line,
      subtotalPaise: Number(subtotal),
      discountPaise,
      taxablePaise: Number(subtotal) - discountPaise,
      taxPaise: totals.taxPaise,
      totalPaise: totals.totalPaise,
    };
  });
  const sum = (key: 'subtotalPaise' | 'discountPaise' | 'taxPaise' | 'totalPaise') =>
    safe(calculated.reduce((total, line) => total + BigInt(line[key]), 0n));
  const taxablePaise = safe(
    calculated.reduce((total, line) => total + BigInt(line.taxablePaise), 0n),
  );
  return {
    lines: calculated,
    subtotalPaise: sum('subtotalPaise'),
    discountPaise: sum('discountPaise'),
    taxablePaise,
    taxPaise: sum('taxPaise'),
    totalPaise: sum('totalPaise'),
  };
}
/** Split a verified allocation using the invoice snapshot's line order. */
export function collectionComponents(
  invoice: { subscriptionId?: unknown; lines: readonly { lineTotalPaise: number; chargeType?: string | null }[] },
  previousPaidPaise: number,
  amountPaise: number,
) {
  let offset = previousPaidPaise;
  let remaining = amountPaise;
  let subscriptionPaise = 0;
  let installationPaise = 0;
  for (const line of invoice.lines) {
    const applied = Math.min(remaining, Math.max(0, line.lineTotalPaise - offset));
    if (line.chargeType === 'INSTALLATION_CHARGE') installationPaise += applied;
    else if (invoice.subscriptionId) subscriptionPaise += applied;
    remaining -= applied;
    offset = Math.max(0, offset - line.lineTotalPaise);
  }
  return { subscriptionPaise, installationPaise };
}

export function calculateOutstanding(
  totalPaise: number,
  allocationsPaise: number[],
  processedRefundsPaise: number[] = [],
) {
  const allocated = allocationsPaise.reduce((sum, value) => sum + BigInt(value), 0n);
  const refunded = processedRefundsPaise.reduce((sum, value) => sum + BigInt(value), 0n);
  const balance = BigInt(totalPaise) - allocated + refunded;
  return safe(balance > 0n ? balance : 0n);
}
export function allocateFifo(
  amountPaise: number,
  invoices: Array<{ invoiceId: string; outstandingPaise: number }>,
) {
  let remaining = BigInt(amountPaise);
  const result: Array<{ invoiceId: string; amountPaise: number }> = [];
  for (const invoice of invoices) {
    if (remaining <= 0n) break;
    const due = BigInt(invoice.outstandingPaise);
    if (due <= 0n) continue;
    const allocated = remaining < due ? remaining : due;
    result.push({ invoiceId: invoice.invoiceId, amountPaise: Number(allocated) });
    remaining -= allocated;
  }
  return { allocations: result, advancePaise: Number(remaining) };
}

export function planPaymentAllocation(
  status: 'SUCCEEDED' | 'FAILED',
  amountPaise: number,
  invoices: Array<{ invoiceId: string; outstandingPaise: number }>,
  requested?: Array<{ invoiceId: string; amountPaise: number }>,
) {
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 1)
    throw new RangeError('Payment amount must be positive integer paise.');
  if (status === 'FAILED')
    return {
      allocations: [] as Array<{ invoiceId: string; amountPaise: number }>,
      advancePaise: 0,
    };
  if (!requested) return allocateFifo(amountPaise, invoices);
  const due = new Map(invoices.map((invoice) => [invoice.invoiceId, invoice.outstandingPaise]));
  const seen = new Set<string>();
  let allocated = 0n;
  for (const item of requested) {
    const balance = due.get(item.invoiceId);
    if (
      seen.has(item.invoiceId) ||
      !Number.isSafeInteger(item.amountPaise) ||
      item.amountPaise < 1 ||
      balance === undefined ||
      item.amountPaise > balance
    )
      throw new RangeError('Allocation is invalid or exceeds invoice balance.');
    seen.add(item.invoiceId);
    allocated += BigInt(item.amountPaise);
  }
  if (allocated > BigInt(amountPaise)) throw new RangeError('Allocations exceed payment amount.');
  return { allocations: requested, advancePaise: amountPaise - Number(allocated) };
}
export function invoicePaymentStatus(paidPaise: number, outstandingPaise: number, pending = false) {
  if (paidPaise > 0 && outstandingPaise === 0) return 'PAID';
  if (pending) return 'PAYMENT_VERIFICATION_PENDING';
  return paidPaise > 0 ? 'PARTIALLY_PAID' : 'UNPAID';
}

/** Split an existing invoice allocation, retaining Finance's stored line order.
 * The difference between cumulative shares puts any rounding paise on the last receipt.
 */
export function allocationBreakdown(invoice:{subscriptionId?:unknown;lines: readonly {lineTotalPaise:number;taxPaise?:number|null;chargeType?:string|null}[]},prior:number,amount:number){
 let left=amount,offset=Math.max(0,prior)
 let sub=0,install=0,tax=0
 for(const line of invoice.lines??[]){
 const total=line.lineTotalPaise
 if(!total)continue
 const start=Math.min(offset,total),used=Math.min(left,total-start)
 const taxAt=(v:number)=>Number(BigInt(v)*BigInt(line.taxPaise??0)/BigInt(total))
 const t=taxAt(start+used)-taxAt(start)
 if(line.chargeType==='INSTALLATION_CHARGE')install+=used-t
 else if(invoice.subscriptionId)sub+=used-t
 tax+=t;left-=used;offset-=start
 }
 return {sub,install,tax,other:amount-sub-install-tax}
}
