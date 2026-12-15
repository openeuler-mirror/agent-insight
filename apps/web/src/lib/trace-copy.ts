export async function copyTraceText(value: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // Clipboard access can be denied even on a secure origin.
    }
  }
  const previous = document.activeElement;
  const container = previous?.closest('dialog, [role="dialog"], [role="alertdialog"]') ?? document.body;
  const input = document.createElement('textarea');
  input.value = value;
  input.style.position = 'fixed';
  input.style.top = '0';
  input.style.left = '0';
  input.style.opacity = '0';
  input.readOnly = true;
  container.append(input);
  try {
    input.focus({ preventScroll: true });
    input.select();
    if (!document.execCommand('copy')) throw new Error('Clipboard copy failed');
  } finally {
    input.remove();
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
  }
}
