// Table 1 (existing students), Table 2 (newly referred students), the
// student detail view with their referred students, and the admission editor.
import React, { useCallback, useState } from 'react';
import { Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Button, Card, Msg, Row, Screen, SectionTitle, Skeleton, Title, colors } from '../../ui';
import { CalendarModal, Chip, ChipRow, DataTable, SmallButton, copy, fmtDate, fmtDateTime, openLink } from './common';

export const ADMISSION = {
  interested: 'Interested', contacted: 'Contacted', follow_up_required: 'Follow-up Required', counselling_scheduled: 'Counselling Scheduled',
  counselling_completed: 'Counselling Completed', application_submitted: 'Application Submitted', admission_confirmed: 'Admission Confirmed',
  not_interested: 'Not Interested', rejected: 'Rejected'
};
const COURSES = [{ value: 'dmlt', label: 'DMLT' }, { value: 'otat', label: 'OTAT' }, { value: 'dmit', label: 'DMIT' }, { value: 'ddt', label: 'DDT' }];
const statusTone = (s) => (s === 'admission_confirmed' ? colors.good : ['rejected', 'not_interested'].includes(s) ? colors.bad : colors.brandInk);

const Link = ({ children, onPress }) => (
  <Pressable onPress={onPress} accessibilityRole="link" hitSlop={4}>
    <Text style={{ color: colors.brand, fontWeight: '700', textDecorationLine: 'underline', fontSize: 13 }}>{children}</Text>
  </Pressable>
);

async function exportReferrals(referrerId, format, data = 'all') {
  const { url } = await api('POST', '/staff/export-link', { table: 'referred', format, filters: { referrerId, data } });
  await openLink(url);
}

/* ============================ Admission editor ============================ */
/** Changes the underlying student record (status, follow-up date, counselling remarks). */
export function AdmissionEditor({ row, onClose, onSaved }) {
  const [status, setStatus] = useState(row?.admissionStatus);
  const [follow, setFollow] = useState(row?.followUpDate || '');
  const [remarks, setRemarks] = useState(row?.remarks || '');
  const [cal, setCal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  React.useEffect(() => { setStatus(row?.admissionStatus); setFollow(row?.followUpDate || ''); setRemarks(row?.remarks || ''); setErr(''); }, [row]);
  if (!row) return null;
  async function save() {
    setBusy(true); setErr('');
    try {
      const out = await api('PATCH', `/staff/referred-students/${row.id}`, { admissionStatus: status, followUpDate: follow || null, remarks });
      onSaved?.(out); onClose();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'center', padding: 16 }}>
        <ScrollView style={{ maxHeight: '92%' }} contentContainerStyle={{ backgroundColor: '#FFF', borderRadius: 16, padding: 16 }} keyboardShouldPersistTaps="handled">
          <Text style={{ color: colors.brandInk, fontWeight: '800', fontSize: 18 }}>{row.name}</Text>
          <Text style={{ color: colors.muted, marginBottom: 10 }}>{row.studentId} · referred by {row.referredBy}</Text>
          <Msg type="info">This updates the student record. Both tables, the dashboard and every report that is not finalized show the change straight away.</Msg>
          <Text style={{ fontWeight: '700', color: colors.text, marginBottom: 6 }}>Admission status</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
            {Object.entries(ADMISSION).map(([k, l]) => <Chip key={k} label={l} active={status === k} onPress={() => setStatus(k)} tone={k === 'admission_confirmed' ? 'good' : ['rejected', 'not_interested'].includes(k) ? 'bad' : undefined} />)}
          </View>
          <Text style={{ fontWeight: '700', color: colors.text, marginBottom: 6 }}>Follow-up date</Text>
          <ChipRow>
            <Chip label={follow ? fmtDate(follow) : 'Choose a date…'} active={Boolean(follow)} onPress={() => setCal(true)} />
            {follow ? <Chip label="Clear ✕" active={false} tone="bad" onPress={() => setFollow('')} /> : null}
          </ChipRow>
          <Text style={{ fontWeight: '700', color: colors.text, marginBottom: 6, marginTop: 6 }}>Counselling remarks</Text>
          <TextInput value={remarks} onChangeText={setRemarks} multiline maxLength={1000} placeholder="Notes from calls and counselling"
            style={{ borderWidth: 1, borderColor: '#8AA4A1', borderRadius: 8, padding: 10, minHeight: 80, textAlignVertical: 'top', color: colors.text, marginBottom: 12 }} />
          <Msg type="err">{err}</Msg>
          <Button title="Save to student record" onPress={save} loading={busy} />
          <Button title="Cancel" variant="ghost" onPress={onClose} style={{ marginTop: 8 }} />
        </ScrollView>
        <CalendarModal visible={cal} initial={follow || undefined} onClose={() => setCal(false)} onPick={(d) => setFollow(d)} />
      </View>
    </Modal>
  );
}

/* ============================ Table 1 ============================ */
export function ExistingStudentsScreen({ navigation, route }) {
  const { user } = useAuth();
  const [msg, setMsg] = useState('');
  const [reload, setReload] = useState(0);
  const act = async (fn, done) => { setMsg(''); try { const r = await fn(); setMsg(done(r)); setReload((x) => x + 1); } catch (e) { setMsg(e.message); } };
  return (
    <Screen>
      <Title eyebrow="Table 1">Existing Rahini College students</Title>
      <Msg type="info">{msg}</Msg>
      <DataTable
        endpoint="/staff/existing-students" exportTable="existing" reloadKey={reload}
        initial={{ data: route.params?.data || 'real' }}
        dateFields={[['registration', 'Registration'], ['first', 'First referral'], ['latest', 'Latest referral'], ['updated', 'Last updated']]}
        filters={[
          { key: 'course', label: 'Course', options: COURSES },
          { key: 'status', label: 'Account', options: [{ value: 'active', label: 'Active' }, { value: 'suspended', label: 'Suspended' }] },
          { key: 'hasReferrals', label: 'Referrals', options: [{ value: 'yes', label: 'Has referrals' }] }
        ]}
        sorts={[{ value: 'registered', label: 'Registration' }, { value: 'latest', label: 'Latest referral' }, { value: 'first', label: 'First referral' }, { value: 'total', label: 'Total referrals' },
          { value: 'confirmed', label: 'Confirmed' }, { value: 'conversion', label: 'Conversion' }, { value: 'name', label: 'Name' }, { value: 'updated', label: 'Last updated' }]}
        columns={[
          { key: 'serial', label: 'S.No', width: 48 }, { key: 'studentId', label: 'Student ID', width: 128 },
          { key: 'name', label: 'Student name', width: 160, render: (r) => <Link onPress={() => navigation.navigate('StudentDetail', { id: r.id })}>{r.name}</Link> },
          { key: 'email', label: 'Email ID', width: 230 }, { key: 'phone', label: 'Phone number', width: 120 }, { key: 'courseCode', label: 'Course', width: 64 },
          { key: 'academicYear', label: 'Academic year', width: 130 }, { key: 'referralCode', label: 'Referral code', width: 100 },
          { key: 'registeredAt', label: 'Registration date', width: 100, value: (r) => fmtDate(r.registeredAt) },
          { key: 'firstReferralAt', label: 'First referral', width: 100, value: (r) => fmtDate(r.firstReferralAt) },
          { key: 'latestReferralAt', label: 'Latest referral', width: 100, value: (r) => fmtDate(r.latestReferralAt) },
          { key: 'totalReferrals', label: 'Total referrals', width: 80, render: (r) => <Link onPress={() => navigation.navigate('ReferredStudents', { referrerId: r.id, referrerName: r.name, data: r.isDemo ? 'demo' : 'real' })}>{String(r.totalReferrals)}</Link> },
          { key: 'interested', label: 'Interested', width: 76 }, { key: 'confirmed', label: 'Confirmed admissions', width: 92 },
          { key: 'conversion', label: 'Conversion', width: 78, value: (r) => `${r.conversion}%` },
          { key: 'updatedAt', label: 'Last updated', width: 150, value: (r) => fmtDateTime(r.updatedAt) },
          { key: 'accountStatus', label: 'Account status', width: 90, value: (r) => (r.isDemo ? `${r.accountStatus} · demo` : r.accountStatus) }
        ]}
        actions={{ width: 250, render: (r) => (
          <>
            <SmallButton title="Details" onPress={() => navigation.navigate('StudentDetail', { id: r.id })} />
            <SmallButton title="Referred students" onPress={() => navigation.navigate('ReferredStudents', { referrerId: r.id, referrerName: r.name, data: r.isDemo ? 'demo' : 'real' })} />
            <SmallButton title="Copy code" onPress={() => act(() => copy(r.referralCode), () => `Copied ${r.referralCode}.`)} />
            <SmallButton title="Copy link" onPress={() => act(() => copy(r.referralLink), () => `Copied ${r.referralLink}`)} />
            <SmallButton title="Export report" onPress={() => act(() => exportReferrals(r.id, 'pdf', r.isDemo ? 'demo' : 'real'), () => `Referral report for ${r.name} opened.`)} />
            {user.isAdmin && !r.isDemo ? (r.accountStatus === 'active'
              ? <SmallButton title="Suspend" tone="bad" onPress={() => act(() => api('PATCH', `/admin/students/${r.id}`, { status: 'suspended' }), () => `${r.name} suspended.`)} />
              : <SmallButton title="Activate" tone="good" onPress={() => act(() => api('PATCH', `/admin/students/${r.id}`, { status: 'active' }), () => `${r.name} activated.`)} />) : null}
          </>
        ) }}
      />
    </Screen>
  );
}

/* ============================ Table 2 ============================ */
export function ReferredStudentsScreen({ route, navigation }) {
  const p = route.params || {};
  const [editing, setEditing] = useState(null);
  const [msg, setMsg] = useState('');
  const [reload, setReload] = useState(0);
  const fixed = p.referrerId ? { referrerId: p.referrerId } : {};
  const initialFilters = { ...(p.admission ? { admission: p.admission } : {}), ...(p.followup ? { followup: p.followup } : {}) };
  return (
    <Screen>
      <Title eyebrow="Table 2">{p.referrerId ? `Referred by ${p.referrerName || 'this student'}` : 'Newly referred students'}</Title>
      {p.referrerId ? <Button title="Show all referred students" variant="ghost" onPress={() => navigation.setParams({ referrerId: undefined, referrerName: undefined })} style={{ marginBottom: 12 }} /> : null}
      <Msg type="ok">{msg}</Msg>
      <DataTable
        key={`${p.referrerId || ''}-${p.admission || ''}-${p.followup || ''}-${p.range || ''}`}
        endpoint="/staff/referred-students" exportTable="referred" reloadKey={reload} fixed={fixed}
        initial={{ data: p.data || 'real', filters: initialFilters, range: p.range || '', sort: p.followup ? 'followup' : 'referral', dir: p.followup ? 'asc' : 'desc' }}
        dateFields={[['referral', 'Referral'], ['registration', 'Registration'], ['enquiry', 'Enquiry'], ['followup', 'Follow-up'], ['confirmed', 'Admission confirmed'], ['updated', 'Last updated']]}
        filters={[
          { key: 'admission', label: 'Admission', options: Object.entries(ADMISSION).map(([value, label]) => ({ value, label })) },
          { key: 'followup', label: 'Follow-up', options: [{ value: 'overdue', label: 'Overdue' }, { value: 'today', label: 'Due today' }, { value: 'upcoming', label: 'Next 7 days' }] },
          { key: 'course', label: 'Course', options: COURSES }
        ]}
        sorts={[{ value: 'referral', label: 'Referral date' }, { value: 'registration', label: 'Registration' }, { value: 'followup', label: 'Follow-up' }, { value: 'updated', label: 'Last updated' },
          { value: 'status', label: 'Status' }, { value: 'name', label: 'Name' }, { value: 'referrer', label: 'Referrer' }]}
        rowStyle={(r) => (r.followUpState === 'overdue' ? { backgroundColor: '#FDECEA' } : r.followUpState === 'today' ? { backgroundColor: '#FFF4E5' } : null)}
        columns={[
          { key: 'serial', label: 'S.No', width: 48 }, { key: 'studentId', label: 'Student ID', width: 128 }, { key: 'name', label: 'Student name', width: 150 },
          { key: 'email', label: 'Email ID', width: 230 }, { key: 'phone', label: 'Phone number', width: 120 },
          { key: 'interestedCourse', label: 'Interested course', width: 80, value: (r) => (r.interestedCourse || '').split(' · ')[0] },
          { key: 'referredBy', label: 'Referred by', width: 150, render: (r) => <Link onPress={() => navigation.navigate('StudentDetail', { id: r.referrerId })}>{r.referredBy}</Link> },
          { key: 'referrerStudentId', label: "Referrer's student ID", width: 128 }, { key: 'referrerEmail', label: "Referrer's email ID", width: 230 },
          { key: 'referrerPhone', label: "Referrer's phone", width: 120 }, { key: 'referralCodeUsed', label: 'Referral code used', width: 100 },
          { key: 'referralAt', label: 'Referral date', width: 150, value: (r) => fmtDateTime(r.referralAt) },
          { key: 'registeredAt', label: 'Registration date', width: 150, value: (r) => fmtDateTime(r.registeredAt) },
          { key: 'followUpDate', label: 'Follow-up date', width: 110, value: (r) => `${fmtDate(r.followUpDate)}${r.followUpState === 'overdue' ? ' · overdue' : r.followUpState === 'today' ? ' · today' : ''}`, color: (r) => (r.followUpState === 'overdue' ? colors.bad : null) },
          { key: 'admissionStatusLabel', label: 'Admission status', width: 130, color: (r) => statusTone(r.admissionStatus) },
          { key: 'remarks', label: 'Remarks', width: 220 },
          { key: 'updatedAt', label: 'Last updated', width: 150, value: (r) => fmtDateTime(r.updatedAt) }
        ]}
        actions={{ width: 120, render: (r) => <SmallButton title="Update status" onPress={() => setEditing(r)} /> }}
      />
      <AdmissionEditor row={editing} onClose={() => setEditing(null)} onSaved={(o) => { setMsg(`${o.name}: ${o.admissionStatusLabel}. Saved to the student record.`); setReload((x) => x + 1); }} />
    </Screen>
  );
}

/* ============================ Student detail ============================ */
export function StudentDetailScreen({ route, navigation }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [editing, setEditing] = useState(null);
  const load = useCallback(() => api('GET', `/staff/existing-students/${route.params.id}`).then(setD).catch((e) => setErr(e.message)), [route.params.id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const s = d?.student;
  const act = async (fn, done) => { setMsg(''); try { await fn(); setMsg(done); } catch (e) { setErr(e.message); } };
  return (
    <Screen>
      <Title eyebrow={s?.isDemo ? 'Student details · DEMO RECORD' : 'Student details'}>{s?.name || 'Student'}</Title>
      <Msg type="err">{err}</Msg>
      <Msg type="ok">{msg}</Msg>
      {!s ? <Skeleton lines={8} /> : (
        <>
          <Card>
            <Row label="Student ID" value={s.studentId || '—'} />
            <Row label="Email ID" value={s.email} />
            <Row label="Phone number" value={s.phone || '—'} />
            <Row label="Course" value={s.course || '—'} />
            <Row label="Academic year" value={s.academicYear || '—'} />
            <Row label="Referral code" value={s.referralCode || '—'} />
            <Row label="Referral link" value={s.referralLink || '—'} />
            <Row label="Registration date" value={fmtDateTime(s.registeredAt)} />
            <Row label="First / latest referral" value={`${fmtDate(s.firstReferralAt)} / ${fmtDate(s.latestReferralAt)}`} />
            <Row label="Total referrals" value={String(s.totalReferrals)} />
            <Row label="Interested / contacted" value={`${s.interested} / ${s.contacted}`} />
            <Row label="Confirmed admissions" value={`${s.confirmed} (${s.conversion}%)`} />
            <Row label="Last updated" value={fmtDateTime(s.updatedAt)} />
            <Row label="Account status" value={s.accountStatus} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 12 }}>
              <SmallButton title="Copy referral code" onPress={() => act(() => copy(s.referralCode), `Copied ${s.referralCode}.`)} />
              <SmallButton title="Copy referral link" onPress={() => act(() => copy(s.referralLink), 'Referral link copied.')} />
              {['pdf', 'xlsx', 'csv'].map((f) => <SmallButton key={f} title={`Report ${f === 'xlsx' ? 'Excel' : f.toUpperCase()}`} onPress={() => act(() => exportReferrals(s.id, f, s.isDemo ? 'demo' : 'real'), 'Referral report opened.')} />)}
            </View>
          </Card>
          <SectionTitle>Students referred by {s.name.split(' ')[0]} ({d.referred.length})</SectionTitle>
          {d.referred.map((r) => (
            <Card key={r.id} style={{ padding: 14, ...(r.followUpState === 'overdue' ? { borderColor: '#F3B9B3', backgroundColor: '#FFF8F7' } : null) }}>
              <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 16 }}>{r.name} <Text style={{ color: colors.muted, fontWeight: '400', fontSize: 13 }}>{r.studentId}</Text></Text>
              <Text style={{ color: colors.text }}>{r.email} · {r.phone}</Text>
              <Text style={{ color: colors.text }}>{r.interestedCourse} · {r.department}</Text>
              <Text style={{ color: colors.muted }}>Referred {fmtDateTime(r.referralAt)} · follow-up {fmtDate(r.followUpDate)}{r.followUpState === 'overdue' ? ' (overdue)' : ''}</Text>
              <Text style={{ color: statusTone(r.admissionStatus), fontWeight: '700', marginTop: 4 }}>{r.admissionStatusLabel}{r.admissionConfirmedAt ? ` · ${fmtDate(r.admissionConfirmedAt)}` : ''}</Text>
              {r.remarks ? <Text style={{ color: colors.muted, marginTop: 2 }}>{r.remarks}</Text> : null}
              <View style={{ marginTop: 6 }}><SmallButton title="Update status" onPress={() => setEditing(r)} /></View>
            </Card>
          ))}
          <Button title="Open in Table 2" variant="ghost" onPress={() => navigation.navigate('ReferredStudents', { referrerId: s.id, referrerName: s.name, data: s.isDemo ? 'demo' : 'real' })} />
        </>
      )}
      <AdmissionEditor row={editing} onClose={() => setEditing(null)} onSaved={() => load()} />
    </Screen>
  );
}
