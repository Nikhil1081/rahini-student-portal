import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, Share, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { api, apiText } from '../api';
import { useAuth } from '../auth';
import { Button, Card, Choice, Field, Msg, Row, Screen, Title, colors } from '../ui';

// Administrator console. Every request here is checked by the server, which only
// answers the administrator account. A student who reached this screen would get
// "Administrator access only" and no data.

const REFRESH_MS = 15000;
const STATUSES = ['new', 'contacted', 'registered', 'enrolled', 'closed'];
const STATUS_LABEL = { new: 'New', contacted: 'Contacted', registered: 'Registered', enrolled: 'Enrolled', closed: 'Closed' };
const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
const day = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');

const STUDENT_COLUMNS = [
  { key: 'studentId', label: 'Student ID', width: 130 },
  { key: 'fullName', label: 'Name', width: 160 },
  { key: 'email', label: 'Email', width: 220 },
  { key: 'mobile', label: 'Mobile', width: 120 },
  { key: 'courseCode', label: 'Course', width: 70 },
  { key: 'referredBy', label: 'Referred by', width: 170, value: (s) => (s.referredByStudentId ? `${s.referredByName} (${s.referredByStudentId})` : '—') },
  { key: 'referralsMade', label: 'Referred', width: 80 },
  { key: 'referralsRegistered', label: 'Joined', width: 70 },
  { key: 'createdAt', label: 'Registered on', width: 120, value: (s) => day(s.createdAt) }
];

const REFERRAL_COLUMNS = [
  { key: 'friendName', label: 'Friend', width: 150 },
  { key: 'friendMobile', label: 'Mobile', width: 120 },
  { key: 'friendEmail', label: 'Email', width: 200, value: (r) => r.friendEmail || '—' },
  { key: 'courseCode', label: 'Course', width: 70 },
  { key: 'referrer', label: 'Referred by', width: 190, value: (r) => `${r.referrerName} (${r.referrerStudentId})` },
  { key: 'referrerMobile', label: 'Referrer mobile', width: 125 },
  { key: 'registeredStudentId', label: 'Registered as', width: 130, value: (r) => r.registeredStudentId || '—' },
  { key: 'note', label: 'Note', width: 200, value: (r) => r.note || '—' },
  { key: 'createdAt', label: 'Referred on', width: 115, value: (r) => day(r.createdAt) }
];

function Table({ columns, rows, extra }) {
  return (
    <ScrollView horizontal style={{ marginBottom: 14 }}>
      <View style={{ borderWidth: 1, borderColor: colors.line, borderRadius: 10, backgroundColor: colors.surface }}>
        <View style={{ flexDirection: 'row', backgroundColor: colors.soft }}>
          {columns.map((c) => (
            <Text key={c.key} style={{ width: c.width, padding: 10, fontWeight: '700', color: colors.brandInk, fontSize: 13 }}>{c.label}</Text>
          ))}
          {extra ? <Text style={{ width: extra.width, padding: 10, fontWeight: '700', color: colors.brandInk, fontSize: 13 }}>{extra.label}</Text> : null}
        </View>
        {rows.length === 0 ? <Text style={{ padding: 12, color: colors.muted }}>No records.</Text> : null}
        {rows.map((r, i) => (
          <View key={r.id} style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: i % 2 ? '#FBFAF7' : '#FFFFFF' }}>
            {columns.map((c) => (
              <Text key={c.key} selectable style={{ width: c.width, padding: 10, color: colors.text, fontSize: 13 }}>
                {String(c.value ? c.value(r) : r[c.key] ?? '—')}
              </Text>
            ))}
            {extra ? <View style={{ width: extra.width, padding: 6 }}>{extra.render(r)}</View> : null}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

async function downloadCsv(table) {
  const csv = await apiText(`/admin/export/${table}.csv`);
  const name = `rahini-${table}-${new Date().toISOString().slice(0, 10)}.csv`;
  if (Platform.OS === 'web') {
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } else {
    await Share.share({ title: name, message: csv });
  }
}

export function AdminScreen() {
  const { signOut } = useAuth();
  const [stats, setStats] = useState(null);
  const [students, setStudents] = useState([]);
  const [referrals, setReferrals] = useState([]);
  const [tab, setTab] = useState('students');
  const [search, setSearch] = useState('');
  const [updatedAt, setUpdatedAt] = useState(null);
  const [notice, setNotice] = useState({ title: '', body: '', audience: 'all' });
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const busy = useRef(false);

  const load = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const [s, st, r] = await Promise.all([api('GET', '/admin/stats'), api('GET', '/admin/students'), api('GET', '/admin/referrals')]);
      setStats(s);
      setStudents(st);
      setReferrals(r);
      setUpdatedAt(new Date());
      setErr('');
    } catch (e) {
      setErr(e.message);
      if (e.status === 401) signOut();
      if (e.status === 403) { setStats(null); setStudents([]); setReferrals([]); }
    } finally {
      busy.current = false;
    }
  }, [signOut]);

  // Refresh on open and every 15 seconds while the screen is visible, so new
  // registrations and referrals appear in both tables automatically.
  useFocusEffect(useCallback(() => {
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]));

  const term = search.trim().toLowerCase();
  const shownStudents = useMemo(
    () => (term ? students.filter((s) => [s.studentId, s.fullName, s.email, s.mobile].some((v) => String(v || '').toLowerCase().includes(term))) : students),
    [students, term]
  );
  const shownReferrals = useMemo(
    () => (term ? referrals.filter((r) => [r.friendName, r.friendMobile, r.friendEmail, r.referrerName, r.referrerStudentId].some((v) => String(v || '').toLowerCase().includes(term))) : referrals),
    [referrals, term]
  );

  async function setStatus(id, status) {
    try {
      await api('PATCH', `/admin/referrals/${id}`, { status });
      await load();
    } catch (e) {
      setErr(e.message);
    }
  }

  async function exportCsv(table) {
    setErr('');
    setOk('');
    try {
      await downloadCsv(table);
      setOk(`${table === 'students' ? 'Students' : 'Referrals'} exported.`);
    } catch (e) {
      setErr(e.message);
    }
  }

  async function publish() {
    setErr('');
    setOk('');
    try {
      await api('POST', '/notices', notice);
      setNotice({ title: '', body: '', audience: 'all' });
      setOk('Notice published.');
    } catch (e) {
      setErr(e.message);
    }
  }

  const statusExtra = {
    label: 'Status',
    width: 250,
    render: (r) => (
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
        {STATUSES.map((s) => (
          <Pressable key={s} onPress={() => setStatus(r.id, s)} accessibilityRole="button"
            style={{ borderWidth: 1, borderColor: colors.brand, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, backgroundColor: r.status === s ? colors.brand : '#FFF' }}>
            <Text style={{ color: r.status === s ? '#FFF' : colors.brand, fontSize: 12, fontWeight: '600' }}>{STATUS_LABEL[s]}</Text>
          </Pressable>
        ))}
      </View>
    )
  };

  return (
    <Screen>
      <Title eyebrow="Administrator">Admin console</Title>
      <Msg type="err">{err}</Msg>
      <Msg type="ok">{ok}</Msg>
      {stats ? (
        <Card>
          <Row label="Students" value={String(stats.students)} />
          <Row label="New in the last 24 hours" value={String(stats.studentsLast24h)} />
          <Row label="Referrals" value={String(stats.referralsTotal)} />
          <Row label="Referred friends who registered" value={String(stats.referralsRegistered)} />
          <Row label="New / contacted / enrolled" value={`${stats.referralsByStatus.new} / ${stats.referralsByStatus.contacted} / ${stats.referralsByStatus.enrolled}`} />
          <Row label="Fees collected" value={inr(stats.feesCollectedInr)} />
        </Card>
      ) : null}
      <Text style={{ color: colors.muted, marginBottom: 10 }}>
        {updatedAt ? `Updated ${updatedAt.toLocaleTimeString('en-IN')}. Refreshes every 15 seconds.` : 'Loading…'}
      </Text>

      <Choice
        options={[{ value: 'students', label: `Students (${students.length})` }, { value: 'referrals', label: `Referrals (${referrals.length})` }]}
        value={tab}
        onChange={setTab}
      />
      <TextInput
        value={search}
        onChangeText={setSearch}
        placeholder="Search name, ID, email or mobile"
        placeholderTextColor={colors.muted}
        style={{ backgroundColor: '#FFF', borderWidth: 1, borderColor: '#8AA4A1', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 12, color: colors.text }}
      />
      {tab === 'students'
        ? <Table columns={STUDENT_COLUMNS} rows={shownStudents} />
        : <Table columns={REFERRAL_COLUMNS} rows={shownReferrals} extra={statusExtra} />}

      <View style={{ flexDirection: 'row', gap: 10, marginBottom: 18 }}>
        <Button title="Export students" variant="ghost" onPress={() => exportCsv('students')} style={{ flex: 1 }} />
        <Button title="Export referrals" variant="ghost" onPress={() => exportCsv('referrals')} style={{ flex: 1 }} />
      </View>

      <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 18, marginVertical: 8 }}>Publish a notice</Text>
      <Card>
        <Field label="Title" value={notice.title} onChangeText={(v) => setNotice((n) => ({ ...n, title: v }))} />
        <Field label="Message" value={notice.body} onChangeText={(v) => setNotice((n) => ({ ...n, body: v }))} multiline />
        <Text style={{ color: colors.text, fontWeight: '600', marginBottom: 8 }}>Audience</Text>
        <Choice
          options={[{ value: 'all', label: 'Everyone' }, { value: 'students', label: 'Students' }, { value: 'staff', label: 'Admin only' }]}
          value={notice.audience}
          onChange={(v) => setNotice((n) => ({ ...n, audience: v }))}
        />
        <Button title="Publish" variant="accent" onPress={publish} disabled={!notice.title || !notice.body} />
      </Card>
    </Screen>
  );
}
