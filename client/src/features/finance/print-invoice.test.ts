import { expect, it, vi } from 'vitest';
import { printInvoice } from './print-invoice';

it('prints the loaded invoice PDF and removes its frame after printing', () => {
  const viewer = { focus: vi.fn(), print: vi.fn(), addEventListener: vi.fn() };
  const frame = { style: {}, setAttribute: vi.fn(), remove: vi.fn(), contentWindow: viewer, onload: () => {}, src: '' };
  vi.stubGlobal('document', { createElement: () => frame });
  try {
    const appendChild = vi.fn();
    printInvoice('/api/v1/invoices/received/payment/balance/pdf', { appendChild } as unknown as HTMLElement);
    expect(frame.src).toMatch(/balance\/pdf$/);
    expect(appendChild).toHaveBeenCalledWith(frame);
    expect(viewer.print).not.toHaveBeenCalled();
    frame.onload();
    expect(viewer.print).toHaveBeenCalledOnce();
    viewer.addEventListener.mock.calls[0][1]();
    expect(frame.remove).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
