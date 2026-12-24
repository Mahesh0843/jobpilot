/** Build elements with textContent only: job ads and form labels are untrusted text and must never become HTML. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "", ...kids: Node[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  e.append(...kids);
  return e;
}
