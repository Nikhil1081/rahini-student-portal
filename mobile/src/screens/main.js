import React, { useCallback, useRef, useState } from 'react';
import { Alert, Linking, Platform, RefreshControl, Share, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { api } from '../api';
import { useAuth } from '../auth';
import { Button, Card, Choice, Field, LinkButton, Msg, PasswordField, Pill, Row, Screen, SectionTitle, Skeleton, Title, colors } from '../ui';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STATUS_LABEL = { new: 'New', contacted: 'Contacted', registered: 'Registered', enrolled: 'Enrolled', closed: 'Closed', pending: 'Pending', approved: 'Approved', rejected: 'Not approved' };
const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;

// Courses rarely change: the app ships with them so forms work instantly, even
// while the server is waking up, and refreshes them from the server once.
export const BUNDLED_COURSES = [
  { id: 'ddt', code: 'DDT', name: 'Diploma in Dialysis Technology', feeInr: 0 },
  { id: 'dmit', code: 'DMIT', name: 'Diploma in Medical Imaging Technology', feeInr: 0 },
  { id: 'dmlt', code: 'DMLT', name: 'Diploma in Medical Laboratory Technology', feeInr: 0 },
  { id: 'otat', code: 'OTAT', name: 'Operation Theatre & Anaesthesia Technology', feeInr: 0 }
];
const cache = { courses: null, notices: null };
let coursesRequest = null;
export async function getCourses() {
  if (cache.courses) return cache.courses;
  if (!coursesRequest) {
    coursesRequest = api('GET', '/courses', null, { auth: false })
      .then((c) => { cache.courses = c; return c; })
      .catch(() => BUNDLED_COURSES)
      .finally(() => { coursesRequest = null; });
  }
  return coursesRequest;
}

function shareReferral(user) {
  const message = `Join me at Rahini Paramedical College. Use my referral code ${user.referralCode} when you register in the student app.${user.referralLink ? `\n${user.referralLink}` : ''}`;
  Share.share({ message }).catch(() => {});
}

/* ---------- Home ---------- */
export function HomeScreen({ navigation }) {
  const { user, offline } = useAuth();
  const [notices, setNotices] = useState(cache.notices);
  const [refreshing, setRefreshing] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    try {
      const n = await api('GET', '/notices');
      cache.notices = n;
      setNotices(n);
      setErr('');
    } catch (e) {
      setErr(e.message);
    }
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function onRefresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  return (
    <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand} />}>
      <Title eyebrow="Welcome">Hello, {String(user.fullName || '').split(' ')[0]}</Title>
      {offline ? <Msg type="info">Showing saved details. The server is starting up or your connection is slow; pull down to retry.</Msg> : null}
      <Msg type="err">{err && !offline ? err : ''}</Msg>
      {!user.isAdmin && user.emailVerified === false ? (
        <Card style={{ borderColor: '#F0C987', backgroundColor: '#FFF8EC' }}>
          <Text style={{ color: '#7A4A00', marginBottom: 8 }}>Please confirm your email address. We sent you a link when you registered.</Text>
          <LinkButton title="Manage in Profile" onPress={() => navigation.navigate('Profile')} />
        </Card>
      ) : null}
      <Card>
        <Row label={user.isAdmin ? 'Account' : 'Student ID'} value={user.isAdmin ? 'Administrator' : user.studentId || '—'} />
        <Row label="Email" value={user.email} />
      </Card>
      {user.isAdmin || user.referralCode ? null : (
        <Card>
          <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 17, marginBottom: 6 }}>Refer a friend</Text>
          <Text style={{ color: colors.muted, marginBottom: 12 }}>Send the details of a friend who wants to join. You can follow them in your referral report.</Text>
          <Button title="Refer a friend" variant="accent" onPress={() => navigation.navigate('Refer')} />
        </Card>
      )}
      {user.isAdmin || !user.referralCode ? null : (
        <Card>
          <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 17, marginBottom: 6 }}>Your referral code</Text>
          <Text selectable style={{ fontSize: 26, fontWeight: '800', letterSpacing: 3, color: colors.brandInk, marginBottom: 8 }}>{user.referralCode || '—'}</Text>
          <Text style={{ color: colors.muted, marginBottom: 12 }}>Friends enter this code when they register. You can see who joined in “Refer a friend”.</Text>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button title="Share my code" variant="accent" onPress={() => shareReferral(user)} style={{ flex: 1 }} disabled={!user.referralCode} />
            <Button title="Refer a friend" variant="ghost" onPress={() => navigation.navigate('Refer')} style={{ flex: 1 }} />
          </View>
        </Card>
      )}
      <SectionTitle>Notices</SectionTitle>
      {notices === null ? <Skeleton lines={3} /> : null}
      {notices && notices.length === 0 ? <Text style={{ color: colors.muted }}>No notices yet.</Text> : null}
      {(notices || []).map((n) => (
        <Card key={n.id}>
          <Pill tone={n.audience === 'all' ? 'soft' : 'muted'}>{n.audience === 'all' ? 'For everyone' : n.audience === 'students' ? 'Students' : 'Admin only'}</Pill>
          <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 16, marginBottom: 4 }}>{n.title}</Text>
          <Text style={{ color: colors.text, lineHeight: 22 }}>{n.body}</Text>
        </Card>
      ))}
    </Screen>
  );
}

/* ---------- Refer ---------- */
export function ReferScreen() {
  const { user } = useAuth();
  const [courses, setCourses] = useState(cache.courses || BUNDLED_COURSES);
  const [leads, setLeads] = useState(null);
  const [mine, setMine] = useState(null);
  const [form, setForm] = useState({ friendName: '', friendMobile: '', friendEmail: '', courseId: '', note: '' });
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const idemKey = useRef(null);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  const load = useCallback(() => {
    getCourses().then(setCourses).catch(() => {});
    api('GET', '/me/referral-report').then((r) => setLeads(r.items)).catch(() => setLeads([]));
    api('GET', '/me/referrals').then(setMine).catch(() => setMine({ summary: { total: 0, approved: 0, pending: 0 }, items: [] }));
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function submit() {
    setErr('');
    if (form.friendName.trim().length < 2) return setErr("Enter your friend's full name.");
    if (!form.friendMobile.replace(/[\s-]/g, '').match(/^\+?\d{10,13}$/)) return setErr('Enter a mobile number with 10 to 13 digits.');
    if (form.friendEmail && !EMAIL_RE.test(form.friendEmail.trim())) return setErr('Enter a valid email address or leave it blank.');
    if (!form.courseId) return setErr('Choose a course.');
    setBusy(true);
    idemKey.current = idemKey.current || `lead-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    try {
      const data = await api('POST', '/referrals', form, { idempotent: true, idempotencyKey: idemKey.current });
      setPending({ id: data.referral.id, url: data.whatsappUrl });
      setForm({ friendName: '', friendMobile: '', friendEmail: '', courseId: '', note: '' });
      idemKey.current = null;
      load();
    } catch (e) {
      setErr(e.message);
      if (e.status && e.status < 500) idemKey.current = null;
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Title eyebrow="Students Corner">Refer a friend</Title>
      {user.referralCode ? <Card>
        <Text style={{ color: colors.muted }}>Your code</Text>
        <Text selectable style={{ fontSize: 22, fontWeight: '800', letterSpacing: 3, color: colors.brandInk }}>{user.referralCode}</Text>
        {mine ? (
          <View style={{ marginTop: 10 }}>
            <Row label="Friends who registered" value={String(mine.summary.total)} />
            <Row label="Approved" value={String(mine.summary.approved)} />
            <Row label="Waiting for review" value={String(mine.summary.pending)} />
          </View>
        ) : <Skeleton lines={2} />}
        <Button title="Share my code" variant="accent" onPress={() => shareReferral(user)} style={{ marginTop: 12 }} />
      </Card> : null}

      <SectionTitle>Send a friend's details</SectionTitle>
      <Msg type="err">{err}</Msg>
      {pending ? (
        <Card>
          <Text style={{ color: colors.brandInk, fontWeight: '700', marginBottom: 6 }}>Referral saved</Text>
          <Text style={{ color: colors.muted, marginBottom: 12 }}>You can also send the details to the admissions team on WhatsApp.</Text>
          <Button title="Send on WhatsApp" variant="accent" onPress={() => Linking.openURL(pending.url)} />
        </Card>
      ) : null}
      <Card>
        <Field label="Friend's full name" value={form.friendName} onChangeText={set('friendName')} autoCapitalize="words" />
        <Field label="Friend's mobile number" value={form.friendMobile} onChangeText={set('friendMobile')} keyboardType="phone-pad" />
        <Field label="Friend's email (optional)" value={form.friendEmail} onChangeText={set('friendEmail')} keyboardType="email-address" />
        <Text style={{ color: colors.text, fontWeight: '600', marginBottom: 8 }}>Interested course</Text>
        <Choice options={courses.map((c) => ({ value: c.id, label: c.code }))} value={form.courseId} onChange={set('courseId')} />
        <Field label="Note (optional)" value={form.note} onChangeText={set('note')} multiline maxLength={500} />
        <Button title="Send referral" onPress={submit} loading={busy} />
      </Card>

      {user.referralCode ? (<>
      <SectionTitle>Friends who registered with your code</SectionTitle>
      {mine === null ? <Skeleton lines={2} /> : mine.items.length === 0 ? <Text style={{ color: colors.muted, marginBottom: 8 }}>No one yet.</Text> : null}
      {(mine?.items || []).map((r) => (
        <Card key={r.id}>
          <Text style={{ color: colors.brandInk, fontWeight: '700' }}>{r.firstName}</Text>
          <Text style={{ color: colors.muted, marginTop: 2 }}>Registered {new Date(r.registeredAt).toLocaleDateString('en-IN')}</Text>
          <View style={{ marginTop: 8 }}><Pill tone={r.status === 'approved' ? 'good' : r.status === 'rejected' ? 'muted' : 'soft'}>{STATUS_LABEL[r.status]}</Pill></View>
        </Card>
      ))}
      </>) : null}

      <SectionTitle>Details you sent: your referral report</SectionTitle>
      <Text style={{ color: colors.muted, marginBottom: 8 }}>Only the friends you referred. The college updates the status.</Text>
      {leads === null ? <Skeleton lines={2} /> : leads.length === 0 ? <Text style={{ color: colors.muted }}>You have not sent any yet.</Text> : null}
      {(leads || []).map((r, i) => (
        <Card key={r.key}>
          <Text style={{ color: colors.brandInk, fontWeight: '700' }}>{i + 1}. {r.name}</Text>
          <Text style={{ color: colors.text, marginTop: 2 }}>{[r.email, r.phone].filter(Boolean).join(' · ') || '—'}</Text>
          <Text style={{ color: colors.muted, marginTop: 2 }}>{r.interestedCourse || '—'} · referred {new Date(r.referralAt).toLocaleDateString('en-GB')}</Text>
          <View style={{ marginTop: 8 }}><Pill tone={r.status === 'Registered' ? 'good' : r.status.startsWith('Not') ? 'muted' : 'soft'}>{r.status}</Pill></View>
        </Card>
      ))}
    </Screen>
  );
}

/* ---------- Courses ---------- */
export function CoursesScreen() {
  const [courses, setCourses] = useState(cache.courses || BUNDLED_COURSES);
  const [err, setErr] = useState('');
  useFocusEffect(useCallback(() => { getCourses().then(setCourses).catch((e) => setErr(e.message)); }, []));
  return (
    <Screen>
      <Title eyebrow="Diploma courses">Our programmes</Title>
      <Msg type="err">{err}</Msg>
      {courses === null ? <Skeleton lines={4} /> : null}
      {(courses || []).map((c) => (
        <Card key={c.id}>
          <Pill>{c.code}</Pill>
          <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 16, marginBottom: 4 }}>{c.name}</Text>
          <Text style={{ color: colors.muted }}>{c.feeInr ? `Fee: ${inr(c.feeInr)}` : 'Fee: confirm with the admissions office'}</Text>
        </Card>
      ))}
      <Text style={{ color: colors.muted, marginTop: 4 }}>Duration, eligibility and fees: confirm with the admissions office before you apply.</Text>
    </Screen>
  );
}

/* ---------- Fees ---------- */
export function FeesScreen() {
  const { user } = useAuth();
  const [payments, setPayments] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useFocusEffect(useCallback(() => { api('GET', '/payments').then(setPayments).catch((e) => { setErr(e.message); setPayments([]); }); }, []));
  async function payFee() {
    setErr('');
    setBusy(true);
    try { await api('POST', '/payments/order'); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  return (
    <Screen>
      <Title eyebrow="Fees">Fee payments</Title>
      <Msg type="err">{err}</Msg>
      <Card>
        <Row label="Course" value={user.courseId ? user.courseId.toUpperCase() : 'Not set'} />
        <Row label="Payments made" value={payments ? String(payments.filter((p) => p.status === 'paid').length) : '…'} />
        <View style={{ marginTop: 14 }}><Button title="Pay course fee" variant="accent" onPress={payFee} loading={busy} /></View>
      </Card>
      <SectionTitle>History</SectionTitle>
      {payments === null ? <Skeleton lines={2} /> : payments.length === 0 ? <Text style={{ color: colors.muted }}>No payments yet.</Text> : null}
      {(payments || []).map((p) => (
        <Card key={p.id}>
          <Text style={{ color: colors.brandInk, fontWeight: '700' }}>{inr(p.amountInr)} · {p.courseCode}</Text>
          <Text style={{ color: colors.muted, marginTop: 2 }}>{new Date(p.createdAt).toLocaleDateString('en-IN')}</Text>
          <View style={{ marginTop: 8 }}><Pill tone={p.status === 'paid' ? 'good' : 'muted'}>{p.status}</Pill></View>
        </Card>
      ))}
    </Screen>
  );
}

/* ---------- Profile ---------- */
export function ProfileScreen() {
  const { user, refresh, signOut, signIn } = useAuth();
  const [fullName, setFullName] = useState(user.fullName);
  const [mobile, setMobile] = useState(user.mobile || '');
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');

  async function run(name, fn) {
    setErr(''); setOk(''); setBusy(name);
    try { await fn(); } catch (e) { setErr(e.message); } finally { setBusy(''); }
  }
  const save = () => run('save', async () => { await api('PATCH', '/me', { fullName, mobile }); await refresh(); setOk('Profile updated.'); });
  const resend = () => run('verify', async () => { const r = await api('POST', '/auth/verify-email/resend'); setOk(r.message); });
  const changePw = () => run('pw', async () => {
    if (pw.next !== pw.confirm) throw new Error('New passwords do not match.');
    const r = await api('POST', '/me/password', { currentPassword: pw.current, newPassword: pw.next });
    await signIn({ ...r, user });
    setPw({ current: '', next: '', confirm: '' });
    setOk(r.message);
  });

  function confirmLogout() {
    if (Platform.OS === 'web') { if (window.confirm('Do you want to log out?')) signOut(); return; }
    Alert.alert('Log out', 'Do you want to log out?', [{ text: 'Cancel', style: 'cancel' }, { text: 'Log out', style: 'destructive', onPress: signOut }]);
  }

  return (
    <Screen>
      <Title eyebrow="Account">Your profile</Title>
      <Msg type="err">{err}</Msg>
      <Msg type="ok">{ok}</Msg>
      <Card>
        <Field label="Full name" value={fullName} onChangeText={setFullName} autoCapitalize="words" />
        <Field label="Mobile number" value={mobile} onChangeText={setMobile} keyboardType="phone-pad" />
        <Row label="Email" value={user.email} />
        <Row label="Email confirmed" value={user.emailVerified ? 'Yes' : 'Not yet'} />
        {!user.isStaff && !user.isAdmin ? <Row label="Student ID" value={user.studentId || '—'} /> : null}
        <View style={{ marginTop: 14 }}><Button title="Save changes" onPress={save} loading={busy === 'save'} /></View>
        {!user.emailVerified ? <Button title="Resend confirmation email" variant="ghost" onPress={resend} loading={busy === 'verify'} style={{ marginTop: 10 }} /> : null}
      </Card>
      <SectionTitle>Change password</SectionTitle>
      <Card>
        <PasswordField label="Current password" value={pw.current} onChangeText={(v) => setPw((p) => ({ ...p, current: v }))} autoComplete="password" />
        <PasswordField label="New password" value={pw.next} onChangeText={(v) => setPw((p) => ({ ...p, next: v }))} strength autoComplete="password-new" />
        <PasswordField label="Confirm new password" value={pw.confirm} onChangeText={(v) => setPw((p) => ({ ...p, confirm: v }))} autoComplete="password-new" />
        <Button title="Change password" onPress={changePw} loading={busy === 'pw'} disabled={!pw.current || !pw.next} />
      </Card>
      {/* Everyone stays signed in until they choose to log out. */}
      <Button title="Log out" variant="ghost" onPress={confirmLogout} />
    </Screen>
  );
}
