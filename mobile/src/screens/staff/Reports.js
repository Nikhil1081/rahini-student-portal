// FINAL REFERRAL REPORT: list and create, the editor (report-only notes and
// owner remarks autosave; admission changes go to the student record),
// review → approval → finalization, reopen, versions, history, print and export.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Modal, Pressable, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { api } from '../../api';
import { Button, Card, Msg, Pill, Row, Screen, SectionTitle, Skeleton, Title, colors } from '../../ui';
import { Chip, ChipRow, DateFilter, DemoBanner, ScopeSwitch, SmallButton, StatCard, fmtDate, fmtDateTime, openLink } from './common';
import { AdmissionEditor } from './Tables';

const LOGO = require('../../../assets/logo.png');
const STATUS = { draft: 'Draft', under_review: 'Under Review', approved: 'Approved', finalized: 'Finalized' };
const statusTone = (s) => (s === 'finalized' ? 'good' : s === 'draft' ? 'muted' : 'soft');

async function exportReport(id, format, versionId) {
  const { url } = await api('POST', `/staff/reports/${id}/export-link`, { format, ...(versionId ? { versionId } : {}) });
  await openLink(url);
}

/* ============================ List and create ============================ */
export function ReportsScreen({ navigation }) {
  const [items, setItems] = useState(null);
  const [err, setErr] = useState('');
  const [title, setTitle] = useState('');
  const [dates, setDates] = useState({ range: 'this_month', from: '', to: '' });
  const [scope, setScope] = useState('real');
  const [busy, setBusy] = useState(false);
  useFocusEffect(useCallback(() => { api('GET', '/staff/reports').then((r) => setItems(r.items)).catch((e) => setErr(e.message)); }, []));
  async function create() {
    setBusy(true); setErr('');
    try {
      const r = await api('POST', '/staff/reports', { title, dataScope: scope, range: dates.range || 'this_year', periodFrom: dates.from, periodTo: dates.to });
      navigation.navigate('ReportEditor', { id: r.id });
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  return (
    <Screen>
      <Title eyebrow="Rahini College">FINAL REFERRAL REPORT</Title>
      <Msg type="err">{err}</Msg>
      <SectionTitle>Prepare a new report</SectionTitle>
      <Card>
        <Text style={{ color: colors.text, fontWeight: '600', marginBottom: 6 }}>Report title</Text>
        <TextInput value={title} onChangeText={setTitle} placeholder="For example: Referral report, December 2026" maxLength={160}
          style={{ borderWidth: 1, borderColor: '#8AA4A1', borderRadius: 8, padding: 10, color: colors.text, marginBottom: 10 }} />
        <Text style={{ color: colors.text, fontWeight: '600', marginBottom: 6 }}>Reporting period (referral date)</Text>
        <DateFilter value={dates} onChange={setDates} />
        <ScopeSwitch value={scope} onChange={setScope} />
        <Button title="Create report" onPress={create} loading={busy} />
      </Card>
      <SectionTitle>Reports</SectionTitle>
      {items === null ? <Skeleton lines={4} /> : items.length === 0 ? <Text style={{ color: colors.muted }}>No reports yet.</Text> : items.map((r) => (
        <Pressable key={r.id} onPress={() => navigation.navigate('ReportEditor', { id: r.id })} accessibilityRole="button"
          style={({ pressed }) => [{ backgroundColor: '#FFF', borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 14, marginBottom: 8 }, pressed && { opacity: 0.8 }]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ color: colors.brandInk, fontWeight: '700' }}>{r.reportNo}</Text>
            <Pill tone={statusTone(r.status)}>{STATUS[r.status]} · v{r.version}</Pill>
          </View>
          <Text style={{ color: colors.text, fontSize: 16 }}>{r.title}</Text>
          <Text style={{ color: colors.muted }}>{fmtDate(r.periodFrom)} to {fmtDate(r.periodTo)}{r.dataScope !== 'real' ? ' · includes demo data' : ''} · updated {fmtDateTime(r.updatedAt)}</Text>
        </Pressable>
      ))}
    </Screen>
  );
}

/* ============================ Prompt (reason / password) ============================ */
function Prompt({ open, title, message, needPassword, onCancel, onSubmit }) {
  const [reason, setReason] = useState('');
  const [password, setPassword] = useState('');
  useEffect(() => { if (open) { setReason(''); setPassword(''); } }, [open]);
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onCancel}>
      <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'center', padding: 20 }}>
        <View style={{ backgroundColor: '#FFF', borderRadius: 16, padding: 16 }}>
          <Text style={{ fontWeight: '800', color: colors.brandInk, fontSize: 17, marginBottom: 6 }}>{title}</Text>
          <Text style={{ color: colors.muted, marginBottom: 10 }}>{message}</Text>
          <TextInput value={reason} onChangeText={setReason} placeholder="Reason (required)" maxLength={500}
            style={{ borderWidth: 1, borderColor: '#8AA4A1', borderRadius: 8, padding: 10, marginBottom: 10, color: colors.text }} />
          {needPassword ? <TextInput value={password} onChangeText={setPassword} placeholder="Your password" secureTextEntry autoCapitalize="none"
            style={{ borderWidth: 1, borderColor: '#8AA4A1', borderRadius: 8, padding: 10, marginBottom: 10, color: colors.text }} /> : null}
          <Button title="Reopen report" onPress={() => onSubmit({ reason, password })} disabled={reason.trim().length < 5 || (needPassword && !password)} />
          <Button title="Cancel" variant="ghost" onPress={onCancel} style={{ marginTop: 8 }} />
        </View>
      </View>
    </Modal>
  );
}

/* ============================ Editor ============================ */
const PAGE = 20;

export function ReportEditorScreen({ route, navigation }) {
  const id = route.params.id;
  const [rep, setRep] = useState(null);
  const [data, setData] = useState(null);
  const [frozen, setFrozen] = useState(false);
  const [notes, setNotes] = useState({ observations: '', recommendations: '', notes: '' });
  const [sRem, setSRem] = useState({});
  const [rRem, setRRem] = useState({});
  const [saveState, setSaveState] = useState('');
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState('');
  const [show, setShow] = useState(PAGE);
  const [editing, setEditing] = useState(null);
  const [reopen, setReopen] = useState(false);
  const [hist, setHist] = useState(null);
  const pending = useRef({});
  const lock = useRef(null);
  const timer = useRef(null);

  const load = useCallback(async () => {
    try {
      const d = await api('GET', `/staff/reports/${id}`);
      setRep(d.report); setData(d.data); setFrozen(d.frozen);
      lock.current = d.report.lockVersion;
      const c = d.report.content || {};
      setNotes({ observations: c.observations || '', recommendations: c.recommendations || '', notes: c.notes || '' });
      setSRem(c.studentRemarks || {}); setRRem(c.referralRemarks || {});
      setErr('');
    } catch (e) { setErr(e.message); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const flush = useCallback(async (mode = 'autosave') => {
    clearTimeout(timer.current);
    const content = pending.current;
    pending.current = {};
    if (!Object.keys(content).length && mode === 'autosave') return;
    setSaveState('Saving…');
    try {
      const r = await api('PATCH', `/staff/reports/${id}`, { mode, lockVersion: lock.current, content });
      lock.current = r.report.lockVersion;
      setRep(r.report);
      setSaveState(`${mode === 'save' ? 'Draft saved' : 'Autosaved'} ${fmtDateTime(r.report.updatedAt).slice(11)}`);
    } catch (e) {
      setSaveState('');
      setErr(e.message);
      if (e.status === 409) load();
    }
  }, [id, load]);
  useEffect(() => () => { clearTimeout(timer.current); }, []);
  const queue = (patch) => {
    const p = pending.current;
    for (const [k, v] of Object.entries(patch)) p[k] = typeof v === 'object' ? { ...(p[k] || {}), ...v } : v;
    setSaveState('Unsaved changes…');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => flush('autosave'), 2500);
  };

  async function step(action, body = {}) {
    setBusy(action); setErr(''); setOk('');
    try {
      await flush('autosave');
      const r = await api('POST', `/staff/reports/${id}/${action}`, body);
      setOk(`Report ${STATUS[r.report.status].toLowerCase()}${action === 'reopen' ? ` as version ${r.report.version}` : ''}.`);
      await load();
    } catch (e) { setErr(e.message); } finally { setBusy(''); }
  }
  async function exp(format) { setBusy(format); try { await flush('autosave'); await exportReport(id, format); } catch (e) { setErr(e.message); } finally { setBusy(''); } }
  async function loadHistory() { try { setHist((await api('GET', `/staff/reports/${id}/history`)).items); } catch (e) { setErr(e.message); } }

  if (!rep || !data) return <Screen><Msg type="err">{err}</Msg><Skeleton lines={10} /></Screen>;
  const editable = rep.editable;
  const s = data.summary;
  const input = { borderWidth: 1, borderColor: '#8AA4A1', borderRadius: 8, padding: 10, color: colors.text, minHeight: 70, textAlignVertical: 'top', backgroundColor: editable ? '#FFF' : '#F4F6F5' };
  return (
    <Screen>
      {data.containsDemo ? <DemoBanner /> : null}
      <Card>
        <Image source={LOGO} style={{ width: 160, height: 46, resizeMode: 'contain' }} accessibilityLabel="Rahini Para Medical College" />
        <Text style={{ color: colors.accent, fontWeight: '700', letterSpacing: 1, marginTop: 8 }}>RAHINI PARAMEDICAL COLLEGE</Text>
        <Text style={{ color: colors.brandInk, fontSize: 22, fontWeight: '800' }}>FINAL REFERRAL REPORT</Text>
        <Text style={{ color: colors.brand, fontSize: 16, marginBottom: 8 }}>{rep.title}</Text>
        <Pill tone={statusTone(rep.status)}>{STATUS[rep.status]} · version {rep.version}{frozen ? ' · figures frozen' : ''}</Pill>
        <Row label="Report ID" value={rep.reportNo} />
        <Row label="Reporting period" value={`${fmtDate(rep.periodFrom)} to ${fmtDate(rep.periodTo)}`} />
        <Row label="Report generation date" value={fmtDateTime(data.computedAt)} />
        <Row label="Prepared by" value={rep.preparedBy || '—'} />
        <Row label="Reviewed by" value={rep.reviewedBy || '—'} />
        <Row label="Approved by" value={rep.approvedBy || '—'} />
        <Row label="Last modified" value={`${fmtDateTime(rep.updatedAt)}${rep.updatedBy ? ` · ${rep.updatedBy}` : ''}`} />
      </Card>
      <Msg type="err">{err}</Msg>
      <Msg type="ok">{ok}</Msg>

      {editable ? (
        <Card>
          <Text style={{ color: colors.brandInk, fontWeight: '700', marginBottom: 6 }}>Period and data (report settings)</Text>
          <DateFilter value={{ range: 'custom', from: rep.periodFrom, to: rep.periodTo }} onChange={async (v) => {
            try { const r = await api('PATCH', `/staff/reports/${id}`, { lockVersion: lock.current, range: v.range === 'custom' ? undefined : v.range, periodFrom: v.from || undefined, periodTo: v.to || undefined }); lock.current = r.report.lockVersion; await load(); } catch (e) { setErr(e.message); }
          }} />
          <ScopeSwitch value={rep.dataScope} onChange={async (v) => { try { await api('PATCH', `/staff/reports/${id}`, { lockVersion: lock.current, dataScope: v }); await load(); } catch (e) { setErr(e.message); } }} />
        </Card>
      ) : null}

      <SectionTitle>Executive summary</SectionTitle>
      <Text style={{ color: colors.muted, fontSize: 12, marginBottom: 8 }}>Calculated from the student records{frozen ? ' at finalization' : ''}. These figures cannot be edited by hand.</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <StatCard label="Existing students" value={s.totalExistingStudents} />
        <StatCard label="Referred students" value={s.totalReferredStudents} />
        <StatCard label="Interested" value={s.interested} />
        <StatCard label="Contacted" value={s.contacted} />
        <StatCard label="Pending follow-ups" value={s.pendingFollowUps} tone="accent" />
        <StatCard label="Counselling completed" value={s.counsellingCompleted} />
        <StatCard label="Applications submitted" value={s.applicationsSubmitted} />
        <StatCard label="Confirmed admissions" value={s.confirmedAdmissions} tone="good" />
        <StatCard label="Rejected admissions" value={s.rejectedAdmissions} tone="bad" />
        <StatCard label="Conversion" value={`${s.conversionRate}%`} tone="good" />
      </View>

      <SectionTitle right={<Text style={{ color: colors.muted, fontSize: 12 }}>{saveState}</Text>}>Management notes (report only)</SectionTitle>
      <Card>
        {[['observations', 'Management observations'], ['recommendations', 'Recommendations'], ['notes', 'Custom report notes']].map(([k, label]) => (
          <View key={k} style={{ marginBottom: 10 }}>
            <Text style={{ color: colors.text, fontWeight: '600', marginBottom: 4 }}>{label}</Text>
            <TextInput value={notes[k]} editable={editable} multiline maxLength={5000} style={input}
              onChangeText={(v) => { setNotes((n) => ({ ...n, [k]: v })); queue({ [k]: v }); }} />
          </View>
        ))}
        <Text style={{ color: colors.muted, fontSize: 12 }}>Notes and owner remarks belong to this report only; they never change a student record. Changes save automatically.</Text>
      </Card>

      <SectionTitle>Student-wise referral report ({data.studentWise.length})</SectionTitle>
      {data.studentWise.map((r) => (
        <Card key={r.id} style={{ padding: 12 }}>
          <Text style={{ color: colors.brandInk, fontWeight: '700' }}>{r.serial}. {r.name} <Text style={{ color: colors.muted, fontWeight: '400' }}>{r.studentId}</Text></Text>
          <Text style={{ color: colors.muted, fontSize: 13 }}>{r.email} · {r.phone}</Text>
          <Text style={{ color: colors.text, marginTop: 2 }}>Referrals {r.total} · interested {r.interested} · contacted {r.contacted} · confirmed {r.confirmed} · pending {r.pending} · rejected {r.rejected} · {r.conversion}%</Text>
          <TextInput value={sRem[r.id] || ''} editable={editable} placeholder={editable ? 'Owner remarks (report only)' : 'No owner remarks'} maxLength={1000}
            style={[input, { minHeight: 40, marginTop: 6 }]} multiline
            onChangeText={(v) => { setSRem((m) => ({ ...m, [r.id]: v })); queue({ studentRemarks: { [r.id]: v } }); }} />
        </Card>
      ))}

      <SectionTitle>Detailed referral report ({data.detailed.length})</SectionTitle>
      {data.detailed.slice(0, show).map((r) => (
        <Card key={r.id} style={{ padding: 12 }}>
          <Text style={{ color: colors.brandInk, fontWeight: '700' }}>{r.name}</Text>
          <Text style={{ color: colors.muted, fontSize: 13 }}>{r.email} · {r.phone} · {(r.interestedCourse || '').split(' · ')[0]}</Text>
          <Text style={{ color: colors.text }}>Referred by {r.referredBy} on {fmtDate(r.referralAt)} · follow-up {fmtDate(r.followUpDate)}</Text>
          <Text style={{ color: r.admissionStatus === 'admission_confirmed' ? colors.good : colors.brandInk, fontWeight: '700' }}>{r.admissionStatusLabel}{r.admissionConfirmedAt ? ` · confirmed ${fmtDate(r.admissionConfirmedAt)}` : ''}</Text>
          {r.remarks ? <Text style={{ color: colors.muted }}>Counselling: {r.remarks}</Text> : null}
          {!frozen ? <View style={{ marginTop: 4 }}><SmallButton title="Update student record (status, follow-up, counselling remarks)" onPress={() => setEditing(r)} /></View> : null}
          <TextInput value={rRem[r.id] || ''} editable={editable} placeholder={editable ? 'Owner remarks (report only)' : 'No owner remarks'} maxLength={1000}
            style={[input, { minHeight: 40, marginTop: 6 }]} multiline
            onChangeText={(v) => { setRRem((m) => ({ ...m, [r.id]: v })); queue({ referralRemarks: { [r.id]: v } }); }} />
        </Card>
      ))}
      {show < data.detailed.length ? <Button title={`Show ${Math.min(PAGE, data.detailed.length - show)} more`} variant="ghost" onPress={() => setShow((n) => n + PAGE)} style={{ marginBottom: 12 }} /> : null}

      <SectionTitle>Review and approval</SectionTitle>
      <Card>
        {editable ? <Button title="Save as draft" variant="ghost" onPress={() => flush('save')} style={{ marginBottom: 8 }} /> : null}
        {rep.status === 'draft' ? <Button title="Submit for review" onPress={() => step('submit')} loading={busy === 'submit'} /> : null}
        {rep.status === 'under_review' ? <Button title="Approve report" onPress={() => step('approve')} loading={busy === 'approve'} /> : null}
        {rep.status === 'approved' ? <Button title="Finalize report (freeze figures)" onPress={() => step('finalize')} loading={busy === 'finalize'} /> : null}
        {rep.status !== 'draft' ? <Button title="Reopen report…" variant="ghost" onPress={() => setReopen(true)} loading={busy === 'reopen'} style={{ marginTop: 8 }} /> : null}
        <Text style={{ color: colors.muted, fontSize: 12, marginTop: 8 }}>Draft → Under Review → Approved → Finalized. A finalized report keeps an unchangeable copy of its figures; reopening it starts a new version and needs your password.</Text>
      </Card>

      <SectionTitle>Preview, print and export</SectionTitle>
      <ChipRow>
        <Chip label={busy === 'print' ? 'Opening…' : 'Preview / print (A4)'} active={false} onPress={() => exp('print')} />
        <Chip label={busy === 'pdf' ? 'Preparing…' : 'PDF'} active={false} onPress={() => exp('pdf')} />
        <Chip label={busy === 'xlsx' ? 'Preparing…' : 'Excel'} active={false} onPress={() => exp('xlsx')} />
        <Chip label={busy === 'csv' ? 'Preparing…' : 'CSV'} active={false} onPress={() => exp('csv')} />
      </ChipRow>
      <ChipRow>
        <Chip label="Previous versions" active={false} onPress={() => navigation.navigate('ReportVersions', { id, editable })} />
        <Chip label={hist ? 'Refresh change history' : 'Show change history'} active={false} onPress={loadHistory} />
      </ChipRow>
      {hist ? (
        <Card>
          {hist.map((h) => (
            <Text key={h.id} style={{ color: colors.text, marginBottom: 6 }}>
              {fmtDateTime(h.created_at)} · {h.actor || 'Unknown'} ({h.actor_role === 'COLLEGE_OWNER' ? 'Owner' : 'Super admin'}) · {h.action} · v{h.version}
              {Object.keys(h.changes || {}).length ? <Text style={{ color: colors.muted }}>{` · ${Object.keys(h.changes).map((k) => k.split('.')[0]).filter((v, i, a) => a.indexOf(v) === i).join(', ')}`}</Text> : null}
            </Text>
          ))}
        </Card>
      ) : null}

      <AdmissionEditor row={editing} onClose={() => setEditing(null)} onSaved={() => load()} />
      <Prompt open={reopen} title="Reopen this report" needPassword={rep.status === 'finalized'}
        message={rep.status === 'finalized' ? 'The finalized version stays saved and unchanged. A new draft version starts.' : 'The report goes back to draft for changes.'}
        onCancel={() => setReopen(false)} onSubmit={(b) => { setReopen(false); step('reopen', b); }} />
    </Screen>
  );
}

/* ============================ Versions ============================ */
export function ReportVersionsScreen({ route, navigation }) {
  const { id } = route.params;
  const [items, setItems] = useState(null);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const load = useCallback(() => api('GET', `/staff/reports/${id}/versions`).then((r) => setItems(r.items)).catch((e) => setErr(e.message)), [id]);
  useEffect(() => { load(); }, [load]);
  async function restore(v) {
    setErr(''); setOk('');
    try { await api('POST', `/staff/reports/${id}/versions/${v.id}/restore`); setOk(`Restored notes and remarks from version ${v.version} (${v.label}).`); load(); } catch (e) { setErr(e.message); }
  }
  return (
    <Screen>
      <Title eyebrow="FINAL REFERRAL REPORT">Previous versions</Title>
      <Msg type="err">{err}</Msg>
      <Msg type="ok">{ok}</Msg>
      {items === null ? <Skeleton lines={5} /> : items.map((v) => (
        <Card key={v.id} style={{ padding: 14 }}>
          <Text style={{ color: colors.brandInk, fontWeight: '700' }}>Version {v.version} · {v.label}{v.frozen ? ' · frozen figures' : ''}</Text>
          <Text style={{ color: colors.muted }}>{fmtDateTime(v.created_at)} · {v.created_by || '—'} · {fmtDate(v.period_from)} to {fmtDate(v.period_to)}</Text>
          {v.reason ? <Text style={{ color: colors.text }}>{v.reason}</Text> : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 6 }}>
            <SmallButton title="View PDF" onPress={() => exportReport(id, 'pdf', v.id).catch((e) => setErr(e.message))} />
            <SmallButton title="Print view" onPress={() => exportReport(id, 'print', v.id).catch((e) => setErr(e.message))} />
            {route.params.editable ? <SmallButton title="Restore notes and remarks" tone="good" onPress={() => restore(v)} /> : null}
          </View>
        </Card>
      ))}
      <Button title="Back to report" variant="ghost" onPress={() => navigation.goBack()} />
    </Screen>
  );
}
