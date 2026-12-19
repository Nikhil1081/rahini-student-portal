// Shared pieces for the college management screens (super administrator and
// college owner): IST dates, the Real/Demo/All switch with its Demo Mode
// banner, the date filter with a calendar, simple charts, and a server-paged
// table. Nothing here decides access: the server checks every request.
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Modal, Platform, Pressable, ScrollView, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';
import { api } from '../../api';
import { Msg, Skeleton, colors } from '../../ui';

/* ------------------------------ Dates (IST) ------------------------------ */
const IST = 330 * 60000;
const pad = (n) => String(n).padStart(2, '0');
const istParts = (v) => { const d = new Date(new Date(v).getTime() + IST); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() }; };
/** DD/MM/YYYY (date-only values are shown as stored). */
export function fmtDate(v) {
  if (!v) return '—';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) { const [y, m, d] = v.split('-'); return `${d}/${m}/${y}`; }
  const p = istParts(v);
  return `${pad(p.d)}/${pad(p.m)}/${p.y}`;
}
/** DD/MM/YYYY hh:mm AM/PM, India Standard Time. */
export function fmtDateTime(v) {
  if (!v) return '—';
  const p = istParts(v);
  const h12 = p.h % 12 || 12;
  return `${pad(p.d)}/${pad(p.m)}/${p.y} ${pad(h12)}:${pad(p.mi)} ${p.h < 12 ? 'AM' : 'PM'}`;
}
export const todayIst = () => { const p = istParts(Date.now()); return `${p.y}-${pad(p.m)}-${pad(p.d)}`; };

/* ------------------------------ Small controls ------------------------------ */
export const Chip = memo(function Chip({ label, active, onPress, tone }) {
  const c = tone === 'bad' ? colors.bad : tone === 'good' ? colors.good : colors.brand;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: active }} hitSlop={4}
      style={{ borderWidth: 1, borderColor: active ? c : '#8AA4A1', backgroundColor: active ? c : '#FFF', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 }}>
      <Text style={{ color: active ? '#FFF' : colors.text, fontWeight: '600', fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
});

export const SmallButton = memo(function SmallButton({ title, onPress, tone = 'brand', disabled }) {
  const c = tone === 'bad' ? colors.bad : tone === 'good' ? colors.good : colors.brand;
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" hitSlop={4}
      style={{ borderWidth: 1, borderColor: c, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5, marginBottom: 4, marginRight: 4, alignSelf: 'flex-start', opacity: disabled ? 0.5 : 1 }}>
      <Text style={{ color: c, fontSize: 12, fontWeight: '700' }}>{title}</Text>
    </Pressable>
  );
});

export function ChipRow({ label, children }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8, alignItems: 'center' }}>
      {label ? <Text style={{ color: colors.muted, fontSize: 13, marginRight: 2 }}>{label}:</Text> : null}
      {children}
    </View>
  );
}

export async function copy(text) {
  await Clipboard.setStringAsync(String(text || ''));
}

export async function openLink(url) {
  if (Platform.OS === 'web') window.open(url, '_blank', 'noopener');
  else await Linking.openURL(url);
}

/* ------------------------------ Data scope ------------------------------ */
const SCOPES = [{ value: 'real', label: 'Real data' }, { value: 'demo', label: 'Demo data' }, { value: 'all', label: 'All data' }];
export function ScopeSwitch({ value, onChange }) {
  return (
    <View>
      <ChipRow label="Data">{SCOPES.map((s) => <Chip key={s.value} label={s.label} active={value === s.value} onPress={() => onChange(s.value)} />)}</ChipRow>
      {value !== 'real' ? <DemoBanner /> : null}
    </View>
  );
}
export function DemoBanner() {
  return (
    <View accessibilityRole="alert" style={{ backgroundColor: '#FFF4E5', borderColor: '#F5B971', borderWidth: 1, borderRadius: 10, padding: 10, marginBottom: 10 }}>
      <Text style={{ color: '#7A3E00', fontWeight: '700' }}>DEMO MODE: demonstration records are included. Not for official use.</Text>
    </View>
  );
}

/* ------------------------------ Calendar ------------------------------ */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function monthGrid(y, m) {
  const first = new Date(Date.UTC(y, m - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7; // Monday first
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => `${y}-${pad(m)}-${pad(i + 1)}`)];
}

/** Calendar for one date or a range. Opens on today's month with today marked. */
export function CalendarModal({ visible, onClose, onPick, range = false, initial }) {
  const today = todayIst();
  const start = initial?.from || initial || today;
  const [ym, setYm] = useState([Number(start.slice(0, 4)), Number(start.slice(5, 7))]);
  const [from, setFrom] = useState(range ? initial?.from || null : null);
  const [to, setTo] = useState(range ? initial?.to || null : null);
  useEffect(() => { if (visible) { const s = initial?.from || initial || today; setYm([Number(s.slice(0, 4)), Number(s.slice(5, 7))]); setFrom(range ? initial?.from || null : null); setTo(range ? initial?.to || null : null); } }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const [y, m] = ym;
  const cells = monthGrid(y, m);
  const step = (d) => { let mm = m + d; let yy = y; if (mm < 1) { mm = 12; yy -= 1; } if (mm > 12) { mm = 1; yy += 1; } setYm([yy, mm]); };
  function tap(day) {
    if (!range) { onPick(day); onClose(); return; }
    if (!from || (from && to)) { setFrom(day); setTo(null); return; }
    if (day < from) { setTo(from); setFrom(day); } else setTo(day);
  }
  const inRange = (d) => range && from && to && d >= from && d <= to;
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable onPress={onClose} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'center', padding: 20 }}>
        <Pressable onPress={() => {}} style={{ backgroundColor: '#FFF', borderRadius: 16, padding: 16, maxWidth: 420, width: '100%', alignSelf: 'center' }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <SmallButton title="‹" onPress={() => step(-1)} />
            <Text style={{ fontWeight: '700', color: colors.brandInk, fontSize: 16 }}>{MONTHS[m - 1]} {y}</Text>
            <SmallButton title="›" onPress={() => step(1)} />
          </View>
          <View style={{ flexDirection: 'row' }}>
            {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => <Text key={d} style={{ width: '14.28%', textAlign: 'center', color: colors.muted, fontSize: 12 }}>{d}</Text>)}
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
            {cells.map((d, i) => {
              if (!d) return <View key={`b${i}`} style={{ width: '14.28%', height: 38 }} />;
              const sel = d === from || d === to || (!range && d === initial);
              return (
                <Pressable key={d} onPress={() => tap(d)} accessibilityLabel={fmtDate(d)} style={{ width: '14.28%', height: 38, alignItems: 'center', justifyContent: 'center' }}>
                  <View style={{ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: sel ? colors.brand : inRange(d) ? colors.soft : 'transparent', borderWidth: d === today ? 1 : 0, borderColor: colors.accent }}>
                    <Text style={{ color: sel ? '#FFF' : colors.text, fontWeight: d === today ? '700' : '400' }}>{Number(d.slice(8))}</Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
          <Text style={{ color: colors.muted, marginTop: 6 }}>{range ? (from ? `${fmtDate(from)} → ${to ? fmtDate(to) : 'choose end date'}` : 'Choose the start date') : 'Choose a date'}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 10 }}>
            <SmallButton title="Today" onPress={() => { setYm([Number(today.slice(0, 4)), Number(today.slice(5, 7))]); tap(today); }} />
            {range ? <SmallButton title="Apply" tone="good" disabled={!from} onPress={() => { onPick({ from, to: to || from }); onClose(); }} /> : null}
            <SmallButton title="Cancel" tone="bad" onPress={onClose} />
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/* ------------------------------ Date filter ------------------------------ */
export const RANGE_OPTIONS = [
  ['today', 'Today'], ['yesterday', 'Yesterday'], ['last7', 'Last 7 days'], ['last15', 'Last 15 days'], ['last30', 'Last 30 days'],
  ['this_week', 'This week'], ['last_week', 'Last week'], ['this_month', 'This month'], ['last_month', 'Last month'], ['this_year', 'This year']
];

/** value: { range, from, to, dateField } */
export function DateFilter({ value, onChange, fields, customOnly = false }) {
  const [open, setOpen] = useState(false);
  const set = (patch) => onChange({ ...value, ...patch });
  return (
    <View>
      {fields?.length > 1 ? (
        <ChipRow label="Date of">{fields.map(([k, l]) => <Chip key={k} label={l} active={(value.dateField || fields[0][0]) === k} onPress={() => set({ dateField: k })} />)}</ChipRow>
      ) : null}
      <ChipRow label="When">
        {customOnly ? null : <Chip label="Any time" active={!value.range} onPress={() => set({ range: '', from: '', to: '' })} />}
        {customOnly ? null : RANGE_OPTIONS.map(([k, l]) => <Chip key={k} label={l} active={value.range === k} onPress={() => set({ range: k, from: '', to: '' })} />)}
        <Chip label={value.range === 'custom' ? `${fmtDate(value.from)} – ${fmtDate(value.to)}` : 'Custom range…'} active={value.range === 'custom'} onPress={() => setOpen(true)} />
        {value.range ? <Chip label="Clear dates ✕" active={false} tone="bad" onPress={() => set({ range: '', from: '', to: '' })} /> : null}
      </ChipRow>
      <CalendarModal visible={open} range initial={value.range === 'custom' ? { from: value.from, to: value.to } : { from: todayIst(), to: todayIst() }}
        onClose={() => setOpen(false)} onPick={(r) => set({ range: 'custom', from: r.from, to: r.to })} />
    </View>
  );
}

/* ------------------------------ Charts (no libraries) ------------------------------ */
export function StatCard({ label, value, tone, hint, onPress }) {
  const { width } = useWindowDimensions();
  const cols = width >= 1000 ? 4 : width >= 700 ? 3 : 2;
  const w = Math.floor((Math.min(width, 1180) - 40 - (cols - 1) * 10) / cols);
  const c = tone === 'bad' ? colors.bad : tone === 'good' ? colors.good : tone === 'accent' ? colors.accent : colors.brandInk;
  const Body = (
    <View style={{ backgroundColor: '#FFF', borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 12, minHeight: 78 }}>
      <Text style={{ color: c, fontSize: 24, fontWeight: '800' }}>{value}</Text>
      <Text style={{ color: colors.muted, fontSize: 13, marginTop: 2 }}>{label}</Text>
      {hint ? <Text style={{ color: colors.muted, fontSize: 11, marginTop: 2 }}>{hint}</Text> : null}
    </View>
  );
  return <View style={{ width: w, marginBottom: 10 }}>{onPress ? <Pressable onPress={onPress} accessibilityRole="button">{Body}</Pressable> : Body}</View>;
}

/** Horizontal bars: rows of { label, value, second? }. */
export function BarList({ rows, color = colors.brand, secondColor = colors.brandInk, format = (v) => String(v) }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <Text style={{ color: colors.muted }}>No data for this selection.</Text>;
  return (
    <View>
      {rows.map((r) => (
        <View key={r.label} style={{ marginBottom: 8 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ color: colors.text, fontSize: 13, flex: 1 }} numberOfLines={1}>{r.label}</Text>
            <Text style={{ color: colors.muted, fontSize: 13 }}>{r.second !== undefined ? `${r.second} / ${r.value}` : format(r.value)}</Text>
          </View>
          <View style={{ height: 10, backgroundColor: '#EEF3F2', borderRadius: 5, overflow: 'hidden', marginTop: 3 }}>
            <View style={{ width: `${(r.value / max) * 100}%`, height: 10, backgroundColor: color }} />
            {r.second !== undefined ? <View style={{ position: 'absolute', width: `${(r.second / max) * 100}%`, height: 10, backgroundColor: secondColor }} /> : null}
          </View>
        </View>
      ))}
    </View>
  );
}

/** Vertical columns for a time series: points of { label, value }. */
export function Columns({ points, height = 120, color = colors.brand }) {
  const max = Math.max(1, ...points.map((p) => p.value));
  return (
    <View>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', height, gap: 2 }}>
        {points.map((p) => (
          <View key={p.label} style={{ flex: 1, alignItems: 'center', justifyContent: 'flex-end', height }} accessibilityLabel={`${p.label}: ${p.value}`}>
            <View style={{ width: '100%', height: Math.max(p.value ? 3 : 0, (p.value / max) * (height - 4)), backgroundColor: color, borderTopLeftRadius: 3, borderTopRightRadius: 3 }} />
          </View>
        ))}
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 }}>
        <Text style={{ color: colors.muted, fontSize: 11 }}>{points[0]?.label}</Text>
        <Text style={{ color: colors.muted, fontSize: 11 }}>max {max}</Text>
        <Text style={{ color: colors.muted, fontSize: 11 }}>{points[points.length - 1]?.label}</Text>
      </View>
    </View>
  );
}

/* ------------------------------ Server-paged table ------------------------------ */
const Cell = memo(function Cell({ width, children, bold, color }) {
  return <Text selectable numberOfLines={3} style={{ width, padding: 8, color: color || colors.text, fontSize: 13, fontWeight: bold ? '700' : '400' }}>{children}</Text>;
});

/**
 * Search, filters, date filter, data scope, sort, page size, export of the
 * filtered rows, reset. Only the current page is fetched.
 */
export function DataTable({ endpoint, exportTable, columns, filters = [], sorts = [], dateFields, fixed = {}, initial = {}, actions, reloadKey, rowStyle, emptyText = 'No records match these filters.' }) {
  const [q, setQ] = useState(initial.q || '');
  const [debounced, setDebounced] = useState(initial.q || '');
  const [scope, setScope] = useState(initial.data || 'real');
  const [active, setActive] = useState(initial.filters || {});
  const [dates, setDates] = useState({ range: initial.range || '', from: '', to: '', dateField: initial.dateField || dateFields?.[0]?.[0] || '' });
  const [sort, setSort] = useState(initial.sort || sorts[0]?.value || '');
  const [dir, setDir] = useState(initial.dir || 'desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState(false);
  const seq = useRef(0);

  useEffect(() => { const t = setTimeout(() => { setDebounced(q.trim()); setPage(1); }, 400); return () => clearTimeout(t); }, [q]);
  const activeCount = Object.keys(active).length + (dates.range ? 1 : 0);
  const params = useMemo(() => {
    const p = { ...fixed, ...active, data: scope };
    if (debounced) p.q = debounced;
    if (sort) { p.sort = sort; p.dir = dir; }
    if (dates.range) { p.range = dates.range; if (dates.dateField) p.dateField = dates.dateField; if (dates.range === 'custom') { p.from = dates.from; p.to = dates.to; } }
    return p;
  }, [fixed, active, scope, debounced, sort, dir, dates]);
  const qs = new URLSearchParams({ ...params, page: String(page), pageSize: String(pageSize) }).toString();

  const load = useCallback(async () => {
    const my = ++seq.current;
    try { const d = await api('GET', `${endpoint}?${qs}`); if (my === seq.current) { setData(d); setErr(''); } } catch (e) { if (my === seq.current) setErr(e.message); }
  }, [endpoint, qs]);
  useEffect(() => { load(); }, [load, reloadKey]);
  useFocusEffect(useCallback(() => { const t = setInterval(load, 30000); return () => clearInterval(t); }, [load]));

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const totalWidth = columns.reduce((a, c) => a + c.width, 0) + (actions ? actions.width : 0);
  const reset = () => { setQ(''); setActive({}); setDates({ range: '', from: '', to: '', dateField: dateFields?.[0]?.[0] || '' }); setSort(sorts[0]?.value || ''); setDir('desc'); setPage(1); };

  async function doExport(format) {
    setBusy(format);
    try { const { url } = await api('POST', '/staff/export-link', { table: exportTable, format, filters: params }); await openLink(url); } catch (e) { setErr(e.message); } finally { setBusy(''); }
  }

  return (
    <View>
      <ScopeSwitch value={scope} onChange={(s) => { setScope(s); setPage(1); }} />
      <TextInput value={q} onChangeText={setQ} placeholder="Search name, email, phone, student ID or referral code" placeholderTextColor={colors.muted}
        autoCapitalize="none" style={{ backgroundColor: '#FFF', borderWidth: 1, borderColor: '#8AA4A1', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 10, color: colors.text }} />
      <ChipRow>
        <Chip label={`${open ? '▴' : '▾'} Filters and sorting${activeCount ? ` (${activeCount} active)` : ''}`} active={open || activeCount > 0} onPress={() => setOpen(!open)} />
        {activeCount || debounced ? <Chip label="Reset all filters" active={false} tone="bad" onPress={reset} /> : null}
      </ChipRow>
      {open ? (<>
      {dateFields ? <DateFilter value={dates} fields={dateFields} onChange={(v) => { setDates(v); setPage(1); }} /> : null}
      {filters.map((f) => (
        <ChipRow key={f.key} label={f.label}>
          <Chip label="All" active={!active[f.key]} onPress={() => { setActive((a) => { const n = { ...a }; delete n[f.key]; return n; }); setPage(1); }} />
          {f.options.map((o) => <Chip key={o.value} label={o.label} active={active[f.key] === o.value} onPress={() => { setActive((a) => ({ ...a, [f.key]: o.value })); setPage(1); }} />)}
        </ChipRow>
      ))}
      {sorts.length ? (
        <ChipRow label="Sort">
          {sorts.map((s) => <Chip key={s.value} label={s.label} active={sort === s.value} onPress={() => { setSort(s.value); setPage(1); }} />)}
          <Chip label={dir === 'desc' ? '↓ Descending' : '↑ Ascending'} active onPress={() => setDir(dir === 'desc' ? 'asc' : 'desc')} />
        </ChipRow>
      ) : null}
      <ChipRow label="Rows per page">
        {[10, 25, 50, 100].map((n) => <Chip key={n} label={String(n)} active={pageSize === n} onPress={() => { setPageSize(n); setPage(1); }} />)}
      </ChipRow>
      </>) : null}
      <Msg type="err">{err}</Msg>
      {data === null ? <Skeleton lines={6} /> : (
        <ScrollView horizontal style={{ marginBottom: 10 }}>
          <View style={{ width: totalWidth, borderWidth: 1, borderColor: colors.line, borderRadius: 10, backgroundColor: '#FFF', overflow: 'hidden' }}>
            <View style={{ flexDirection: 'row', backgroundColor: colors.soft }}>
              {columns.map((c) => <Cell key={c.key} width={c.width} bold>{c.label}</Cell>)}
              {actions ? <Cell width={actions.width} bold>Actions</Cell> : null}
            </View>
            {data.items.length === 0 ? <Text style={{ padding: 12, color: colors.muted }}>{emptyText}</Text> : null}
            {data.items.map((r, i) => (
              <View key={r.id} style={[{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: i % 2 ? '#FBFAF7' : '#FFF' }, rowStyle?.(r)]}>
                {columns.map((c) => c.render
                  ? <View key={c.key} style={{ width: c.width, padding: 6 }}>{c.render(r)}</View>
                  : <Cell key={c.key} width={c.width} color={c.color?.(r)}>{String((c.value ? c.value(r) : r[c.key]) ?? '—')}</Cell>)}
                {actions ? <View style={{ width: actions.width, padding: 6, flexDirection: 'row', flexWrap: 'wrap' }}>{actions.render(r, load)}</View> : null}
              </View>
            ))}
          </View>
        </ScrollView>
      )}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
        <Chip label="‹ Previous" active={false} onPress={() => setPage((p) => Math.max(1, p - 1))} />
        <Text style={{ color: colors.muted, flexShrink: 1, textAlign: 'center' }}>{data ? `Page ${data.page} of ${pages} · ${data.total} records` : ''}</Text>
        <Chip label="Next ›" active={false} onPress={() => setPage((p) => Math.min(pages, p + 1))} />
      </View>
      {exportTable ? (
        <ChipRow label="Export filtered results">
          {['pdf', 'xlsx', 'csv'].map((f) => <Chip key={f} label={busy === f ? 'Preparing…' : f === 'xlsx' ? 'Excel' : f.toUpperCase()} active={false} onPress={() => doExport(f)} />)}
        </ChipRow>
      ) : null}
    </View>
  );
}
