export const TEMPLATE_AREA = '/masters/printables/templates';

export interface RequestFacts { method: string; url: string; pageUrl: string }

/**
 * Read-only rule for discovery. On this product Save also activates a template, so nothing that could
 * write is let through once the operator is in the template area, and template writes are blocked everywhere.
 */
export function shouldBlock({ method, url, pageUrl }: RequestFacts): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())) return false;
  const target = new URL(url);
  if (/templates?/i.test(target.pathname)) return true;
  if (!inTemplateArea(pageUrl)) return false;
  return !/\/(auth|login|refresh|refresh-token|session)(\/|$)/i.test(target.pathname);
}

export function inTemplateArea(pageUrl: string): boolean {
  return URL.canParse(pageUrl) && new URL(pageUrl).pathname.includes(TEMPLATE_AREA);
}

/** Path only, with record ids masked. Query strings are reduced to their parameter names. */
export function safeUrl(url: string): string {
  const u = new URL(url);
  const p = u.pathname.replace(/\/(\d+|[0-9a-f]{8}-[0-9a-f-]{27,}|[0-9a-f]{24,})(?=\/|$)/gi, '/:id');
  const names = [...new Set(u.searchParams.keys())];
  return `${u.origin}${p}${names.length ? `?${names.join('&')}` : ''}`;
}

/** Describes JSON by key and type. Values are never kept. */
export function shapeOf(value: unknown, depth = 0): unknown {
  if (value === null) return 'null';
  if (depth > 12) return '…';
  if (Array.isArray(value)) {
    return [...new Map(value.slice(0, 100).map((v) => { const s = shapeOf(v, depth + 1); return [JSON.stringify(s), s]; })).values()];
  }
  if (typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shapeOf(v, depth + 1)]));
  return typeof value;
}
