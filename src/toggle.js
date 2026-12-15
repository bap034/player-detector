// A help panel toggled by its button (click, tap, or Enter/Space), and closed by Escape.

export function attachToggle(button, panel) {
  const set = open => {
    panel.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
  };
  button.addEventListener('click', () => set(panel.hidden));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) set(false);
  });
  set(false);
}
