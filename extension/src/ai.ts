// Helpers for AI-drafted screening answers. Pure functions, so they are unit-tested without a browser.
import { norm, pickOption, type FieldDescriptor } from "./mapper";

const NOT_QUESTIONS = /\b(password|captcha|search|coupon|promo code|username|confirm email|confirm password)\b/;

export function cleanQuestion(label: string): string {
  return label.replace(/\s+/g, " ").replace(/\s*[*✱]\s*$/, "").replace(/\s*\(required\)\s*$/i, "").trim().slice(0, 600);
}

/** A field the mapper could not classify, whose label reads like a screening question rather than a short field name. */
export function isQuestionLike(d: FieldDescriptor): boolean {
  if (d.kind !== "text" && d.kind !== "textarea" && d.kind !== "select" && d.kind !== "radio") return false;
  if (d.inputType === "number" || d.inputType === "date" || d.inputType === "email" || d.inputType === "tel" || d.inputType === "url") return false;
  const q = cleanQuestion(d.labels[0] ?? "");
  if (q.length < 12 || NOT_QUESTIONS.test(norm(q))) return false;
  const words = norm(q).split(" ").filter(Boolean).length;
  return q.includes("?") || words >= 5;
}

/** Labels of a simple Yes/No choice, or null if this is some other kind of choice (those are left to the user). */
export function yesNoLabels(d: FieldDescriptor): string[] | null {
  if (d.kind !== "select" && d.kind !== "radio") return null;
  const labels = d.options.filter((o) => o.value !== "" && o.label.trim() && !/^(select|choose|please select|--)/i.test(o.label.trim())).map((o) => o.label.trim());
  const yes = labels.filter((l) => /^(yes|y)\b/i.test(l));
  const no = labels.filter((l) => /^(no|n)\b/i.test(l));
  return labels.length >= 2 && labels.length <= 4 && yes.length === 1 && no.length === 1 ? labels : null;
}

export function optionValueFor(d: FieldDescriptor, answer: string): string | null {
  return pickOption(d.options, answer)?.value ?? null;
}

export interface JobContext {
  title: string;
  company: string;
  description: string;
}

/** Best-effort job context from the page. Sent only to the local backend, never to the internet. */
export function jobContext(doc: Document): JobContext {
  const clean = (s: string | null | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const company = clean(doc.querySelector('meta[property="og:site_name"]')?.getAttribute("content"), 200);
  const title = clean(doc.querySelector('meta[property="og:title"]')?.getAttribute("content") || doc.title, 300);
  const blocks = Array.from(doc.querySelectorAll<HTMLElement>('main, article, [class*="description" i], [id*="description" i], [class*="posting" i]'));
  const raw = blocks.length ? blocks.map((b) => b.innerText).join("\n") : doc.body?.innerText ?? "";
  return { title, company, description: clean(raw, 6000) };
}
