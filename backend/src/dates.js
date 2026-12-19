// Dates: stored in UTC (timestamptz), shown and filtered in India Standard Time.
// Display: DD/MM/YYYY and hh:mm AM/PM (IST).
export const TZ = 'Asia/Kolkata';
const IST_OFFSET_MS = 330 * 60000;

const dateFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: true });

/** 'YYYY-MM-DD' for a date-only value, or a timestamp converted to IST. */
export function istDay(v = new Date()) {
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = v instanceof Date ? v : new Date(v);
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** DD/MM/YYYY */
export function fmtDate(v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) { const [y, m, d] = v.split('-'); return `${d}/${m}/${y}`; }
  return dateFmt.format(v instanceof Date ? v : new Date(v));
}

/** DD/MM/YYYY hh:mm AM/PM */
export function fmtDateTime(v) {
  if (!v) return '';
  const d = v instanceof Date ? v : new Date(v);
  return `${dateFmt.format(d)} ${timeFmt.format(d)}`;
}

const addDays = (day, n) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export const RANGES = ['today', 'yesterday', 'last7', 'last15', 'last30', 'this_week', 'last_week', 'this_month', 'last_month', 'this_year', 'custom'];

/**
 * Resolves a preset or a custom range to inclusive IST dates { from, to }.
 * Weeks run Monday to Sunday. Returns null when no date filter applies.
 */
export function resolveRange(range, from, to, now = new Date()) {
  const today = istDay(now);
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
  const [y, m] = today.split('-').map(Number);
  const monthStart = `${today.slice(0, 7)}-01`;
  switch (range) {
    case 'today': return { from: today, to: today };
    case 'yesterday': return { from: addDays(today, -1), to: addDays(today, -1) };
    case 'last7': return { from: addDays(today, -6), to: today };
    case 'last15': return { from: addDays(today, -14), to: today };
    case 'last30': return { from: addDays(today, -29), to: today };
    case 'this_week': return { from: addDays(today, -dow), to: addDays(today, 6 - dow) };
    case 'last_week': return { from: addDays(today, -dow - 7), to: addDays(today, -dow - 1) };
    case 'this_month': return { from: monthStart, to: addDays(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`, -1) };
    case 'last_month': {
      const pm = m === 1 ? 12 : m - 1;
      const py = m === 1 ? y - 1 : y;
      return { from: `${py}-${String(pm).padStart(2, '0')}-01`, to: addDays(monthStart, -1) };
    }
    case 'this_year': return { from: `${y}-01-01`, to: `${y}-12-31` };
    case 'custom': {
      const ok = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
      if (!ok(from) && !ok(to)) return null;
      const f = ok(from) ? from : '2000-01-01';
      const t = ok(to) ? to : '2100-12-31';
      return f <= t ? { from: f, to: t } : { from: t, to: f };
    }
    default: return null;
  }
}

/**
 * SQL for "column falls within these IST dates". Timestamp columns are compared
 * against IST midnight boundaries so an index on the column can be used.
 */
export function dateWhere(column, kind, r, params) {
  params.push(r.from, r.to);
  const a = `$${params.length - 1}`;
  const b = `$${params.length}`;
  if (kind === 'date') return `${column} between ${a}::date and ${b}::date`;
  return `${column} >= (${a}::date)::timestamp at time zone '${TZ}' and ${column} < (${b}::date + 1)::timestamp at time zone '${TZ}'`;
}

export { addDays };
