// FINAL REFERRAL REPORT: Lead Generation Report (Table 3).
// Choose a referrer (or All), a start date and an end date, see the leads and
// download them as Excel or CSV. Data stays on the server; nothing is kept here.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { api } from '../../api';
import { Msg, Screen, Skeleton, Title, colors } from '../../ui';
import { CalendarModal, Chip, ChipRow, fmtDate, openLink } from './common';

const SCOPE = 'all'; // real and demo records together; the server keeps them apart when needed
const COLS = [
  { key: 'serial', label: 'SL NO', width: 64 },
  { key: 'name', label: 'LEAD NAME', width: 160 },
  { key: 'email', label: 'EMAIL ID', width: 230 },
  { key: 'phone', label: 'MOBILE NO', width: 130 },
  { key: 'interestedCourse', label: 'COURSE INTERESTED', width: 190 },
  { key: 'remarks', label: 'REMARKS', width: 200 },
  { key: 'leadStatus', label: 'STATUS', width: 170 }
];
const STATUSES = [['interested', 'Interested'], ['not_interested', 'Not Interested'], ['registered', 'Registered'], ['not_registered', 'Not Registered']];
const tone = (s) => (s === 'registered' ? colors.good : s === 'not_interested' || s === 'not_registered' ? colors.bad : colors.brandInk);

/** The STATUS cell: a drop-down list of values, saved straight to the record. */
function StatusCell({ row, onSaved }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function choose(value) {
    setOpen(false);
    if (value === row.leadStatus) return;
    setBusy(true); setErr('');
    try { onSaved(await api('PATCH', `/staff/referred-students/${row.id}`, { leadStatus: value })); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  return (
    <View style={{ width: 170, padding: 6 }}>
      <Pressable onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel={`Status for ${row.name}`}
        style={{ borderWidth: 1, borderColor: tone(row.leadStatus), borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, flexDirection: 'row', justifyContent: 'space-between', backgroundColor: '#FFF' }}>
        <Text style={{ color: tone(row.leadStatus), fontWeight: '700', fontSize: 13 }}>{busy ? 'Saving…' : row.leadStatusLabel || 'Interested'}</Text>
        <Text style={{ color: colors.muted }}>▾</Text>
      </Pressable>
      {err ? <Text style={{ color: colors.bad, fontSize: 11 }}>{err}</Text> : null}
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable onPress={() => setOpen(false)} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.3)', justifyContent: 'center', padding: 24 }}>
          <View style={{ backgroundColor: '#FFF', borderRadius: 14, padding: 12, maxWidth: 340, width: '100%', alignSelf: 'center' }}>
            <Text style={{ color: colors.brandInk, fontWeight: '800', fontSize: 16, padding: 6 }}>{row.name}</Text>
            {STATUSES.map(([v, l]) => (
              <Pressable key={v} onPress={() => choose(v)} accessibilityRole="button"
                style={{ paddingVertical: 12, paddingHorizontal: 10, borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: v === row.leadStatus ? colors.soft : '#FFF' }}>
                <Text style={{ color: tone(v), fontWeight: '700' }}>{v === row.leadStatus ? '✓ ' : ''}{l}</Text>
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}
const PAGE = 100;

function Box({ label, value, onPress, onClear }) {
  return (
    <View style={{ marginRight: 10, marginBottom: 10, minWidth: 160 }}>
      <Text style={{ color: colors.muted, fontSize: 12, fontWeight: '700', marginBottom: 4 }}>{label}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Pressable onPress={onPress} accessibilityRole="button"
          style={{ borderWidth: 2, borderColor: colors.brandInk, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: '#FFF', minWidth: 150 }}>
          <Text style={{ color: colors.brandInk, fontWeight: '700' }}>{value}</Text>
        </Pressable>
        {onClear ? <Pressable onPress={onClear} hitSlop={8} accessibilityLabel={`Clear ${label}`} style={{ marginLeft: 6 }}><Text style={{ color: colors.bad, fontWeight: '700' }}>✕</Text></Pressable> : null}
      </View>
    </View>
  );
}

function NamePicker({ open, items, onClose, onPick }) {
  const [q, setQ] = useState('');
  const list = useMemo(() => (items || []).filter((r) => `${r.name} ${r.studentId || ''}`.toLowerCase().includes(q.trim().toLowerCase())), [items, q]);
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable onPress={onClose} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'center', padding: 20 }}>
        <Pressable onPress={() => {}} style={{ backgroundColor: '#FFF', borderRadius: 16, padding: 16, maxWidth: 460, width: '100%', alignSelf: 'center', maxHeight: '85%' }}>
          <Text style={{ color: colors.brandInk, fontWeight: '800', fontSize: 17, marginBottom: 8 }}>Referred by</Text>
          <TextInput value={q} onChangeText={setQ} placeholder="Search name or student ID" autoCapitalize="none"
            style={{ borderWidth: 1, borderColor: '#8AA4A1', borderRadius: 8, padding: 10, marginBottom: 8, color: colors.text }} />
          <ScrollView>
            <Pressable onPress={() => { onPick(null); onClose(); }} style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.line }}>
              <Text style={{ color: colors.brand, fontWeight: '800' }}>ALL</Text>
            </Pressable>
            {list.map((r) => (
              <Pressable key={r.id} onPress={() => { onPick(r); onClose(); }} style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.line }}>
                <Text style={{ color: colors.text, fontWeight: '600' }}>{r.name}</Text>
                <Text style={{ color: colors.muted, fontSize: 12 }}>{r.studentId || ''} · {r.leads} lead{r.leads === 1 ? '' : 's'}</Text>
              </Pressable>
            ))}
            {items && !list.length ? <Text style={{ color: colors.muted, padding: 8 }}>No match.</Text> : null}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

export function LeadReportScreen() {
  const [refs, setRefs] = useState(null);
  const [who, setWho] = useState(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [cal, setCal] = useState('');
  const [picker, setPicker] = useState(false);
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const seq = useRef(0);

  useFocusEffect(useCallback(() => { api('GET', `/staff/referrers?data=${SCOPE}`).then((r) => setRefs(r.items)).catch((e) => setErr(e.message)); }, []));

  const filters = useMemo(() => ({
    data: SCOPE, sort: 'referral', dir: 'asc',
    ...(who ? { referrerId: who.id } : {}),
    ...(from || to ? { range: 'custom', from: from || '', to: to || '' } : {})
  }), [who, from, to]);

  useEffect(() => { setPage(1); }, [filters]);
  useEffect(() => {
    const my = ++seq.current;
    const qs = new URLSearchParams({ ...filters, page: String(page), pageSize: String(PAGE) }).toString();
    api('GET', `/staff/referred-students?${qs}`)
      .then((d) => { if (my === seq.current) { setData(d); setErr(''); } })
      .catch((e) => { if (my === seq.current) setErr(e.message); });
  }, [filters, page]);

  async function download(format) {
    setBusy(format); setErr('');
    try { const { url } = await api('POST', '/staff/export-link', { table: 'leads', format, filters }); await openLink(url); }
    catch (e) { setErr(e.message); } finally { setBusy(''); }
  }

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const width = COLS.reduce((a, c) => a + c.width, 0);
  return (
    <Screen>
      <Title eyebrow="Final referral report · Table 3">LEAD GENERATION REPORT</Title>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 4 }}>
        <Box label="NAMES" value={who ? who.name : 'ALL'} onPress={() => setPicker(true)} onClear={who ? () => setWho(null) : null} />
        <Box label="START DATE" value={from ? fmtDate(from) : 'Choose…'} onPress={() => setCal('from')} onClear={from ? () => setFrom('') : null} />
        <Box label="END DATE" value={to ? fmtDate(to) : 'Choose…'} onPress={() => setCal('to')} onClear={to ? () => setTo('') : null} />
        <View style={{ marginBottom: 10 }}>
          <Text style={{ color: colors.muted, fontSize: 12, fontWeight: '700', marginBottom: 4 }}>DOWNLOAD</Text>
          <ChipRow>
            <Chip label={busy === 'xlsx' ? 'Preparing…' : 'Excel (XLSX)'} active onPress={() => download('xlsx')} />
            <Chip label={busy === 'csv' ? 'Preparing…' : 'CSV'} active onPress={() => download('csv')} />
          </ChipRow>
        </View>
      </View>
      <Msg type="err">{err}</Msg>
      <Text style={{ color: colors.muted, marginBottom: 8 }}>
        {data ? `${data.total} lead${data.total === 1 ? '' : 's'}` : ''}{who ? ` referred by ${who.name}` : ''}{from || to ? ` · ${from ? fmtDate(from) : 'start'} to ${to ? fmtDate(to) : 'today'}` : ''}
      </Text>
      {data === null ? <Skeleton lines={6} /> : (
        <ScrollView horizontal style={{ marginBottom: 10 }}>
          <View style={{ width, borderWidth: 1, borderColor: colors.line, borderRadius: 10, backgroundColor: '#FFF', overflow: 'hidden' }}>
            <View style={{ flexDirection: 'row', backgroundColor: colors.soft }}>
              {COLS.map((c) => <Text key={c.key} style={{ width: c.width, padding: 8, fontWeight: '800', color: colors.brandInk, fontSize: 13 }}>{c.label}</Text>)}
            </View>
            {data.items.length === 0 ? <Text style={{ padding: 12, color: colors.muted }}>No leads for this selection.</Text> : null}
            {data.items.map((r, i) => (
              <View key={r.id} style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: i % 2 ? '#FBFAF7' : '#FFF' }}>
                {COLS.map((c) => (c.key === 'leadStatus'
                  ? <StatusCell key={c.key} row={r} onSaved={(u) => setData((d) => ({ ...d, items: d.items.map((x) => (x.id === u.id ? { ...x, leadStatus: u.leadStatus, leadStatusLabel: u.leadStatusLabel } : x)) }))} />
                  : <Text key={c.key} selectable numberOfLines={3} style={{ width: c.width, padding: 8, color: colors.text, fontSize: 13 }}>{String(r[c.key] ?? '') || '—'}</Text>))}
              </View>
            ))}
          </View>
        </ScrollView>
      )}
      {pages > 1 ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <Chip label="‹ Previous" active={false} onPress={() => setPage((p) => Math.max(1, p - 1))} />
          <Text style={{ color: colors.muted }}>Page {page} of {pages}</Text>
          <Chip label="Next ›" active={false} onPress={() => setPage((p) => Math.min(pages, p + 1))} />
        </View>
      ) : null}
      <NamePicker open={picker} items={refs} onClose={() => setPicker(false)} onPick={setWho} />
      <CalendarModal visible={cal === 'from'} initial={from || undefined} onClose={() => setCal('')} onPick={(d) => setFrom(d)} />
      <CalendarModal visible={cal === 'to'} initial={to || undefined} onClose={() => setCal('')} onPick={(d) => setTo(d)} />
    </Screen>
  );
}
