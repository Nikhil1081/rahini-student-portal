import React, { useEffect, useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import { api } from '../api';
import { useAuth } from '../auth';
import { Button, Card, Choice, Field, Msg, Screen, Title, colors } from '../ui';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function LoginScreen({ navigation }) {
  const { signIn } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function submit() {
    setErr('');
    setBusy(true);
    try {
      const data = await api('POST', '/auth/login', { email: email.trim(), password });
      await signIn(data.token, data.user);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Image source={require('../../assets/logo.png')} style={{ width: 218, height: 65, alignSelf: 'center', marginBottom: 16 }} resizeMode="contain" accessibilityLabel="Rahini Paramedical College" />
      <Title eyebrow="Rahini Paramedical College">Student login</Title>
      <Card>
        <Msg type="err">{err}</Msg>
        <Field label="Email address" value={email} onChangeText={setEmail} keyboardType="email-address" autoComplete="email" />
        <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="password" />
        <Button title="Log in" onPress={submit} loading={busy} disabled={!email || !password} />
      </Card>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Pressable onPress={() => navigation.navigate('Forgot')}><Text style={{ color: colors.brand, fontWeight: '600' }}>Forgot password?</Text></Pressable>
        <Pressable onPress={() => navigation.navigate('Register')}><Text style={{ color: colors.brand, fontWeight: '600' }}>New student? Register</Text></Pressable>
      </View>
    </Screen>
  );
}

export function RegisterScreen({ navigation }) {
  const { signIn } = useAuth();
  const [courses, setCourses] = useState([]);
  const [form, setForm] = useState({ fullName: '', email: '', mobile: '', courseId: '', password: '', confirm: '', referralCode: '' });
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    api('GET', '/courses').then(setCourses).catch(() => setErr('Could not load courses. Check your connection.'));
  }, []);

  async function submit() {
    setErr('');
    if (form.fullName.trim().length < 2) return setErr('Enter your full name.');
    if (!EMAIL_RE.test(form.email.trim())) return setErr('Enter a valid email address.');
    if (!form.courseId) return setErr('Choose a diploma course.');
    if (form.password !== form.confirm) return setErr('Passwords do not match.');
    if (!agree) return setErr('Please accept the terms to continue.');
    setBusy(true);
    try {
      const data = await api('POST', '/auth/register', {
        fullName: form.fullName,
        email: form.email,
        mobile: form.mobile,
        courseId: form.courseId,
        password: form.password,
        referralCode: form.referralCode.trim()
      });
      await signIn(data.token, data.user);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Title eyebrow="Apply now">Create your account</Title>
      <Card>
        <Msg type="err">{err}</Msg>
        <Field label="Full name" value={form.fullName} onChangeText={set('fullName')} autoComplete="name" />
        <Field label="Email address" value={form.email} onChangeText={set('email')} keyboardType="email-address" autoComplete="email" />
        <Field label="Mobile number" value={form.mobile} onChangeText={set('mobile')} keyboardType="phone-pad" hint="Include the country code if you are outside India." />
        <Text style={{ color: colors.text, fontWeight: '600', marginBottom: 8 }}>Diploma course</Text>
        <Choice
          options={courses.map((c) => ({ value: c.id, label: c.code }))}
          value={form.courseId}
          onChange={set('courseId')}
        />
        <Field label="Referral code (optional)" value={form.referralCode} onChangeText={set('referralCode')} autoCapitalize="characters" hint="The student ID of the friend who referred you, for example RPMC-2026-0001." />
        <Field label="Password" value={form.password} onChangeText={set('password')} secureTextEntry hint="At least 8 characters, with a letter and a number." />
        <Field label="Confirm password" value={form.confirm} onChangeText={set('confirm')} secureTextEntry />
        <Pressable onPress={() => setAgree(!agree)} accessibilityRole="checkbox" style={{ flexDirection: 'row', gap: 10, marginBottom: 16, alignItems: 'center' }}>
          <View style={{ width: 22, height: 22, borderRadius: 4, borderWidth: 2, borderColor: colors.brand, backgroundColor: agree ? colors.brand : '#FFF' }} />
          <Text style={{ color: colors.text, flex: 1 }}>I agree to the terms and privacy policy of Rahini Paramedical College.</Text>
        </Pressable>
        <Button title="Create account" variant="accent" onPress={submit} loading={busy} />
      </Card>
      <Pressable onPress={() => navigation.navigate('Login')}><Text style={{ color: colors.brand, fontWeight: '600' }}>Already registered? Log in</Text></Pressable>
    </Screen>
  );
}

export function ForgotScreen({ navigation }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [err, setErr] = useState('');

  async function submit() {
    setErr('');
    setMsg(null);
    if (!EMAIL_RE.test(email.trim())) return setErr('Enter a valid email address.');
    setBusy(true);
    try {
      const data = await api('POST', '/auth/forgot', { email: email.trim() });
      setMsg(data);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Title eyebrow="Account">Forgot password</Title>
      <Card>
        <Msg type="err">{err}</Msg>
        <Msg type="info">{msg ? msg.message : 'Enter the email you registered with. We will create a reset code for you.'}</Msg>
        {msg && msg.demoCode ? <Msg type="info">Demo mode: your code is {msg.demoCode}</Msg> : null}
        <Field label="Email address" value={email} onChangeText={setEmail} keyboardType="email-address" autoComplete="email" />
        <Button title="Send reset code" onPress={submit} loading={busy} />
      </Card>
      <Button title="I already have a code" variant="ghost" onPress={() => navigation.navigate('Reset')} />
    </Screen>
  );
}

export function ResetScreen({ navigation }) {
  const [form, setForm] = useState({ email: '', code: '', password: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  async function submit() {
    setErr('');
    if (form.password !== form.confirm) return setErr('Passwords do not match.');
    setBusy(true);
    try {
      const data = await api('POST', '/auth/reset', {
        email: form.email.trim(),
        code: form.code.trim(),
        password: form.password
      });
      setDone(data.message);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Title eyebrow="Account">Reset password</Title>
      <Card>
        <Msg type="err">{err}</Msg>
        <Msg type="ok">{done}</Msg>
        <Field label="Email address" value={form.email} onChangeText={set('email')} keyboardType="email-address" autoComplete="email" />
        <Field label="Reset code" value={form.code} onChangeText={set('code')} keyboardType="number-pad" maxLength={6} hint="The 6-digit code expires after 15 minutes." />
        <Field label="New password" value={form.password} onChangeText={set('password')} secureTextEntry />
        <Field label="Confirm new password" value={form.confirm} onChangeText={set('confirm')} secureTextEntry />
        <Button title="Set new password" onPress={submit} loading={busy} />
      </Card>
      {done ? <Button title="Go to login" variant="accent" onPress={() => navigation.navigate('Login')} /> : null}
    </Screen>
  );
}
