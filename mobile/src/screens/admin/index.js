// Administrator console. Only shown to the administrator account, and every
// request is checked by the server: a student who reached these screens would
// receive "Administrator access only" and no data.
import React, { useCallback, useState } from 'react';
import { Alert, Linking, Platform, Pressable, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Button, Card, Choice, Field, Msg, Pill, Row, Screen, SectionTitle, Skeleton, Title, colors } from '../../ui';
import { PagedTable, SmallButton } from './PagedTable';

const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const day = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');

function confirm(title, message, onYes) {
  if (Platform.OS === 'web') { if (window.confirm(`${title}\n\n${message}`)) onYes(); return; }
  Alert.alert(title, message, [{ text: 'Cancel', style: 'cancel' }, { text: 'Confirm', style: 'destructive', onPress: onYes }]);
}

/* ---------------- Two-factor set-up (required before anything else) ---------------- */
export function MfaSetup({ onDone, base = '/admin' }) {
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function start() {
    setErr('');
    try { setSetup(await api('POST', `${base}/mfa/setup`)); } catch (e) { setErr(e.message); }
  }
  async function enable() {
    setBusy(true); setErr('');
    try { await api('POST', `${base}/mfa/enable`, { code }); onDone(); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  return (
    <Card>
      <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 17, marginBottom: 6 }}>Set up two-factor sign-in</Text>
      <Text style={{ color: colors.muted, marginBottom: 12 }}>{base === '/admin' ? 'The admin console needs a second step at sign-in.' : 'Adds a second step at sign-in.'} Install an authenticator app (Google Authenticator, Microsoft Authenticator or Aegis), then continue.</Text>
      <Msg type="err">{err}</Msg>
      {!setup ? <Button title="Start set-up" onPress={start} /> : (
        <View>
          <Button title="Open in authenticator app" variant="accent" onPress={() => Linking.openURL(setup.otpauthUri).catch(() => setErr('No authenticator app found. Enter the key below by hand.'))} />
          <Text style={{ color: colors.muted, marginTop: 12 }}>Or enter this key by hand (time-based):</Text>
          <Text selectable style={{ fontFamily: Platform.OS === 'android' ? 'monospace' : undefined, fontSize: 16, color: colors.brandInk, marginVertical: 6, letterSpacing: 1 }}>{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</Text>
          <Field label="6-digit code from the app" value={code} onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad" maxLength={6} />
          <Button title="Turn on two-factor sign-in" onPress={enable} loading={busy} disabled={code.length !== 6} />
        </View>
      )}
    </Card>
  );
}

/* ---------------- Overview ---------------- */
const SECTIONS = [
  ['Students', 'Table 1: existing students and referrers'],
  ['Referrals', 'Table 2: newly registered referral students'],
  ['Leads', 'Friends’ details sent through “Refer a friend”'],
  ['Health', 'System health, alerts and email delivery'],
  ['Security', 'Audit log and sign-in activity'],
  ['ApiKeys', 'Application API keys for integrations'],
  ['Settings', 'Referral settings, email test, two-factor']
];

export function AdminHome({ navigation }) {
  const { user, refresh } = useAuth();
  const [stats, setStats] = useState(null);
  const [err, setErr] = useState('');
  const needMfa = user.mfaSetupRequired;

  useFocusEffect(useCallback(() => {
    if (needMfa) return undefined;
    const load = () => api('GET', '/admin/stats').then((s) => { setStats(s); setErr(''); }).catch((e) => setErr(e.message));
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [needMfa]));

  if (needMfa) {
    return (
      <Screen>
        <Title eyebrow="Administrator">Admin console</Title>
        <MfaSetup onDone={() => refresh()} />
      </Screen>
    );
  }
  const r = stats?.referralRegistrations;
  return (
    <Screen>
      <Title eyebrow="Administrator">Admin console</Title>
      <Msg type="err">{err}</Msg>
      {stats ? (
        <Card>
          <Row label="Students" value={String(stats.students)} />
          <Row label="New in 24 hours / 7 days" value={`${stats.studentsLast24h} / ${stats.studentsLast7d}`} />
          <Row label="Emails confirmed" value={`${stats.emailVerified} of ${stats.students}`} />
          <Row label="Referral registrations" value={String(r.total)} />
          <Row label="Pending / approved / rejected" value={`${r.pending} / ${r.approved} / ${r.rejected}`} />
          <Row label="Leads (friends’ details)" value={`${stats.leads.total} (${Math.round(stats.leads.conversionRate * 100)}% registered)`} />
          <Row label="Fees collected" value={inr(stats.feesCollectedInr)} />
        </Card>
      ) : <Skeleton lines={6} />}
      {stats?.topReferrers?.length ? (
        <>
          <SectionTitle>Top referrers</SectionTitle>
          <Card>{stats.topReferrers.slice(0, 5).map((t) => <Row key={t.studentId} label={`${t.name} (${t.studentId})`} value={`${t.approved} approved / ${t.total}`} />)}</Card>
        </>
      ) : null}
      <SectionTitle>Manage</SectionTitle>
      {SECTIONS.map(([name, desc]) => (
        <Pressable key={name} onPress={() => navigation.navigate(name)} accessibilityRole="button"
          style={({ pressed }) => [{ backgroundColor: '#FFF', borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 14, marginBottom: 8 }, pressed && { opacity: 0.8 }]}>
          <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 16 }}>{name === 'ApiKeys' ? 'API keys' : name}</Text>
          <Text style={{ color: colors.muted, marginTop: 2 }}>{desc}</Text>
        </Pressable>
      ))}
    </Screen>
  );
}

/* ---------------- Table 1 ---------------- */
export function StudentsScreen({ navigation }) {
  const [msg, setMsg] = useState('');
  const [reload, setReload] = useState(0);
  const act = async (fn, done) => { setMsg(''); try { const r = await fn(); setMsg(done(r)); setReload((x) => x + 1); } catch (e) { setMsg(e.message); } };
  return (
    <Screen>
      <Title eyebrow="Table 1">Existing students and referrers</Title>
      <Msg type="info">{msg}</Msg>
      <PagedTable
        endpoint="/admin/students" exportTable="students" reloadKey={reload}
        filters={[
          { key: 'status', label: 'Account', options: [{ value: 'active', label: 'Active' }, { value: 'suspended', label: 'Suspended' }] },
          { key: 'verified', label: 'Email', options: [{ value: 'yes', label: 'Confirmed' }, { value: 'no', label: 'Not confirmed' }] },
          { key: 'hasReferrals', label: 'Referrals', options: [{ value: 'yes', label: 'Has referrals' }] }
        ]}
        sorts={[{ value: 'registered', label: 'Registered' }, { value: 'total', label: 'Total referred' }, { value: 'successful', label: 'Successful' }, { value: 'pending', label: 'Pending' }, { value: 'name', label: 'Name' }]}
        columns={[
          { key: 'serial', label: 'S.No', width: 50 }, { key: 'studentId', label: 'Student ID', width: 120 }, { key: 'name', label: 'Student name', width: 150 },
          { key: 'email', label: 'Email ID', width: 200 }, { key: 'phone', label: 'Phone', width: 120 }, { key: 'referralCode', label: 'Referral code', width: 100 },
          { key: 'referralLink', label: 'Referral link', width: 220 }, { key: 'totalReferred', label: 'Total referred', width: 80 },
          { key: 'successfulReferrals', label: 'Successful', width: 80 }, { key: 'pendingReferrals', label: 'Pending', width: 70 },
          { key: 'registeredAt', label: 'Registered', width: 110, value: (r) => day(r.registeredAt) },
          { key: 'accountStatus', label: 'Status', width: 90, value: (r) => `${r.accountStatus}${r.emailVerified ? '' : ' · email not confirmed'}` }
        ]}
        actions={{ width: 170, render: (r) => (
          <View>
            <SmallButton title="View referred students" onPress={() => navigation.navigate('Referrals', { referrerId: r.id, referrerName: r.name })} />
            {r.accountStatus === 'active'
              ? <SmallButton title="Suspend" tone="bad" onPress={() => confirm('Suspend student', `${r.name} will be signed out and unable to log in.`, () => act(() => api('PATCH', `/admin/students/${r.id}`, { status: 'suspended' }), () => `${r.name} suspended.`))} />
              : <SmallButton title="Activate" tone="good" onPress={() => act(() => api('PATCH', `/admin/students/${r.id}`, { status: 'active' }), () => `${r.name} activated.`)} />}
            <SmallButton title="Password reset link" onPress={() => act(() => api('POST', `/admin/students/${r.id}/reset-link`), (x) => `Reset link for ${r.name} (works once, 15 minutes): ${x.url}`)} />
            {!r.emailVerified ? <SmallButton title="Resend confirmation" onPress={() => act(() => api('POST', `/admin/students/${r.id}/resend-verification`), (x) => x.message)} /> : null}
          </View>
        ) }}
      />
    </Screen>
  );
}

/* ---------------- Table 2 ---------------- */
export function ReferralsScreen({ route, navigation }) {
  const referrerId = route.params?.referrerId;
  const [msg, setMsg] = useState('');
  const [reload, setReload] = useState(0);
  const decide = async (r, action) => {
    setMsg('');
    try {
      await api('POST', `/admin/referral-registrations/${r.id}/${action}`, action === 'reject' ? { note: '' } : {});
      setMsg(`${r.newStudentName}: referral ${action === 'approve' ? 'approved' : 'rejected'}. ${r.referredByName} will get an email.`);
      setReload((x) => x + 1);
    } catch (e) { setMsg(e.message); }
  };
  return (
    <Screen>
      <Title eyebrow="Table 2">{referrerId ? `Referred by ${route.params.referrerName}` : 'Newly registered referral students'}</Title>
      {referrerId ? <Button title="Show all referrals" variant="ghost" onPress={() => navigation.setParams({ referrerId: undefined, referrerName: undefined })} style={{ marginBottom: 12 }} /> : null}
      <Msg type="info">{msg}</Msg>
      <PagedTable
        endpoint="/admin/referral-registrations" exportTable="referral-registrations" reloadKey={`${reload}-${referrerId || ''}`}
        fixed={referrerId ? { referrerId } : {}}
        filters={[
          { key: 'status', label: 'Referral', options: [{ value: 'pending', label: 'Pending' }, { value: 'approved', label: 'Approved' }, { value: 'rejected', label: 'Rejected' }] },
          { key: 'verified', label: 'Email', options: [{ value: 'yes', label: 'Confirmed' }, { value: 'no', label: 'Not confirmed' }] }
        ]}
        sorts={[{ value: 'registered', label: 'Registered' }, { value: 'name', label: 'Name' }, { value: 'referrer', label: 'Referrer' }, { value: 'status', label: 'Status' }]}
        columns={[
          { key: 'serial', label: 'S.No', width: 50 }, { key: 'studentId', label: 'Student ID', width: 120 }, { key: 'newStudentName', label: 'New student', width: 150 },
          { key: 'email', label: 'Email ID', width: 200 }, { key: 'phone', label: 'Phone', width: 120 }, { key: 'referredByName', label: 'Referred by', width: 150 },
          { key: 'referrerEmail', label: "Referrer's email", width: 200 }, { key: 'referrerPhone', label: "Referrer's phone", width: 120 },
          { key: 'referralCodeUsed', label: 'Code used', width: 110 }, { key: 'registeredAt', label: 'Registered', width: 150, value: (r) => when(r.registeredAt) },
          { key: 'verificationStatus', label: 'Verification', width: 100 }, { key: 'referralStatus', label: 'Referral status', width: 100 }
        ]}
        actions={{ width: 130, render: (r) => r.referralStatus === 'pending' ? (
          <View>
            <SmallButton title="Approve" tone="good" onPress={() => decide(r, 'approve')} />
            <SmallButton title="Reject" tone="bad" onPress={() => confirm('Reject referral', `Reject ${r.newStudentName}'s referral? ${r.referredByName} will be told by email.`, () => decide(r, 'reject'))} />
          </View>
        ) : <Text style={{ color: colors.muted, fontSize: 12 }}>{r.referralStatus} {day(r.decidedAt)}</Text> }}
      />
    </Screen>
  );
}

/* ---------------- Leads ---------------- */
const LEAD_STATUSES = ['new', 'contacted', 'registered', 'enrolled', 'closed'];
export function LeadsScreen() {
  const [reload, setReload] = useState(0);
  const [msg, setMsg] = useState('');
  return (
    <Screen>
      <Title eyebrow="Referral leads">Friends’ details sent by students</Title>
      <Msg type="info">{msg}</Msg>
      <PagedTable endpoint="/admin/leads" exportTable="leads" reloadKey={reload}
        filters={[{ key: 'status', label: 'Status', options: LEAD_STATUSES.map((s) => ({ value: s, label: s[0].toUpperCase() + s.slice(1) })) }]}
        columns={[
          { key: 'serial', label: 'S.No', width: 50 }, { key: 'friendName', label: 'Friend', width: 150 }, { key: 'friendMobile', label: 'Mobile', width: 120 },
          { key: 'friendEmail', label: 'Email', width: 190 }, { key: 'courseCode', label: 'Course', width: 70 }, { key: 'referrerName', label: 'Referred by', width: 150 },
          { key: 'referrerMobile', label: 'Referrer mobile', width: 120 }, { key: 'note', label: 'Note', width: 180 }, { key: 'status', label: 'Status', width: 90 },
          { key: 'registeredStudentId', label: 'Registered as', width: 120 }, { key: 'createdAt', label: 'Referred on', width: 110, value: (r) => day(r.createdAt) }
        ]}
        actions={{ width: 130, render: (r) => (
          <View>{LEAD_STATUSES.filter((s) => s !== r.status).slice(0, 3).map((s) => (
            <SmallButton key={s} title={`Mark ${s}`} onPress={async () => { try { await api('PATCH', `/admin/leads/${r.id}`, { status: s }); setReload((x) => x + 1); } catch (e) { setMsg(e.message); } }} />
          ))}</View>
        ) }}
      />
    </Screen>
  );
}

/* ---------------- System health ---------------- */
const mb = (n) => (n === null || n === undefined ? '—' : `${n} MB`);
const ms = (n) => (n === null || n === undefined ? '—' : `${Math.round(n)} ms`);
export function HealthScreen() {
  const [h, setH] = useState(null);
  const [err, setErr] = useState('');
  useFocusEffect(useCallback(() => {
    const load = () => api('GET', '/admin/health').then((x) => { setH(x); setErr(''); }).catch((e) => setErr(e.message));
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, []));
  if (!h) return <Screen><Title eyebrow="Owner only">System health</Title><Msg type="err">{err}</Msg><Skeleton lines={8} /></Screen>;
  const s = h.server;
  const open = h.alerts.filter((a) => !a.resolved_at);
  return (
    <Screen>
      <Title eyebrow="Owner only">System health</Title>
      <Msg type="err">{err}</Msg>
      <Text style={{ color: colors.muted, marginBottom: 8 }}>Measured on this server. Updated {when(h.generatedAt)}; refreshes every 15 seconds.</Text>
      {open.length ? open.map((a) => <Msg key={a.id} type="err">{`${a.severity.toUpperCase()}: ${a.message}`}</Msg>) : <Msg type="ok">No open alerts.</Msg>}
      <SectionTitle>Users and traffic</SectionTitle>
      <Card>
        <Row label="Registered students" value={String(h.users.students)} />
        <Row label="Active users (last 5 min)" value={String(s.activeUsers)} />
        <Row label="Peak active users (30 days)" value={String(Math.max(h.traffic30d.peakActiveUsers, s.peakActiveUsers))} />
        <Row label="Requests last minute" value={String(s.requestsLastMinute)} />
        <Row label="Requests (30 days)" value={String(h.traffic30d.requests)} />
        <Row label="Average / p95 response (5 min)" value={`${ms(s.last5min.avgMs)} / ${ms(s.last5min.p95Ms)}`} />
        <Row label="Server error rate (5 min)" value={`${(s.last5min.errorRate * 100).toFixed(2)}%`} />
        <Row label="Peak requests in progress" value={String(Math.max(h.traffic30d.peakInflight, s.peakInflight))} />
      </Card>
      <SectionTitle>Server</SectionTitle>
      <Card>
        <Row label="Status" value={s.status} />
        <Row label="Uptime" value={`${Math.floor(s.uptimeSec / 3600)} h ${Math.floor((s.uptimeSec % 3600) / 60)} min`} />
        <Row label="CPU (this process)" value={`${s.process.cpuPct}%`} />
        <Row label="Memory (this process)" value={mb(s.process.rssMb)} />
        <Row label="Machine memory free" value={`${mb(s.process.systemFreeMb)} of ${mb(s.process.systemTotalMb)}`} />
        <Row label="Password-hash queue" value={String(s.hashQueue)} />
      </Card>
      <SectionTitle>Database</SectionTitle>
      <Card>
        <Row label="Status" value={h.database.status} />
        <Row label="Storage used" value={`${mb(h.database.sizeMb)} of ${mb(h.database.storageLimitMb)}`} />
        <Row label="Connections (all clients)" value={`${h.database.connections} of ${h.database.maxConnections}`} />
        <Row label="App pool in use / waiting" value={`${h.database.pool.total - h.database.pool.idle} of ${h.database.pool.max} / ${h.database.pool.waiting}`} />
      </Card>
      <SectionTitle>Email and background jobs</SectionTitle>
      <Card>
        <Row label="SMTP configured" value={h.email.smtpConfigured ? 'Yes' : 'No: emails are waiting'} />
        <Row label="Sent / failed (24 h)" value={`${h.email.sent_24h} / ${h.email.failed_24h}`} />
        <Row label="Daily quota used" value={`${h.email.sent_24h} of ${h.email.dailyQuota}`} />
        <Row label="Emails waiting" value={String(h.email.emails_waiting)} />
        <Row label="Jobs queued / running" value={`${h.email.queued} / ${h.email.running}`} />
        <Row label="Failed jobs (7 days)" value={String(h.email.failed_7d)} />
        <Row label="Oldest waiting job" value={`${h.email.oldest_wait_s} s`} />
      </Card>
      <SectionTitle>API keys</SectionTitle>
      <Card>
        <Row label="Active keys" value={String(h.apiKeys.active)} />
        <Row label="Key requests today" value={String(h.apiKeys.requests_today)} />
      </Card>
      <SectionTitle>Recent errors</SectionTitle>
      {h.recentErrors.length === 0 ? <Text style={{ color: colors.muted, marginBottom: 12 }}>None recorded.</Text> : h.recentErrors.slice(0, 10).map((e, i) => (
        <Card key={i}><Text style={{ color: colors.brandInk, fontWeight: '700' }}>{e.route}</Text><Text style={{ color: colors.text }}>{e.message}</Text><Text style={{ color: colors.muted }}>{when(e.created_at)}</Text></Card>
      ))}
    </Screen>
  );
}

/* ---------------- Security: audit log and sign-ins ---------------- */
export function SecurityScreen() {
  const [tab, setTab] = useState('audit');
  return (
    <Screen>
      <Title eyebrow="Owner only">Security</Title>
      <Choice options={[{ value: 'audit', label: 'Audit log' }, { value: 'logins', label: 'Sign-ins' }, { value: 'failed', label: 'Failed sign-ins' }]} value={tab} onChange={setTab} />
      {tab === 'audit' ? (
        <PagedTable key="audit" endpoint="/admin/audit" columns={[
          { key: 'created_at', label: 'When', width: 150, value: (r) => when(r.created_at) }, { key: 'actor', label: 'Who', width: 110 },
          { key: 'action', label: 'Action', width: 170 }, { key: 'target_type', label: 'Target', width: 140, value: (r) => `${r.target_type || ''} ${r.target_id ? r.target_id.slice(0, 8) : ''}` },
          { key: 'ip', label: 'IP', width: 120 }, { key: 'details', label: 'Details', width: 220, value: (r) => (r.details && Object.keys(r.details).length ? JSON.stringify(r.details) : '') }
        ]} />
      ) : (
        <PagedTable key={tab} endpoint="/admin/logins" fixed={tab === 'failed' ? { failed: 'yes' } : {}} columns={[
          { key: 'created_at', label: 'When', width: 150, value: (r) => when(r.created_at) }, { key: 'full_name', label: 'Account', width: 150, value: (r) => r.full_name ? `${r.full_name} (${r.student_id || 'admin'})` : 'Unknown email' },
          { key: 'success', label: 'Result', width: 90, value: (r) => (r.success ? 'Success' : 'Failed') }, { key: 'reason', label: 'Detail', width: 140 },
          { key: 'new_device', label: 'New device', width: 90, value: (r) => (r.new_device ? 'Yes' : '') }, { key: 'ip', label: 'IP', width: 120 }
        ]} />
      )}
    </Screen>
  );
}

/* ---------------- API keys ---------------- */
export function ApiKeysScreen() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState({ name: '', scopes: [], expiresDays: '90' });
  const [created, setCreated] = useState(null);
  const [msg, setMsg] = useState('');
  const load = useCallback(() => api('GET', '/admin/api-keys').then(setData).catch((e) => setMsg(e.message)), []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const toggleScope = (s) => setForm((f) => ({ ...f, scopes: f.scopes.includes(s) ? f.scopes.filter((x) => x !== s) : [...f.scopes, s] }));
  async function create() {
    setMsg('');
    try {
      const k = await api('POST', '/admin/api-keys', { name: form.name, scopes: form.scopes, expiresDays: Number(form.expiresDays) });
      setCreated(k); setForm({ name: '', scopes: [], expiresDays: '90' }); load();
    } catch (e) { setMsg(e.message); }
  }
  return (
    <Screen>
      <Title eyebrow="Owner only">API keys</Title>
      <Text style={{ color: colors.muted, marginBottom: 12 }}>Keys for your own backend services and integrations. Students never need a key. A key is shown once; the server keeps only a hash.</Text>
      <Msg type="err">{msg}</Msg>
      {created ? (
        <Card style={{ borderColor: colors.accent }}>
          <Text style={{ color: colors.brandInk, fontWeight: '700', marginBottom: 6 }}>Copy this key now. It will not be shown again.</Text>
          <Text selectable style={{ fontFamily: Platform.OS === 'android' ? 'monospace' : undefined, color: colors.text }}>{created.key}</Text>
          <Button title="I have copied it" variant="ghost" onPress={() => setCreated(null)} style={{ marginTop: 10 }} />
        </Card>
      ) : null}
      <Card>
        <Field label="Key name" value={form.name} onChangeText={(v) => setForm((f) => ({ ...f, name: v }))} placeholder="Website enquiry form" />
        <Text style={{ color: colors.text, fontWeight: '600', marginBottom: 8 }}>Permissions</Text>
        {Object.entries(data?.scopes || {}).map(([s, d]) => (
          <Pressable key={s} onPress={() => toggleScope(s)} style={{ flexDirection: 'row', gap: 10, alignItems: 'center', marginBottom: 8 }} accessibilityRole="checkbox" accessibilityState={{ checked: form.scopes.includes(s) }}>
            <View style={{ width: 22, height: 22, borderRadius: 4, borderWidth: 2, borderColor: colors.brand, backgroundColor: form.scopes.includes(s) ? colors.brand : '#FFF' }} />
            <Text style={{ color: colors.text, flex: 1 }}>{s}: {d}</Text>
          </Pressable>
        ))}
        <Field label="Expires after (days, 0 = never)" value={form.expiresDays} onChangeText={(v) => setForm((f) => ({ ...f, expiresDays: v.replace(/\D/g, '') }))} keyboardType="number-pad" />
        <Button title="Create key" onPress={create} disabled={!form.name || !form.scopes.length} />
      </Card>
      <SectionTitle>Keys</SectionTitle>
      {!data ? <Skeleton lines={3} /> : data.items.length === 0 ? <Text style={{ color: colors.muted }}>No keys yet.</Text> : null}
      {(data?.items || []).map((k) => (
        <Card key={k.id}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ color: colors.brandInk, fontWeight: '700' }}>{k.name}</Text>
            <Pill tone={k.state === 'active' ? 'good' : 'muted'}>{k.state}</Pill>
          </View>
          <Text style={{ color: colors.muted, marginBottom: 6 }}>{k.display}</Text>
          <Row label="Scopes" value={k.scopes.join(', ')} />
          <Row label="Last used" value={when(k.lastUsedAt)} />
          <Row label="Expires" value={k.expiresAt ? day(k.expiresAt) : 'Never'} />
          <Row label="Requests / denied (7 days)" value={`${k.requests7d} / ${k.denied7d}`} />
          {k.suspicious ? <Msg type="err">Many denied requests: someone may be guessing this key or using it without permission.</Msg> : null}
          {k.state === 'active' ? (
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
              <SmallButton title="Rotate (24 h overlap)" onPress={async () => { try { setCreated(await api('POST', `/admin/api-keys/${k.id}/rotate`, { graceHours: 24 })); load(); } catch (e) { setMsg(e.message); } }} />
              <SmallButton title="Revoke now" tone="bad" onPress={() => confirm('Revoke key', `“${k.name}” stops working immediately.`, async () => { await api('DELETE', `/admin/api-keys/${k.id}`); load(); })} />
            </View>
          ) : null}
        </Card>
      ))}
      <Button title="Emergency: revoke every key" variant="ghost" style={{ borderColor: colors.bad, marginTop: 8 }}
        onPress={() => confirm('Revoke every API key', 'Every integration stops working at once. Use this if a key may have leaked.', async () => { const r = await api('POST', '/admin/api-keys/revoke-all', { confirm: 'REVOKE ALL' }); setMsg(`${r.revoked} keys revoked.`); load(); })} />
    </Screen>
  );
}

/* ---------------- Settings ---------------- */
const SETTING_LABELS = {
  referral_program_enabled: 'Referral programme on (codes accepted at sign-up)',
  require_verified_email_for_approval: 'Approve referrals only after the new student confirms their email',
  notify_admin_on_registration: 'Email me a summary of new registrations (every 15 minutes)'
};
export function SettingsScreen() {
  const [settings, setSettings] = useState(null);
  const [email, setEmail] = useState(null);
  const [mfa, setMfa] = useState(null);
  const [notice, setNotice] = useState({ title: '', body: '', audience: 'all' });
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');
  const load = useCallback(() => {
    api('GET', '/admin/settings').then(setSettings).catch((e) => setMsg(e.message));
    api('GET', '/admin/email/status').then(setEmail).catch(() => {});
    api('GET', '/admin/mfa').then(setMfa).catch(() => {});
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const run = async (name, fn) => { setBusy(name); setMsg(''); try { setMsg(await fn()); } catch (e) { setMsg(e.message); } finally { setBusy(''); } };
  return (
    <Screen>
      <Title eyebrow="Owner only">Settings</Title>
      <Msg type="info">{msg}</Msg>
      <SectionTitle>Service for students</SectionTitle>
      <Card style={settings?.service_paused ? { borderColor: colors.bad } : null}>
        {!settings ? <Skeleton lines={2} /> : (
          <>
            <Row label="Status" value={settings.service_paused || settings.service_paused_by_environment ? 'PAUSED: students cannot use the app' : 'Running'} />
            {settings.service_paused_by_environment ? <Msg type="err">Paused by SERVICE_PAUSED on the server. Remove that setting in Render to resume.</Msg> : null}
            <Field label="Message students see while paused" value={settings.service_paused_message || ''} multiline maxLength={300}
              onChangeText={(v) => setSettings((s) => ({ ...s, service_paused_message: v }))} />
            <Text style={{ color: colors.muted, marginBottom: 10 }}>Pausing blocks students from logging in, registering and using the app. You keep full access, and no data is deleted. Resume any time.</Text>
            {settings.service_paused ? (
              <Button title="Resume service" variant="accent" loading={busy === 'pause'}
                onPress={() => run('pause', async () => { await api('PATCH', '/admin/settings', { service_paused: false }); setSettings((s) => ({ ...s, service_paused: false })); return 'Service resumed. Students can use the app again.'; })} />
            ) : (
              <Button title="Pause service for students" variant="ghost" style={{ borderColor: colors.bad }} loading={busy === 'pause'}
                onPress={() => confirm('Pause the service', 'Every student will be blocked until you resume. Continue?', () => run('pause', async () => {
                  await api('PATCH', '/admin/settings', { service_paused: true, service_paused_message: settings.service_paused_message });
                  setSettings((s) => ({ ...s, service_paused: true })); return 'Service paused for students.';
                }))} />
            )}
          </>
        )}
      </Card>
      <SectionTitle>Referral programme</SectionTitle>
      <Card>
        {!settings ? <Skeleton lines={3} /> : Object.entries(SETTING_LABELS).map(([k, label]) => (
          <Pressable key={k} onPress={() => run(k, async () => { const v = !settings[k]; await api('PATCH', '/admin/settings', { [k]: v }); setSettings((s) => ({ ...s, [k]: v })); return 'Setting saved.'; })}
            style={{ flexDirection: 'row', gap: 10, alignItems: 'center', marginBottom: 12 }} accessibilityRole="switch" accessibilityState={{ checked: Boolean(settings[k]) }}>
            <View style={{ width: 44, height: 26, borderRadius: 13, backgroundColor: settings[k] ? colors.brand : '#C9D3D1', justifyContent: 'center', padding: 3 }}>
              <View style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: '#FFF', alignSelf: settings[k] ? 'flex-end' : 'flex-start' }} />
            </View>
            <Text style={{ color: colors.text, flex: 1 }}>{label}</Text>
          </Pressable>
        ))}
      </Card>
      <SectionTitle>Email delivery</SectionTitle>
      <Card>
        {!email ? <Skeleton lines={2} /> : (
          <>
            <Row label="SMTP server" value={email.host || 'Not configured'} />
            <Row label="Sender" value={email.from || '—'} />
            <Row label="Login check" value={email.smtp.ok ? 'Working' : email.smtp.reason} />
            <Row label="Sent / failed (24 h)" value={`${email.queue.sent_24h} / ${email.queue.failed_24h}`} />
            <Button title="Send me a test email" variant="ghost" style={{ marginTop: 10 }} loading={busy === 'test'}
              onPress={() => run('test', async () => { const r = await api('POST', '/admin/email/test'); return `Test email delivered to ${r.to}.`; })} />
          </>
        )}
      </Card>
      <SectionTitle>Two-factor sign-in</SectionTitle>
      <Card>
        <Row label="Status" value={mfa ? (mfa.enabled ? `On since ${day(mfa.enabledAt)}` : 'Off') : '…'} />
        <Text style={{ color: colors.muted, marginTop: 8 }}>Lost your phone? The server owner can set ADMIN_MFA_RESET=true for one restart to clear it.</Text>
      </Card>
      <SectionTitle>Publish a notice</SectionTitle>
      <Card>
        <Field label="Title" value={notice.title} onChangeText={(v) => setNotice((n) => ({ ...n, title: v }))} />
        <Field label="Message" value={notice.body} onChangeText={(v) => setNotice((n) => ({ ...n, body: v }))} multiline />
        <Choice options={[{ value: 'all', label: 'Everyone' }, { value: 'students', label: 'Students' }, { value: 'staff', label: 'Admin only' }]} value={notice.audience} onChange={(v) => setNotice((n) => ({ ...n, audience: v }))} />
        <Button title="Publish" variant="accent" loading={busy === 'notice'} disabled={!notice.title || !notice.body}
          onPress={() => run('notice', async () => { await api('POST', '/notices', notice); setNotice({ title: '', body: '', audience: 'all' }); return 'Notice published.'; })} />
      </Card>
    </Screen>
  );
}
