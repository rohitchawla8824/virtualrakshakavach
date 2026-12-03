export function printInvoice(url: string, container: HTMLElement) {
  const frame = document.createElement('iframe');
  frame.title = 'Print invoice';
  frame.style.cssText = 'position:fixed;width:1px;height:1px;border:0;opacity:0;pointer-events:none';
  frame.setAttribute('aria-hidden', 'true');
  frame.onload = () => {
    const viewer = frame.contentWindow;
    if (!viewer) return;
    viewer.addEventListener('afterprint', () => frame.remove(), { once: true });
    viewer.focus();
    viewer.print();
  };
  frame.src = url;
  container.appendChild(frame);
}
