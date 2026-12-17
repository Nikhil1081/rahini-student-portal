// Small request helpers shared by the routes.
export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
export const bad = (res, error, status = 400) => res.status(status).json({ error });
export const meta = (req) => ({ ip: req.ip, userAgent: req.get('user-agent') || '' });

export const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
export const MOBILE_RE = /^\+?\d{10,13}$/;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);

/** Server-side pagination: page (1-based), pageSize (max 100), whitelisted sort. */
export function pageParams(req, sortable, defaultSort) {
  const page = Math.max(1, Math.min(100000, parseInt(req.query.page, 10) || 1));
  const pageSize = Math.max(1, Math.min(100, parseInt(req.query.pageSize, 10) || 25));
  const sortKey = Object.prototype.hasOwnProperty.call(sortable, req.query.sort) ? req.query.sort : defaultSort;
  const dir = String(req.query.dir).toLowerCase() === 'asc' ? 'asc' : 'desc';
  return { page, pageSize, offset: (page - 1) * pageSize, orderBy: `${sortable[sortKey]} ${dir} nulls last`, sort: sortKey, dir };
}

/** Prefix-escape a search term for ILIKE. */
export const likeTerm = (q) => `%${String(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
