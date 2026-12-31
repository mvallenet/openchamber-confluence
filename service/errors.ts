// Only these messages cross the service boundary. Server bodies can include tokens and page text.
export class Problem extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export function check(value: unknown, message = 'Invalid request.'): asserts value {
  if (!value) throw new Problem(message);
}

export function text(value: unknown, max = 500): string {
  check(typeof value === 'string' && value.trim() && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value));
  return value;
}

export function pageId(value: unknown): string {
  check(typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value));
  return value;
}
