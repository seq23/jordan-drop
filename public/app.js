// Copy buttons only. Everything else on the site works as plain links and forms.
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  const el = document.getElementById(b.dataset.copy);
  if (!el) return;
  const text = 'value' in el ? el.value : el.textContent;
  const label = b.dataset.label || b.textContent;
  b.dataset.label = label;
  try {
    await navigator.clipboard.writeText(text);
    b.textContent = 'Copied';
  } catch {
    b.textContent = 'Press and hold the text to copy';
  }
  setTimeout(() => { b.textContent = label; }, 2500);
});
