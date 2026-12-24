// Calls to the local backend. Only the extension's own pages and its background worker may import this.
import { getSettings } from "./store";

export class ApiError extends Error {
  constructor(
    message: string,
    /** 0 = the backend could not be reached or is not set up. */
    readonly status: number,
  ) {
    super(message);
  }
}

export async function api<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const s = await getSettings();
  if (!s.backendToken) throw new ApiError("Paste the backend token in Options first.", 0);
  const form = body instanceof FormData;
  let r: Response;
  try {
    r = await fetch(s.backendUrl.replace(/\/$/, "") + path, {
      method,
      headers: { Authorization: `Bearer ${s.backendToken}`, ...(body && !form ? { "Content-Type": "application/json" } : {}) },
      body: body ? (form ? body : JSON.stringify(body)) : undefined,
      signal,
    });
  } catch {
    throw new ApiError("Cannot reach the backend. Start it first (see README).", 0);
  }
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(typeof data?.detail === "string" ? data.detail : `Backend error ${r.status}`, r.status);
  return data as T;
}
