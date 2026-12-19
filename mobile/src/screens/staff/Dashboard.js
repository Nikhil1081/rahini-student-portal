// Owner dashboard (also the super administrator's home). Every number comes
// from GET /staff/dashboard, calculated by the server from the database.
import React, { useCallback, useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Card, Msg, Screen, SectionTitle, Skeleton, colors } from '../../ui';
import { BarList, Columns, DateFilter, ScopeSwitch, StatCard, fmtDate } from './common';
import { MfaSetup } from '../admin';

const LOGO = require('../../../assets/logo.png');

function MenuItem({ title, desc, onPress }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button"
      style={({ pressed }) => [{ backgroundColor: '#FFF', borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 14, marginBottom: 8 }, pressed && { opacity: 0.8 }]}>
      <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 16 }}>{title}</Text>
      {desc ? <Text style={{ color: colors.muted, marginTop: 2 }}>{desc}</Text> : null}
    </Pressable>
  );
}

const pct = (v) => `${v}%`;
const shortDay = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function StaffHome({ navigation }) {
  const { user, refresh } = useAuth();
  const [scope, setScope] = useState('real');
  const [dates, setDates] = useState({ range: '', from: '', to: '' });
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const needMfa = user.mfaSetupRequired;
  const qs = new URLSearchParams({ data: scope, ...(dates.range ? { range: dates.range } : {}), ...(dates.range === 'custom' ? { from: dates.from, to: dates.to } : {}) }).toString();

  useFocusEffect(useCallback(() => {
    if (needMfa) return undefined;
    let alive = true;
    const load = () => api('GET', `/staff/dashboard?${qs}`).then((x) => { if (alive) { setD(x); setErr(''); } }).catch((e) => alive && setErr(e.message));
    load();
    const t = setInterval(load, 60000);
    return () => { alive = false; clearInterval(t); };
  }, [qs, needMfa]));

  if (needMfa) {
    return <Screen><MfaSetup base={user.isAdmin ? '/admin' : '/staff'} onDone={() => refresh()} /></Screen>;
  }
  const c = d?.cards;
  const go = (name, params) => () => navigation.navigate(name, params);
  const toTable2 = (extra) => go('ReferredStudents', { data: scope, ...extra });
  return (
    <Screen>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 10 }}>
        <Image source={LOGO} style={{ width: 150, height: 44, resizeMode: 'contain' }} accessibilityLabel="Rahini Para Medical College" />
      </View>
      <Text style={{ color: colors.accent, fontWeight: '700', letterSpacing: 1, fontSize: 12 }}>{user.isAdmin ? 'SUPER ADMINISTRATOR' : 'RAHINI COLLEGE OWNER'}</Text>
      <Text style={{ color: colors.brandInk, fontSize: 24, fontWeight: '800', marginBottom: 4 }}>Welcome, {user.fullName}</Text>
      <Text style={{ color: colors.muted, marginBottom: 12 }}>{d?.college || 'Rahini College'} · referral and admissions dashboard · today {d ? fmtDate(d.today) : ''}</Text>

      <ScopeSwitch value={scope} onChange={setScope} />
      <DateFilter value={dates} onChange={setDates} />
      {dates.range ? <Text style={{ color: colors.muted, marginBottom: 8 }}>Figures below cover referrals made {d?.range ? `${fmtDate(d.range.from)} to ${fmtDate(d.range.to)}` : 'in the selected period'}. Existing students and the today/week/month cards are not limited by the date filter.</Text> : null}
      <Msg type="err">{err}</Msg>

      {!c ? <Skeleton lines={8} /> : (
        <>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }}>
            <StatCard label="Existing students" value={c.totalExistingStudents} onPress={go('ExistingStudents', { data: scope })} />
            <StatCard label="Referred students" value={c.totalReferredStudents} onPress={toTable2({})} />
            <StatCard label="Interested" value={c.interested} hint="not yet contacted" onPress={toTable2({ admission: 'interested' })} />
            <StatCard label="Contacted" value={c.contacted} />
            <StatCard label="Pending follow-ups" value={c.pendingFollowUps} tone="accent" onPress={toTable2({ followup: 'upcoming' })} />
            <StatCard label="Overdue follow-ups" value={c.overdueFollowUps} tone="bad" onPress={toTable2({ followup: 'overdue' })} />
            <StatCard label="Counselling completed" value={c.counsellingCompleted} />
            <StatCard label="Applications submitted" value={c.applicationsSubmitted} />
            <StatCard label="Confirmed admissions" value={c.confirmedAdmissions} tone="good" onPress={toTable2({ admission: 'admission_confirmed' })} />
            <StatCard label="Rejected admissions" value={c.rejectedAdmissions} tone="bad" onPress={toTable2({ admission: 'rejected' })} />
            <StatCard label="Conversion rate" value={pct(c.conversionRate)} tone="good" hint="confirmed ÷ referred" />
            <StatCard label="Today's referrals" value={c.todayReferrals} onPress={toTable2({ range: 'today' })} />
            <StatCard label="This week" value={c.weekReferrals} onPress={toTable2({ range: 'this_week' })} />
            <StatCard label="This month" value={c.monthReferrals} onPress={toTable2({ range: 'this_month' })} />
          </View>

          <SectionTitle>Follow-up reminders</SectionTitle>
          <Card>
            <Text style={{ color: colors.bad, fontWeight: '700', marginBottom: 6 }}>Overdue ({c.overdueFollowUps})</Text>
            {d.followUps.overdue.length ? d.followUps.overdue.map((r) => (
              <Text key={r.id} style={{ color: colors.text, marginBottom: 4 }}>{fmtDate(r.followUpDate)} · {r.name} ({r.phone}) · {r.admissionStatusLabel}</Text>
            )) : <Text style={{ color: colors.muted }}>Nothing overdue.</Text>}
            <Text style={{ color: colors.brand, fontWeight: '700', marginTop: 10, marginBottom: 6 }}>Next 7 days</Text>
            {d.followUps.upcoming.length ? d.followUps.upcoming.map((r) => (
              <Text key={r.id} style={{ color: colors.text, marginBottom: 4 }}>{fmtDate(r.followUpDate)} · {r.name} ({r.phone}) · {r.admissionStatusLabel}</Text>
            )) : <Text style={{ color: colors.muted }}>No follow-ups due this week.</Text>}
          </Card>

          <SectionTitle>Daily referral trend</SectionTitle>
          <Card><Columns points={d.charts.daily.map((x) => ({ label: shortDay(x.day), value: x.referrals }))} /></Card>
          <SectionTitle>Monthly referral growth</SectionTitle>
          <Card><Columns color={colors.accent} points={d.charts.monthly.map((x) => ({ label: `${MON[Number(x.month.slice(5)) - 1]} ${x.month.slice(2, 4)}`, value: x.referrals }))} /></Card>
          <SectionTitle>Referral-to-admission funnel</SectionTitle>
          <Card><BarList rows={d.charts.funnel.map((f) => ({ label: f.stage, value: f.count }))} /></Card>
          <SectionTitle>Admission status distribution</SectionTitle>
          <Card><BarList color={colors.accent} rows={d.charts.statusDistribution.map((s) => ({ label: s.label, value: s.count }))} /></Card>
          <SectionTitle>Course-wise admission interest</SectionTitle>
          <Card><BarList rows={d.charts.byCourse.map((x) => ({ label: `${x.course} ${x.name ? `· ${x.name}` : ''}`, value: x.referrals, second: x.confirmed }))} /></Card>
          <SectionTitle>Department-wise performance</SectionTitle>
          <Card><BarList color={colors.accent} rows={d.charts.byDepartment.map((x) => ({ label: `${x.department} (${x.conversion}%)`, value: x.referrals, second: x.confirmed }))} /></Card>
          <SectionTitle>Top 10 student referrers</SectionTitle>
          <Card>
            <Text style={{ color: colors.muted, marginBottom: 8, fontSize: 12 }}>Confirmed admissions / total referrals. Tap a name for details.</Text>
            {d.charts.topReferrers.map((t) => (
              <Pressable key={t.id} onPress={go('StudentDetail', { id: t.id })} accessibilityRole="button">
                <BarList rows={[{ label: `${t.name} (${t.studentId})`, value: t.total, second: t.confirmed }]} />
              </Pressable>
            ))}
            {!d.charts.topReferrers.length ? <Text style={{ color: colors.muted }}>No referrals for this selection.</Text> : null}
          </Card>
          <Text style={{ color: colors.muted, fontSize: 12, marginBottom: 14 }}>
            Interested = not yet contacted. Contacted = any status after Interested. Counselling completed and applications count students who reached that stage or later.
          </Text>
        </>
      )}

      <SectionTitle>Records and reports</SectionTitle>
      <MenuItem title="Existing students (Table 1)" desc="Rahini College students, their referral codes and referral performance" onPress={go('ExistingStudents', { data: scope })} />
      <MenuItem title="Newly referred students (Table 2)" desc="Admission enquiries, follow-ups and status updates" onPress={go('ReferredStudents', { data: scope })} />
      <MenuItem title="FINAL REFERRAL REPORT" desc="Prepare, edit, approve, finalize, print and export" onPress={go('Reports')} />
      <MenuItem title="Two-factor sign-in" desc="Protect this account with an authenticator app" onPress={go('StaffSecurity')} />
      {user.isAdmin ? (
        <>
          <SectionTitle>Administration (super administrator only)</SectionTitle>
          <MenuItem title="Demo data" desc="Generate or remove the 30 + 300 demonstration records" onPress={go('DemoData')} />
          <MenuItem title="Users and roles" desc="Management accounts, permissions, owner invitation" onPress={go('Users')} />
          <MenuItem title="Administration overview" desc="Student accounts, referral approvals, leads, health, security, API keys, settings" onPress={go('AdminHome')} />
        </>
      ) : null}
    </Screen>
  );
}
