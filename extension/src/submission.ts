// Recognising "Submit" clicks and confirmation messages. Pure functions, unit-tested.
export const NOT_SUBMIT = /\b(next|continue|back|previous|save|search|filters?|add|upload|attach|remove|delete|cancel|edit|sign ?in|log ?in|sign ?up|register|create account|with|autofill|clear|close|preview|share)\b/i;
const SUBMIT = /^(submit|apply|send|finish|complete)\b/i;

/** By wording only. Forms sent by a button with other wording are caught by the browser's own submit event. */
export function isSubmitButton(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= 60 && SUBMIT.test(t) && !NOT_SUBMIT.test(t);
}

const CONFIRMED =
  /\bthank(?:s| you) for (?:applying|submitting|your application)|\bapplication (?:has been |was |is )?(?:successfully )?(?:submitted|received|sent)\b|\b(?:received|submitted) your application\b/i;

export function saysSubmitted(pageText: string): boolean {
  return CONFIRMED.test(pageText.replace(/\s+/g, " "));
}
