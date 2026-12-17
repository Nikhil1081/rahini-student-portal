import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { api } from '../../api';
import { Msg, Skeleton, colors } from '../../ui';

/** Opens a one-time, 2-minute download link in the browser (Android saves the file). */
export async function downloadExport(table, format, filters) {
  const { url } = await api('POST', '/admin/export-link', { table, format, filters });
  if (Platform.OS === 'web') window.open(url, '_blank', 'noopener');
  else await Linking.openURL(url);
}

const Chip = memo(function Chip({ label, active, onPress }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: active }} hitSlop={4}
      style={{ borderWidth: 1, borderColor: active ? colors.brand : '#8AA4A1', backgroundColor: active ? colors.brand : '#FFF', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 }}>
      <Text style={{ color: active ? '#FFF' : colors.text, fontWeight: '600', fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
});

const Cell = memo(function Cell({ width, children, bold }) {
  return <Text selectable numberOfLines={3} style={{ width, padding: 8, color: colors.text, fontSize: 13, fontWeight: bold ? '700' : '400' }}>{children}</Text>;
});

/**
 * Server-side table: search (debounced), filter chips, sort, pagination, export.
 * Only the current page (25 rows) is ever downloaded.
 */
export function PagedTable({ endpoint, columns, filters = [], sorts = [], fixed = {}, actions, exportTable, reloadKey, emptyText = 'No records.' }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [active, setActive] = useState({});
  const [sort, setSort] = useState(sorts[0]?.value || '');
  const [dir, setDir] = useState('desc');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [exporting, setExporting] = useState('');
  const seq = useRef(0);

  useEffect(() => { const t = setTimeout(() => { setDebounced(q.trim()); setPage(1); }, 400); return () => clearTimeout(t); }, [q]);

  const params = { ...fixed, ...active, ...(debounced ? { q: debounced } : {}), ...(sort ? { sort, dir } : {}) };
  const qs = new URLSearchParams({ ...params, page: String(page), pageSize: '25' }).toString();

  const load = useCallback(async () => {
    const my = ++seq.current;
    try {
      const d = await api('GET', `${endpoint}?${qs}`);
      if (my === seq.current) { setData(d); setErr(''); }
    } catch (e) {
      if (my === seq.current) setErr(e.message);
    }
  }, [endpoint, qs]);

  useEffect(() => { load(); }, [load, reloadKey]);
  // Keep the table current while it is on screen.
  useFocusEffect(useCallback(() => { const t = setInterval(load, 20000); return () => clearInterval(t); }, [load]));

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const totalWidth = columns.reduce((a, c) => a + c.width, 0) + (actions ? actions.width : 0);

  async function doExport(format) {
    setExporting(format);
    try { await downloadExport(exportTable, format, params); } catch (e) { setErr(e.message); } finally { setExporting(''); }
  }

  return (
    <View>
      <TextInput value={q} onChangeText={setQ} placeholder="Search name, ID, email, code or full phone number" placeholderTextColor={colors.muted}
        autoCapitalize="none" style={{ backgroundColor: '#FFF', borderWidth: 1, borderColor: '#8AA4A1', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 10, color: colors.text }} />
      {filters.map((f) => (
        <View key={f.key} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8, alignItems: 'center' }}>
          <Text style={{ color: colors.muted, fontSize: 13, marginRight: 2 }}>{f.label}:</Text>
          <Chip label="All" active={!active[f.key]} onPress={() => { setActive((a) => { const n = { ...a }; delete n[f.key]; return n; }); setPage(1); }} />
          {f.options.map((o) => <Chip key={o.value} label={o.label} active={active[f.key] === o.value} onPress={() => { setActive((a) => ({ ...a, [f.key]: o.value })); setPage(1); }} />)}
        </View>
      ))}
      {sorts.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10, alignItems: 'center' }}>
          <Text style={{ color: colors.muted, fontSize: 13 }}>Sort:</Text>
          {sorts.map((s) => <Chip key={s.value} label={s.label} active={sort === s.value} onPress={() => { setSort(s.value); setPage(1); }} />)}
          <Chip label={dir === 'desc' ? 'High to low / newest' : 'Low to high / oldest'} active onPress={() => setDir(dir === 'desc' ? 'asc' : 'desc')} />
        </View>
      ) : null}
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
              <View key={r.id} style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: i % 2 ? '#FBFAF7' : '#FFF' }}>
                {columns.map((c) => <Cell key={c.key} width={c.width}>{String((c.value ? c.value(r) : r[c.key]) ?? '—')}</Cell>)}
                {actions ? <View style={{ width: actions.width, padding: 6 }}>{actions.render(r, load)}</View> : null}
              </View>
            ))}
          </View>
        </ScrollView>
      )}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
        <Chip label="‹ Previous" active={false} onPress={() => setPage((p) => Math.max(1, p - 1))} />
        <Text style={{ color: colors.muted }}>{data ? `Page ${data.page} of ${pages} · ${data.total} records` : ''}</Text>
        <Chip label="Next ›" active={false} onPress={() => setPage((p) => Math.min(pages, p + 1))} />
      </View>
      {exportTable ? (
        <View style={{ flexDirection: 'row', gap: 8, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' }}>
          <Text style={{ color: colors.muted }}>Export these results:</Text>
          {['csv', 'xlsx', 'pdf'].map((f) => <Chip key={f} label={exporting === f ? 'Preparing…' : f === 'xlsx' ? 'Excel' : f.toUpperCase()} active={false} onPress={() => doExport(f)} />)}
        </View>
      ) : null}
    </View>
  );
}

export const SmallButton = memo(function SmallButton({ title, onPress, tone = 'brand' }) {
  const c = tone === 'bad' ? colors.bad : tone === 'good' ? colors.good : colors.brand;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" hitSlop={4}
      style={{ borderWidth: 1, borderColor: c, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5, marginBottom: 4, alignSelf: 'flex-start' }}>
      <Text style={{ color: c, fontSize: 12, fontWeight: '700' }}>{title}</Text>
    </Pressable>
  );
});
