/** Lightweight in-memory ring buffer for admin debugging — not durable across dyno restarts. */

export type RequestLogEntry = {
  at: string;
  method: string;
  path: string;
  statusCode: number;
  durationMs: number;
  message?: string;
};

const MAX_ENTRIES = 80;
const buffer: RequestLogEntry[] = [];

export function recordRequest(entry: RequestLogEntry): void {
  buffer.push(entry);
  if (buffer.length > MAX_ENTRIES) {
    buffer.shift();
  }
}

export function recentRequestErrors(limit = 25): RequestLogEntry[] {
  return buffer
    .filter((e) => e.statusCode >= 400)
    .slice(-limit)
    .reverse();
}

export function recentRequests(limit = 25): RequestLogEntry[] {
  return buffer.slice(-limit).reverse();
}