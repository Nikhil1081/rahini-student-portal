import React, { useCallback, useState } from 'react';
import { Alert, Linking, Platform, Pressable, RefreshControl, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { api } from '../api';
import { isStaff, useAuth } from '../auth';
import { Button, Card, Choice, Field, Msg, Pill, Row, Screen, Title, colors } from '../ui';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STATUS_LABEL = { new: 'New', contacted: 'Contacted', enrolled: 'Enrolled', closed: 'Closed' };
const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;

/* ---------- Home ---------- */
export function HomeScreen({ navigation }) {
  const { user } = useAuth();
  const [notices, setNotices] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    setErr('');
    try {
      setNotices(await api('GET', '/notices'));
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
      <Title eyebrow="Welcome">Hello, {user.fullName.split(' ')[0]}</Title>
      <Msg type="err">{err}</Msg>
      <Card>
        <Row label="Student ID" value={user.studentId || 'Staff account'} />
        <Row label="Email" value={user.email} />
        <Row label="Status" value="Registered" />
      </Card>
      <Card>
        <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 17, marginBottom: 6 }}>Refer a friend</Text>
        <Text style={{ color: colors.muted, marginBottom: 12 }}>Know someone who would like a healthcare diploma? Send us their details.</Text>
        <Button title="Refer a friend" variant="accent" onPress={() => navigation.navigate('Refer')} />
      </Card>
      <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 18, marginVertical: 8 }}>Notices</Text>
      {notices.length === 0 ? <Text style={{ color: colors.muted }}>No notices yet.</Text> : null}
      {notices.map((n) => (
        <Card key={n.id}>
          <Pill tone={n.audience === 'all' ? 'soft' : 'muted'}>{n.audience === 'all' ? 'For everyone' : n.audience === 'students' ? 'Students' : 'Staff'}</Pill>
          <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 16, marginBottom: 4 }}>{n.title}</Text>
          <Text style={{ color: colors.text, lineHeight: 22 }}>{n.body}</Text>
        </Card>
      ))}
    </Screen>
  );
}

/* ---------- Refer ---------- */
export function ReferScreen() {
  const [courses, setCourses] = useState([]);
  const [mine, setMine] = useState([]);
  const [form, setForm] = useState({ friendName: '', friendMobile: '', friendEmail: '', courseId: '', note: '' });
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  useFocusEffect(useCallback(() => {
    api('GET', '/courses').then(setCourses).catch(() => {});
    api('GET', '/referrals').then(setMine).catch(() => {});
  }, []));

  async function submit() {
    setErr('');
    if (form.friendName.trim().length < 2) return setErr("Enter your friend's full name.");
    if (!form.friendMobile.replace(/[\s-]/g, '').match(/^\+?\d{10,13}$/)) return setErr('Enter a mobile number with 10 to 13 digits.');
    if (form.friendEmail && !EMAIL_RE.test(form.friendEmail.trim())) return setErr('Enter a valid email address or leave it blank.');
    if (!form.courseId) return setErr('Choose a course.');
    setBusy(true);
    try {
      const data = await api('POST', '/referrals', form);
      setPending({ id: data.referral.id, url: data.whatsappUrl });
      setForm({ friendName: '', friendMobile: '', friendEmail: '', courseId: '', note: '' });
      setMine(await api('GET', '/referrals'));
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Title eyebrow="Students Corner">Refer a friend</Title>
      <Msg type="err">{err}</Msg>
      {pending ? (
        <Card>
          <Text style={{ color: colors.brandInk, fontWeight: '700', marginBottom: 6 }}>Referral saved: {pending.id}</Text>
          <Text style={{ color: colors.muted, marginBottom: 12 }}>
            Send the details to the admissions team on WhatsApp. The lead reaches them when you press Send.
          </Text>
          <Button title="Send to admissions on WhatsApp" variant="accent" onPress={() => Linking.openURL(pending.url)} />
        </Card>
      ) : null}
      <Card>
        <Field label="Friend's full name" value={form.friendName} onChangeText={set('friendName')} />
        <Field label="Friend's mobile number" value={form.friendMobile} onChangeText={set('friendMobile')} keyboardType="phone-pad" />
        <Field label="Friend's email (optional)" value={form.friendEmail} onChangeText={set('friendEmail')} keyboardType="email-address" />
        <Text style={{ color: colors.text, fontWeight: '600', marginBottom: 8 }}>Interested course</Text>
        <Choice options={courses.map((c) => ({ value: c.id, label: c.code }))} value={form.courseId} onChange={set('courseId')} />
        <Field label="Note (optional)" value={form.note} onChangeText={set('note')} multiline />
        <Button title="Prepare referral" onPress={submit} loading={busy} />
      </Card>
      <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 18, marginVertical: 8 }}>Your referrals</Text>
      {mine.length === 0 ? <Text style={{ color: colors.muted }}>You have not referred anyone yet.</Text> : null}
      {mine.map((r) => (
        <Card key={r.id}>
          <Text style={{ color: colors.brandInk, fontWeight: '700' }}>{r.friendName}</Text>
          <Text style={{ color: colors.muted, marginTop: 2 }}>{r.courseCode} · {new Date(r.createdAt).toLocaleDateString('en-IN')}</Text>
          <View style={{ marginTop: 8, alignSelf: 'flex-start' }}><Pill>{STATUS_LABEL[r.status] || r.status}</Pill></View>
        </Card>
      ))}
    </Screen>
  );
}

/* ---------- Courses ---------- */
export function CoursesScreen() {
  const [courses, setCourses] = useState([]);
  const [err, setErr] = useState('');
  useFocusEffect(useCallback(() => {
    api('GET', '/courses').then(setCourses).catch((e) => setErr(e.message));
  }, []));
  return (
    <Screen>
      <Title eyebrow="Diploma courses">Our programmes</Title>
      <Msg type="err">{err}</Msg>
      {courses.map((c) => (
        <Card key={c.id}>
          <Pill>{c.code}</Pill>
          <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 16, marginBottom: 4 }}>{c.name}</Text>
          <Text style={{ color: colors.muted }}>
            {c.feeInr ? `Fee: ${inr(c.feeInr)}` : 'Fee: confirm with the admissions office'}
          </Text>
        </Card>
      ))}
      <Text style={{ color: colors.muted, marginTop: 4 }}>Duration, eligibility and fees: confirm with the admissions office before you apply.</Text>
    </Screen>
  );
}

/* ---------- Fees ---------- */
export function FeesScreen() {
  const { user } = useAuth();
  const [payments, setPayments] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [info, setInfo] = useState('');

  useFocusEffect(useCallback(() => {
    api('GET', '/payments').then(setPayments).catch((e) => setErr(e.message));
  }, []));

  async function payFee() {
    setErr('');
    setInfo('');
    setBusy(true);
    try {
      const order = await api('POST', '/payments/order');
      setInfo(`Payment order ${order.orderId} created for ${inr(order.amountPaise / 100)}. The Razorpay checkout opens here once the native payment SDK is added in the store build.`);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Title eyebrow="Fees">Fee payments</Title>
      <Msg type="err">{err}</Msg>
      <Msg type="ok">{info}</Msg>
      <Card>
        <Row label="Course" value={user.courseId ? user.courseId.toUpperCase() : 'Not set'} />
        <Row label="Payments made" value={String(payments.filter((p) => p.status === 'paid').length)} />
        <View style={{ marginTop: 14 }}>
          <Button title="Pay course fee" variant="accent" onPress={payFee} loading={busy} />
        </View>
      </Card>
      <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 18, marginVertical: 8 }}>History</Text>
      {payments.length === 0 ? <Text style={{ color: colors.muted }}>No payments yet.</Text> : null}
      {payments.map((p) => (
        <Card key={p.id}>
          <Text style={{ color: colors.brandInk, fontWeight: '700' }}>{inr(p.amountInr)} · {p.courseCode}</Text>
          <Text style={{ color: colors.muted, marginTop: 2 }}>{new Date(p.createdAt).toLocaleDateString('en-IN')}</Text>
          <View style={{ marginTop: 8, alignSelf: 'flex-start' }}><Pill tone={p.status === 'paid' ? 'good' : 'muted'}>{p.status}</Pill></View>
        </Card>
      ))}
    </Screen>
  );
}

/* ---------- Profile ---------- */
export function ProfileScreen() {
  const { user, refresh, signOut } = useAuth();
  const [fullName, setFullName] = useState(user.fullName);
  const [mobile, setMobile] = useState(user.mobile);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');

  async function save() {
    setErr('');
    setOk('');
    setBusy(true);
    try {
      await api('PATCH', '/me', { fullName, mobile });
      await refresh();
      setOk('Profile updated.');
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  function confirmLogout() {
    // Alert.alert does nothing on web, so use the browser's confirm dialog there.
    if (Platform.OS === 'web') {
      if (window.confirm('Do you want to log out of the portal?')) signOut();
      return;
    }
    Alert.alert('Log out', 'Do you want to log out of the portal?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Log out', style: 'destructive', onPress: signOut }
    ]);
  }

  return (
    <Screen>
      <Title eyebrow="Account">Your profile</Title>
      <Msg type="err">{err}</Msg>
      <Msg type="ok">{ok}</Msg>
      <Card>
        <Field label="Full name" value={fullName} onChangeText={setFullName} />
        <Field label="Mobile number" value={mobile} onChangeText={setMobile} keyboardType="phone-pad" />
        <Row label="Email" value={user.email} />
        <Row label="Student ID" value={user.studentId || '—'} />
        <View style={{ marginTop: 14 }}><Button title="Save changes" onPress={save} loading={busy} /></View>
      </Card>
      <Button title="Log out" variant="ghost" onPress={confirmLogout} />
    </Screen>
  );
}

/* ---------- Staff (admissions and admin) ---------- */
export function StaffScreen() {
  const { user } = useAuth();
  const [stats, setStats] = useState(null);
  const [leads, setLeads] = useState([]);
  const [notice, setNotice] = useState({ title: '', body: '', audience: 'all' });
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');

  const load = useCallback(async () => {
    setErr('');
    try {
      const [s, r] = await Promise.all([api('GET', '/admin/stats'), api('GET', '/referrals?scope=all')]);
      setStats(s);
      setLeads(r);
    } catch (e) {
      setErr(e.message);
    }
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function setStatus(id, status) {
    try {
      await api('PATCH', `/referrals/${id}`, { status });
      await load();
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

  return (
    <Screen>
      <Title eyebrow={user.role === 'admin' ? 'Admin' : 'Admissions'}>Staff console</Title>
      <Msg type="err">{err}</Msg>
      <Msg type="ok">{ok}</Msg>
      {stats ? (
        <Card>
          <Row label="Students" value={String(stats.students)} />
          <Row label="Referrals: new" value={String(stats.referralsByStatus.new)} />
          <Row label="Referrals: contacted" value={String(stats.referralsByStatus.contacted)} />
          <Row label="Referrals: enrolled" value={String(stats.referralsByStatus.enrolled)} />
          <Row label="Fees collected" value={inr(stats.feesCollectedInr)} />
        </Card>
      ) : null}

      <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 18, marginVertical: 8 }}>Referral leads</Text>
      {leads.length === 0 ? <Text style={{ color: colors.muted }}>No referrals yet.</Text> : null}
      {leads.map((r) => (
        <Card key={r.id}>
          <Text style={{ color: colors.brandInk, fontWeight: '700' }}>{r.friendName} · {r.courseCode}</Text>
          <Text style={{ color: colors.muted, marginTop: 2 }}>{r.friendMobile}</Text>
          <Text style={{ color: colors.muted, marginTop: 2 }}>Referred by {r.referrerName} ({r.referrerStudentId || 'staff'})</Text>
          {r.note ? <Text style={{ color: colors.text, marginTop: 6 }}>{r.note}</Text> : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
            {Object.keys(STATUS_LABEL).map((s) => (
              <Pressable key={s} onPress={() => setStatus(r.id, s)} accessibilityRole="button" style={{ borderWidth: 1, borderColor: colors.brand, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: r.status === s ? colors.brand : '#FFF' }}>
                <Text style={{ color: r.status === s ? '#FFF' : colors.brand, fontWeight: '600' }}>{STATUS_LABEL[s]}</Text>
              </Pressable>
            ))}
          </View>
        </Card>
      ))}

      <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 18, marginVertical: 8 }}>Publish a notice</Text>
      <Card>
        <Field label="Title" value={notice.title} onChangeText={(v) => setNotice((n) => ({ ...n, title: v }))} />
        <Field label="Message" value={notice.body} onChangeText={(v) => setNotice((n) => ({ ...n, body: v }))} multiline />
        <Text style={{ color: colors.text, fontWeight: '600', marginBottom: 8 }}>Audience</Text>
        <Choice
          options={[{ value: 'all', label: 'Everyone' }, { value: 'students', label: 'Students' }, { value: 'staff', label: 'Staff' }]}
          value={notice.audience}
          onChange={(v) => setNotice((n) => ({ ...n, audience: v }))}
        />
        <Button title="Publish" variant="accent" onPress={publish} disabled={!notice.title || !notice.body} />
      </Card>
    </Screen>
  );
}

export { isStaff };
