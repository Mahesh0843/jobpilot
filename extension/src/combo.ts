// Searchable dropdowns (react-select and similar): <input role="combobox"> plus a listbox that only exists while open.
// We open it like a user click would, read the real options, pick one, and verify the page shows the selection.
import type { Option } from "./mapper";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const text = (e: Element | null | undefined) => (e?.textContent ?? "").replace(/\s+/g, " ").trim();

export function isCombo(el: Element): el is HTMLInputElement {
  return el instanceof HTMLInputElement && el.getAttribute("role") === "combobox";
}

export function comboBox(el: HTMLInputElement): HTMLElement {
  return el.closest<HTMLElement>('[class*="control" i]') ?? el.parentElement ?? el;
}

/** What the dropdown currently shows as selected ("" when nothing is). */
export function comboValue(el: HTMLInputElement): string {
  return text(comboBox(el).querySelector('[class*="single-value" i], [class*="singleValue" i], [class*="multi-value" i]')) || el.value.trim();
}

function click(t: HTMLElement): void {
  const init = { bubbles: true, cancelable: true, composed: true, button: 0 };
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    t.dispatchEvent(type.startsWith("pointer") ? new PointerEvent(type, init) : new MouseEvent(type, init));
  }
}

function listed(el: HTMLInputElement): HTMLElement[] {
  // Only this dropdown's own listbox: other widgets (phone country pickers) keep hundreds of options in the page.
  const id = el.getAttribute("aria-controls") || el.getAttribute("aria-owns");
  const box = id ? document.getElementById(id) : null;
  return box ? Array.from(box.querySelectorAll<HTMLElement>('[role="option"]')) : [];
}

const isOpen = (el: HTMLInputElement) => el.getAttribute("aria-expanded") === "true";

async function until(ok: () => boolean, ms: number): Promise<boolean> {
  // By the clock: background tabs stretch every pause to a second.
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (ok()) return true;
    await sleep(40);
  }
  return ok();
}

async function open(el: HTMLInputElement): Promise<boolean> {
  if (!isOpen(el)) click(comboBox(el));
  return until(() => isOpen(el), 600);
}

async function close(el: HTMLInputElement): Promise<void> {
  if (isOpen(el)) el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  el.blur();
  await sleep(30);
}

function type(el: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Read the options. `query` is for dropdowns that only list results after typing (city search). */
export async function comboOptions(el: HTMLInputElement, query = ""): Promise<Option[]> {
  if (!(await open(el))) return [];
  if (query) type(el, query);
  await until(() => listed(el).length > 0, query ? 3000 : 600);
  const out = listed(el).map((o) => ({ value: text(o), label: text(o) }));
  if (query) type(el, "");
  await close(el);
  return out;
}

/** Select the option with exactly this text. True only if the page then shows it as selected. */
export async function comboSelect(el: HTMLInputElement, value: string, query = ""): Promise<boolean> {
  const squash = (s: string) => s.replace(/\s+/g, "").toLowerCase();
  // Once selected, "India +91" may be shown as "India", "India+91" or only "+91". Compare without spaces.
  const matches = (shown: string) => shown !== "" && (squash(value).startsWith(shown) || squash(value).endsWith(shown) || shown.startsWith(squash(value)));
  const before = squash(comboValue(el));
  if (matches(before)) return true; // already selected (Re-run)
  if (!(await open(el))) return false;
  if (query) type(el, query);
  const find = () => listed(el).find((o) => text(o) === value);
  await until(() => !!find(), query ? 3000 : 600);
  const target = find();
  if (target) click(target);
  const shows = () => !isOpen(el) && squash(comboValue(el)) !== before && matches(squash(comboValue(el)));
  const ok = !!target && (await until(shows, 800));
  if (!ok && query) type(el, "");
  await close(el);
  return ok;
}
