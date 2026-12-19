// Super-administrator tools (demo data, users and roles), two-factor sign-in
// for staff, and the forced password change after a temporary password.
import React, { useCallback, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Button, Card, Msg, PasswordField, Row, Screen, SectionTitle, Skeleton, Title, colors } from '../../ui';
import { SmallButton, copy, fmtDateTime } from './common';
import { MfaSetup } from '../admin';

const CHECK_LABELS = {
  exactly30Existing: 'Exactly 30 existing demo students',
  exactly300Referred: 'Exactly 300 referred demo students',
  exactly10Each: 'Exactly 10 referrals per existing student',
  total330: '330 demo student records in total',
  noDuplicates: 'No duplicate names, phone numbers or referral codes',
  referralsAfterReferrerRegistered: 'Every referral is dated after its referrer registered',
  demoLinkedOnlyToDemo: 'Demo records are linked only to demo records'
};

export function DemoDataScreen() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState('');
  const load = useCallback(() => api('GET', '/admin/demo-data').then(setD).catch((e) => setErr(e.message)), []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  async function run(name, fn) { setBusy(name); setErr(''); setOk(''); try { setOk(await fn()); await load(); } catch (e) { setErr(e.message); } finally { setBusy(''); } }
  return (
    <Screen>
      <Title eyebrow="Super administrator">Demo data</Title>
      <Msg type="info">Demonstration records are fictional (reserved example.com/example.org addresses and non-dialable +91 0000x numbers), flagged as demo, cannot sign in, never receive email, and are left out of real figures unless you choose Demo or All data.</Msg>
      <Msg type="err">{err}</Msg>
      <Msg type="ok">{ok}</Msg>
      {!d ? <Skeleton lines={6} /> : (
        <Card>
          <Row label="Existing demo students" value={String(d.counts.existing)} />
          <Row label="Referred demo students" value={String(d.counts.referred)} />
          <Row label="Referrals per student" value={`${d.counts.minPerReferrer}–${d.counts.maxPerReferrer}`} />
          <Row label="Real student accounts (untouched)" value={String(d.counts.realUsers)} />
          <Row label="Last generated" value={d.lastSeeded ? fmtDateTime(d.lastSeeded) : 'Never'} />
          <SectionTitle>Checks</SectionTitle>
          {Object.entries(d.checks).map(([k, v]) => <Text key={k} style={{ color: v ? colors.good : colors.bad, marginBottom: 4 }}>{v ? '✓' : '✗'} {CHECK_LABELS[k] || k}</Text>)}
        </Card>
      )}
      <Button title="Generate demo data (adds only what is missing)" loading={busy === 'seed'}
        onPress={() => run('seed', async () => { const r = await api('POST', '/admin/demo-data'); return `${r.created} records created. ${r.existing} existing and ${r.referred} referred demo students in place.`; })} />
      <SectionTitle>Remove demo data</SectionTitle>
      <Card>
        <Text style={{ color: colors.text, marginBottom: 8 }}>Deletes only records flagged as demo on the reserved demo domains. Real students are never touched. Finalized reports keep their frozen copies. Type DELETE DEMO DATA to confirm.</Text>
        <TextInput value={confirm} onChangeText={setConfirm} autoCapitalize="characters" placeholder="DELETE DEMO DATA"
          style={{ borderWidth: 1, borderColor: '#8AA4A1', borderRadius: 8, padding: 10, marginBottom: 10, color: colors.text }} />
        <Button title="Remove all demo data" variant="ghost" disabled={confirm !== 'DELETE DEMO DATA'} loading={busy === 'remove'}
          onPress={() => run('remove', async () => { const r = await api('DELETE', '/admin/demo-data', { confirm }); setConfirm(''); return `Removed ${r.removedUsers} demo accounts and ${r.removedReferrals} demo referrals.`; })} />
      </Card>
    </Screen>
  );
}

export function UsersScreen() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [temp, setTemp] = useState(null);
  const load = useCallback(() => api('GET', '/admin/users').then(setD).catch((e) => setErr(e.message)), []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  async function resetOwner(u) {
    setErr(''); setOk(''); setTemp(null);
    try {
      const r = await api('POST', `/admin/users/${u.id}/temp-password`);
      setTemp({ name: u.name, email: u.email, password: r.temporaryPassword });
      await copy(r.temporaryPassword).catch(() => {});
      load();
    } catch (e) { setErr(e.message); }
  }
  return (
    <Screen>
      <Title eyebrow="Super administrator">Users and roles</Title>
      <Msg type="err">{err}</Msg>
      <Msg type="ok">{ok}</Msg>
      {!d ? <Skeleton lines={5} /> : (
        <>
          {d.items.map((u) => (
            <Card key={u.id}>
              <Text style={{ color: colors.brandInk, fontWeight: '800', fontSize: 16 }}>{u.name}</Text>
              <Row label="Email" value={u.email} />
              <Row label="Role" value={u.accessRole === 'SUPER_ADMIN' ? 'SUPER_ADMIN (super administrator)' : 'COLLEGE_OWNER (Rahini College owner)'} />
              <Row label="Status" value={u.mustChangePassword ? 'Waiting for first sign-in (temporary password)' : u.invitationPending ? 'No password yet: use Reset password' : u.status} />
              <Row label="Two-factor sign-in" value={u.mfaEnabled ? 'On' : 'Off'} />
              <Row label="Last sign-in" value={u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : 'Never'} />
              {u.accessRole === 'COLLEGE_OWNER' ? <View style={{ marginTop: 8 }}><SmallButton title="Reset password (one-time password)" onPress={() => resetOwner(u)} /></View> : null}
              {u.accessRole === 'COLLEGE_OWNER' && temp ? (
                <View style={{ marginTop: 8, backgroundColor: colors.soft, borderRadius: 10, padding: 12 }}>
                  <Text style={{ color: colors.brandInk }}>One-time password for {temp.email} (copied):</Text>
                  <Text selectable style={{ color: colors.brandInk, fontWeight: '800', fontSize: 18, marginVertical: 6 }}>{temp.password}</Text>
                  <Text style={{ color: colors.muted, fontSize: 12 }}>Give it to the owner privately. It is shown only now. At the next sign-in the app asks the owner to choose a new password. No email is involved.</Text>
                </View>
              ) : null}
            </Card>
          ))}
          <SectionTitle>What each role can do</SectionTitle>
          <Card>{Object.entries(d.permissions).map(([k, v]) => <Text key={k} style={{ color: colors.text, marginBottom: 8 }}><Text style={{ fontWeight: '700' }}>{k}</Text>: {v}</Text>)}</Card>
          <Text style={{ color: colors.muted, fontSize: 12 }}>Roles are fixed by the server settings (ADMIN_EMAIL and OWNER_EMAIL). Nobody can promote another account to administrator from the app.</Text>
        </>
      )}
    </Screen>
  );
}

export function StaffSecurityScreen() {
  const { user, refresh } = useAuth();
  const base = user.isAdmin ? '/admin' : '/staff';
  const [s, setS] = useState(null);
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const load = useCallback(() => api('GET', `${base}/mfa`).then(setS).catch((e) => setErr(e.message)), [base]);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  return (
    <Screen>
      <Title eyebrow="Account security">Two-factor sign-in</Title>
      <Msg type="err">{err}</Msg>
      {!s ? <Skeleton lines={3} /> : s.enabled ? (
        <Card>
          <Text style={{ color: colors.good, fontWeight: '700', marginBottom: 8 }}>On since {fmtDateTime(s.enabledAt)}. You enter a 6-digit code from your authenticator app at each sign-in.</Text>
          {!s.required ? (
            <>
              <TextInput value={code} onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad" placeholder="Current 6-digit code"
                style={{ borderWidth: 1, borderColor: '#8AA4A1', borderRadius: 8, padding: 10, marginBottom: 10, color: colors.text }} />
              <Button title="Turn off two-factor sign-in" variant="ghost" disabled={code.length !== 6}
                onPress={async () => { try { await api('POST', `${base}/mfa/disable`, { code }); setCode(''); load(); refresh(); } catch (e) { setErr(e.message); } }} />
            </>
          ) : <Text style={{ color: colors.muted }}>Required for this account; it cannot be turned off.</Text>}
        </Card>
      ) : <MfaSetup base={base} onDone={() => { load(); refresh(); }} />}
    </Screen>
  );
}

/** Shown before anything else when the account signed in with a temporary password. */
export function ForcePasswordScreen() {
  const { user, signIn, signOut } = useAuth();
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() {
    setErr('');
    if (pw.next !== pw.confirm) { setErr('New passwords do not match.'); return; }
    setBusy(true);
    try {
      const r = await api('POST', '/me/password', { currentPassword: pw.current, newPassword: pw.next });
      await signIn({ ...r, user: { ...user, mustChangePassword: false } });
      const me = await api('GET', '/me');
      await signIn({ ...r, user: me.user });
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  return (
    <Screen>
      <Title eyebrow={user.isOwner ? 'Rahini College owner' : 'Welcome'}>Choose your own password</Title>
      <Msg type="info">You signed in with a temporary password. Choose a private password that only you know before continuing.</Msg>
      <Msg type="err">{err}</Msg>
      <Card>
        <PasswordField label="Temporary password" value={pw.current} onChangeText={(v) => setPw((p) => ({ ...p, current: v }))} autoComplete="password" />
        <PasswordField label="New password" value={pw.next} onChangeText={(v) => setPw((p) => ({ ...p, next: v }))} strength autoComplete="password-new" />
        <PasswordField label="Confirm new password" value={pw.confirm} onChangeText={(v) => setPw((p) => ({ ...p, confirm: v }))} autoComplete="password-new" />
        <Button title="Save password and continue" onPress={save} loading={busy} disabled={!pw.current || !pw.next} />
      </Card>
      <Button title="Log out" variant="ghost" onPress={signOut} />
    </Screen>
  );
}
