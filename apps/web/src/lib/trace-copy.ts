export async function copyTraceText(value: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const input = document.createElement('textarea');
  input.value = value;
  input.style.position = 'fixed';
  input.style.opacity = '0';
  input.readOnly = true;
  document.body.append(input);
  const previous = document.activeElement;
  try {
    input.select();
    if (!document.execCommand('copy')) throw new Error('Clipboard copy failed');
  } finally {
    input.remove();
    if (previous instanceof HTMLElement) previous.focus();
  }
}
