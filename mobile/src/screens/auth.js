import React, { useEffect, useRef, useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import { api } from '../api';
import { BUNDLED_COURSES, getCourses } from './main';
import { useAuth } from '../auth';
import { Button, Card, Choice, Field, Msg, PasswordField, Screen, Title, colors } from '../ui';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
import { LOGO_URI } from '../logo';
const logo = { uri: LOGO_URI, width: 327, height: 97 };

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
      const data = await api('POST', '/auth/login', { email: email.trim(), password }, { auth: false });
      if (data.mfaRequired) return navigation.navigate('Mfa', { mfaToken: data.mfaToken });
      await signIn(data);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Image source={logo} style={{ width: 218, height: 65, alignSelf: 'center', marginBottom: 16 }} resizeMode="contain" accessibilityLabel="Rahini Paramedical College" fadeDuration={0} />
      <Title eyebrow="Rahini Paramedical College">Student login</Title>
      <Card>
        <Msg type="err">{err}</Msg>
        <Field label="Email address" value={email} onChangeText={setEmail} keyboardType="email-address" autoComplete="email" textContentType="emailAddress" />
        <PasswordField label="Password" value={password} onChangeText={setPassword} autoComplete="password" textContentType="password" onSubmitEditing={submit} />
        <Button title="Log in" onPress={submit} loading={busy} disabled={!email || !password} />
      </Card>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Pressable onPress={() => navigation.navigate('Forgot')} hitSlop={10}><Text style={{ color: colors.brand, fontWeight: '600' }}>Forgot password?</Text></Pressable>
        <Pressable onPress={() => navigation.navigate('Register')} hitSlop={10}><Text style={{ color: colors.brand, fontWeight: '600' }}>New student? Register</Text></Pressable>
      </View>
    </Screen>
  );
}

/** Second step for the administrator: the 6-digit code from an authenticator app. */
export function MfaScreen({ route }) {
  const { signIn } = useAuth();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function submit() {
    setErr('');
    setBusy(true);
    try {
      const data = await api('POST', '/auth/mfa', { mfaToken: route.params.mfaToken, code: code.trim() }, { auth: false });
      await signIn(data);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Screen>
      <Title eyebrow="Administrator">Two-factor sign-in</Title>
      <Card>
        <Msg type="err">{err}</Msg>
        <Msg type="info">Open your authenticator app and enter the current 6-digit code for the Rahini Student Portal.</Msg>
        <Field label="6-digit code" value={code} onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad" maxLength={6} autoComplete="one-time-code" textContentType="oneTimeCode" />
        <Button title="Verify" onPress={submit} loading={busy} disabled={code.length !== 6} />
      </Card>
    </Screen>
  );
}

export function RegisterScreen({ navigation, route }) {
  const { signIn } = useAuth();
  const [courses, setCourses] = useState(BUNDLED_COURSES);
  const [form, setForm] = useState({ fullName: '', email: '', mobile: '', courseId: '', password: '', confirm: '', referralCode: route?.params?.code || '' });
  const [codeState, setCodeState] = useState(null); // null | 'checking' | 'valid' | 'invalid'
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const idemKey = useRef(`reg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    getCourses().then(setCourses).catch(() => {});
  }, []);

  useEffect(() => {
    const code = form.referralCode.trim().toUpperCase();
    if (!code) return setCodeState(null);
    if (code.length < 6) return setCodeState(null);
    setCodeState('checking');
    const t = setTimeout(() => {
      api('GET', `/referral-codes/${encodeURIComponent(code)}`, null, { auth: false })
        .then((r) => setCodeState(r.valid ? 'valid' : 'invalid')).catch(() => setCodeState(null));
    }, 500);
    return () => clearTimeout(t);
  }, [form.referralCode]);

  async function submit() {
    setErr('');
    if (form.fullName.trim().length < 2) return setErr('Enter your full name.');
    if (!EMAIL_RE.test(form.email.trim())) return setErr('Enter a valid email address.');
    if (!/^\+?\d{10,13}$/.test(form.mobile.replace(/[\s-]/g, ''))) return setErr('Enter a mobile number with 10 to 13 digits.');
    if (!form.courseId) return setErr('Choose a diploma course.');
    if (form.password.length < 8 || !/[A-Za-z]/.test(form.password) || !/\d/.test(form.password)) return setErr('Use a password of at least 8 characters, with a letter and a number.');
    if (form.password !== form.confirm) return setErr('Passwords do not match.');
    if (codeState === 'invalid') return setErr('That referral code was not found. Check it, or leave it empty.');
    if (!agree) return setErr('Please accept the terms to continue.');
    setBusy(true);
    try {
      const data = await api('POST', '/auth/register', {
        fullName: form.fullName, email: form.email, mobile: form.mobile, courseId: form.courseId,
        password: form.password, referralCode: form.referralCode.trim()
      }, { auth: false, idempotent: true, idempotencyKey: idemKey.current });
      await signIn(data);
    } catch (e) {
      setErr(e.message);
      if (e.status && e.status < 500) idemKey.current = `reg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Title eyebrow="Apply now">Create your account</Title>
      <Card>
        <Msg type="err">{err}</Msg>
        <Field label="Full name" value={form.fullName} onChangeText={set('fullName')} autoComplete="name" autoCapitalize="words" />
        <Field label="Email address" value={form.email} onChangeText={set('email')} keyboardType="email-address" autoComplete="email" />
        <Field label="Mobile number" value={form.mobile} onChangeText={set('mobile')} keyboardType="phone-pad" autoComplete="tel" hint="Include the country code if you are outside India." />
        <Text style={{ color: colors.text, fontWeight: '600', marginBottom: 8 }}>Diploma course</Text>
        <Choice options={courses.map((c) => ({ value: c.id, label: c.code }))} value={form.courseId} onChange={set('courseId')} />
        <Field label="Referral code (optional)" value={form.referralCode} onChangeText={(v) => set('referralCode')(v.toUpperCase())} autoCapitalize="characters" maxLength={12}
          hint={codeState === 'valid' ? 'Referral code found.' : codeState === 'invalid' ? 'This code was not found.' : codeState === 'checking' ? 'Checking the code…' : 'From the friend who referred you, if any.'} />
        <PasswordField label="Password" value={form.password} onChangeText={set('password')} strength autoComplete="password-new" textContentType="newPassword" />
        <PasswordField label="Confirm password" value={form.confirm} onChangeText={set('confirm')} autoComplete="password-new"
          hint={form.confirm ? (form.confirm === form.password ? 'Passwords match.' : 'Passwords do not match.') : undefined} />
        <Pressable onPress={() => setAgree(!agree)} accessibilityRole="checkbox" accessibilityState={{ checked: agree }} style={{ flexDirection: 'row', gap: 10, marginBottom: 16, alignItems: 'center' }} hitSlop={6}>
          <View style={{ width: 24, height: 24, borderRadius: 4, borderWidth: 2, borderColor: colors.brand, backgroundColor: agree ? colors.brand : '#FFF' }} />
          <Text style={{ color: colors.text, flex: 1 }}>I agree to the terms and privacy policy of Rahini Paramedical College.</Text>
        </Pressable>
        <Button title="Create account" variant="accent" onPress={submit} loading={busy} />
      </Card>
      <Pressable onPress={() => navigation.navigate('Login')} hitSlop={10}><Text style={{ color: colors.brand, fontWeight: '600' }}>Already registered? Log in</Text></Pressable>
    </Screen>
  );
}

export function ForgotScreen({ navigation }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (!wait) return undefined;
    const t = setTimeout(() => setWait((w) => Math.max(0, w - 1)), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  async function submit() {
    setErr('');
    if (!EMAIL_RE.test(email.trim())) return setErr('Enter a valid email address.');
    setBusy(true);
    try {
      const data = await api('POST', '/auth/forgot', { email: email.trim() }, { auth: false });
      setMsg(data.message);
      setWait(data.cooldownSeconds || 60);
    } catch (e) {
      setErr(e.message);
      if (e.retryAfter) setWait(e.retryAfter);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Title eyebrow="Account">Forgot password</Title>
      <Card>
        <Msg type="err">{err}</Msg>
        <Msg type={msg ? 'ok' : 'info'}>{msg || 'Enter the email you registered with. We will email you a link to choose a new password.'}</Msg>
        <Field label="Email address" value={email} onChangeText={setEmail} keyboardType="email-address" autoComplete="email" />
        <Button title={wait ? `Send again in ${wait} s` : msg ? 'Send the link again' : 'Email me a reset link'} onPress={submit} loading={busy} disabled={wait > 0} />
      </Card>
      {msg ? <Msg type="info">Open the email on this phone and tap the link. It works once and expires in 15 minutes. Check your spam folder if it does not arrive.</Msg> : null}
      <Button title="Back to login" variant="ghost" onPress={() => navigation.navigate('Login')} />
    </Screen>
  );
}
