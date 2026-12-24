// DOM side: turn form controls into FieldDescriptors, and fill/annotate them.
import type { FieldDescriptor, FieldKind, Option, Tone } from "./mapper";
import { comboBox, comboSelect, comboValue, isCombo } from "./combo";
import type { ResumeFile } from "./profile";

export interface Item {
  desc: FieldDescriptor;
  els: HTMLElement[];
  /** Set for searchable dropdowns: options are read on demand, see combo.ts. */
  combo?: { query: string };
}

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const SKIP_INPUT_TYPES = new Set(["hidden", "submit", "button", "reset", "image", "password", "search", "range", "color"]);
const FIELD_SELECTOR = "input, textarea, select";

function clean(s: string | null | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").replace(/\s*\*\s*$/, "").trim();
}

function textOf(n: Element | null): string {
  return clean(n?.textContent);
}

/** Text of a label element, without the text of the control(s) inside it. */
function textWithout(label: Element, control: Element): string {
  const c = label.cloneNode(true) as Element;
  c.querySelectorAll("input, select, textarea, option").forEach((x) => x.remove());
  void control;
  return clean(c.textContent);
}

function isVisible(el: HTMLElement): boolean {
  const t = (el as HTMLInputElement).type;
  if (t === "radio" || t === "checkbox") {
    const cs = getComputedStyle(el);
    return cs.display !== "none" && cs.visibility !== "hidden" && (el.offsetParent !== null || cs.position === "fixed");
  }
  const cs = getComputedStyle(el);
  if (cs.display === "none" || cs.visibility === "hidden") return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 || r.height > 0;
}

function ancestorHidden(el: HTMLElement): boolean {
  for (let n: HTMLElement | null = el; n; n = n.parentElement) {
    if (getComputedStyle(n).display === "none") return true;
  }
  return false;
}

function labelsFor(el: Control): string[] {
  const out: string[] = [];
  const by = el.getAttribute("aria-labelledby");
  if (by) {
    for (const id of by.split(/\s+/)) {
      const t = textOf(document.getElementById(id));
      if (t) out.push(t);
    }
  }
  const aria = clean(el.getAttribute("aria-label"));
  if (aria) out.push(aria);
  if (el.id) {
    document.querySelectorAll(`label[for="${CSS.escape(el.id)}"]`).forEach((l) => {
      const t = textWithout(l, el);
      if (t) out.push(t);
    });
  }
  const wrap = el.closest("label");
  if (wrap) {
    const t = textWithout(wrap, el);
    if (t) out.push(t);
  }
  return out;
}

const LABEL_LIKE = 'label, legend, [class*="label" i], [class*="title" i], [class*="question" i], h1, h2, h3, h4, h5, h6';

/** Nearest pure-text label-ish element in a few ancestor containers. */
function nearbyLabels(el: HTMLElement): string[] {
  let node: HTMLElement | null = el.parentElement;
  for (let depth = 0; node && depth < 5; depth++, node = node.parentElement) {
    for (const cand of Array.from(node.querySelectorAll(LABEL_LIKE))) {
      if (cand.contains(el) || cand.querySelector(FIELD_SELECTOR)) continue;
      const t = textOf(cand);
      if (t.length >= 2 && t.length <= 200) return [t];
    }
  }
  return [];
}

function groupLabels(first: HTMLElement): string[] {
  const out: string[] = [];
  const grp = first.closest('fieldset, [role="radiogroup"], [role="group"]');
  if (grp) {
    const legend = grp.querySelector("legend");
    if (legend) out.push(textOf(legend));
    const aria = clean(grp.getAttribute("aria-label"));
    if (aria) out.push(aria);
    const by = grp.getAttribute("aria-labelledby");
    if (by) for (const id of by.split(/\s+/)) out.push(textOf(document.getElementById(id)));
  }
  if (!out.filter(Boolean).length) out.push(...nearbyLabels(first));
  return out.filter(Boolean);
}

function optionLabel(el: HTMLInputElement): string {
  const own = labelsFor(el);
  if (own.length) return own[own.length - 1];
  const sib = clean(el.nextSibling?.textContent);
  return sib || el.value;
}

function kindOf(el: Control): FieldKind {
  if (el instanceof HTMLTextAreaElement) return "textarea";
  if (el instanceof HTMLSelectElement) return "select";
  if (el.type === "radio") return "radio";
  if (el.type === "checkbox") return "checkbox";
  if (el.type === "file") return "file";
  if (isCombo(el)) return "select";
  return "text";
}

export function collect(root: ParentNode = document): Item[] {
  const items: Item[] = [];
  const groups = new Map<string, Item>();

  for (const el of Array.from(root.querySelectorAll<Control>(FIELD_SELECTOR))) {
    if (el.closest("[data-jobpilot-ui]")) continue;
    const type = (el as HTMLInputElement).type?.toLowerCase() ?? "";
    if (el instanceof HTMLInputElement && SKIP_INPUT_TYPES.has(type)) continue;
    if (el.disabled || (el as HTMLInputElement).readOnly) continue;
    // Helper inputs that widgets hide from people (react-select's "required" shim)
    if (el.getAttribute("aria-hidden") === "true" && type !== "file") continue;
    const kind = kindOf(el);
    if (kind === "file") {
      if (ancestorHidden(el.parentElement ?? el)) continue;
    } else if (!isVisible(el)) continue;

    const base = {
      inputType: type,
      name: el.getAttribute("name") ?? "",
      htmlId: el.id ?? "",
      autocomplete: el.getAttribute("autocomplete") ?? "",
      placeholder: (el as HTMLInputElement).placeholder ?? "",
      required: el.required || el.getAttribute("aria-required") === "true",
    };

    if (kind === "radio" || kind === "checkbox") {
      const input = el as HTMLInputElement;
      const gkey = input.name ? `${kind}:${input.form ? "f" : "n"}:${input.name}` : "";
      const existing = gkey ? groups.get(gkey) : undefined;
      const opt: Option = { value: input.value, label: optionLabel(input) };
      if (existing) {
        existing.els.push(el);
        existing.desc.options.push(opt);
        existing.desc.required ||= base.required;
        continue;
      }
      const labels = kind === "radio" || gkey ? groupLabels(input) : labelsFor(el);
      const single = !gkey;
      const item: Item = {
        desc: { ...base, kind, labels: single ? [...labelsFor(el), ...labels] : labels, options: [opt] },
        els: [el],
      };
      if (gkey) groups.set(gkey, item);
      items.push(item);
      continue;
    }

    const labels = labelsFor(el);
    if (!labels.length) labels.push(...nearbyLabels(el));
    const options: Option[] =
      el instanceof HTMLSelectElement
        ? Array.from(el.options).map((o) => ({ value: o.value, label: clean(o.textContent) }))
        : [];
    items.push({ desc: { ...base, kind, labels, options }, els: [el], ...(isCombo(el) ? { combo: { query: "" } } : {}) });
  }

  // A checkbox group with several boxes is a multi-select question: treat as checkbox (never filled).
  return items;
}

// ---------------------------------------------------------------------------------------------
// Filling
// ---------------------------------------------------------------------------------------------

function fire(el: HTMLElement, types: string[]): void {
  for (const t of types) el.dispatchEvent(new Event(t, { bubbles: true }));
}

function setNative(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
}

/** True if the user (or the page) already put something here. We never overwrite that. */
export function isFilledByOthers(item: Item): boolean {
  const el = item.els[0];
  if (el.dataset.jpFilled === "1") return false;
  if (item.combo) return comboValue(el as HTMLInputElement) !== "";
  switch (item.desc.kind) {
    case "select":
      return (el as HTMLSelectElement).selectedIndex > 0 && (el as HTMLSelectElement).value !== "";
    case "radio":
    case "checkbox":
      return item.els.some((e) => (e as HTMLInputElement).checked);
    case "file":
      return ((el as HTMLInputElement).files?.length ?? 0) > 0;
    default:
      return (el as HTMLInputElement).value.trim() !== "";
  }
}

function b64ToFile(r: ResumeFile): File {
  const bin = atob(r.b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], r.name, { type: r.type || "application/pdf" });
}

/** Writes the value into the page. Never submits anything. */
export async function applyValue(item: Item, value: string, resume: ResumeFile | null): Promise<boolean> {
  const el = item.els[0];
  if (item.combo) {
    const ok = await comboSelect(el as HTMLInputElement, value, item.combo.query);
    if (ok) el.dataset.jpFilled = "1";
    return ok;
  }
  switch (item.desc.kind) {
    case "text":
    case "textarea": {
      const c = el as HTMLInputElement | HTMLTextAreaElement;
      c.focus({ preventScroll: true });
      setNative(c, value);
      fire(c, ["input", "change", "blur"]);
      break;
    }
    case "select": {
      const s = el as HTMLSelectElement;
      setNative(s, value);
      fire(s, ["input", "change"]);
      break;
    }
    case "radio": {
      const target = item.els.find((e) => (e as HTMLInputElement).value === value) as HTMLInputElement | undefined;
      if (!target) return false;
      target.click();
      break;
    }
    case "file": {
      if (!resume) return false;
      const dt = new DataTransfer();
      dt.items.add(b64ToFile(resume));
      (el as HTMLInputElement).files = dt.files;
      fire(el, ["input", "change"]);
      break;
    }
    default:
      return false;
  }
  el.dataset.jpFilled = "1";
  return true;
}

const COLORS: Record<Exclude<Tone, "none">, string> = {
  green: "#16a34a",
  amber: "#d97706",
  red: "#dc2626",
};

export function mark(item: Item, tone: Tone, reason: string | undefined): void {
  if (tone === "none") return;
  for (const el of item.els) {
    el.dataset.jpTone = tone;
    const box = item.combo ? comboBox(el as HTMLInputElement) : el;
    box.dataset.jpTone = tone;
    box.style.outline = `2px solid ${COLORS[tone]}`;
    box.style.outlineOffset = "2px";
    if (reason) box.title = `JobPilot: ${reason}`;
  }
}

export function labelOf(item: Item): string {
  return item.desc.labels[0] || item.desc.name || item.desc.htmlId || "(unlabelled field)";
}

/** What this field holds right now, as a person would read it. "" when empty. */
export function currentValue(item: Item): string {
  const el = item.els[0];
  switch (item.desc.kind) {
    case "select":
      if (item.combo) return comboValue(el as HTMLInputElement);
      return (el as HTMLSelectElement).value ? clean((el as HTMLSelectElement).selectedOptions[0]?.textContent) : "";
    case "radio":
    case "checkbox":
      return item.els.flatMap((e, i) => ((e as HTMLInputElement).checked ? [item.desc.options[i]?.label || "Yes"] : [])).join("; ");
    case "file":
      return Array.from((el as HTMLInputElement).files ?? []).map((f) => f.name).join("; ");
    default:
      return (el as HTMLInputElement).value.trim();
  }
}
