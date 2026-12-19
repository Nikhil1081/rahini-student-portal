import React, { memo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

export const colors = {
  brand: '#0F5C63',
  brandInk: '#0B3F44',
  accent: '#E07A2E',
  bg: '#F6F8F7',
  surface: '#FFFFFF',
  text: '#17302F',
  muted: '#4F6563',
  line: '#DCE5E3',
  soft: '#E6F1F0',
  good: '#2E7D4F',
  bad: '#B42318'
};

export function Screen({ children, refreshControl, wide = false }) {
  return (
    <ScrollView style={styles.screen} contentContainerStyle={[styles.content, wide && { maxWidth: 1480 }]} refreshControl={refreshControl} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
}

export function Title({ children, eyebrow }) {
  return (
    <View style={{ marginBottom: 16 }}>
      {eyebrow ? <Text style={styles.eyebrow}>{eyebrow}</Text> : null}
      <Text style={styles.h1}>{children}</Text>
    </View>
  );
}

export function Card({ children, style }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Field({ label, hint, ...props }) {
  return (
    <View style={{ marginBottom: 14 }}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        style={styles.input}
        placeholderTextColor="#7A8D8B"
        autoCapitalize="none"
        {...props}
      />
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

export function Button({ title, onPress, variant = 'primary', disabled, loading, style }) {
  const variantStyle = variant === 'accent' ? styles.btnAccent : variant === 'ghost' ? styles.btnGhost : styles.btnPrimary;
  const textStyle = variant === 'ghost' ? styles.btnGhostText : variant === 'accent' ? styles.btnAccentText : styles.btnPrimaryText;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      style={({ pressed }) => [styles.btn, variantStyle, (disabled || loading) && { opacity: 0.6 }, pressed && { opacity: 0.85 }, style]}
    >
      {loading ? <ActivityIndicator color={variant === 'ghost' ? colors.brand : '#FFFFFF'} /> : <Text style={textStyle}>{title}</Text>}
    </Pressable>
  );
}

export function Msg({ type = 'info', children }) {
  if (!children) return null;
  const palette = type === 'ok'
    ? { bg: '#E3F4EA', border: '#B9E0C8', text: '#17553A' }
    : type === 'err'
      ? { bg: '#FDECEA', border: '#F3B9B3', text: '#7A1B14' }
      : { bg: colors.soft, border: '#B8D9D6', text: colors.brandInk };
  return (
    <View style={[styles.msg, { backgroundColor: palette.bg, borderColor: palette.border }]}>
      <Text style={{ color: palette.text, fontSize: 15 }}>{children}</Text>
    </View>
  );
}

export function Pill({ children, tone = 'soft' }) {
  const bg = tone === 'good' ? '#E3F4EA' : tone === 'muted' ? '#F1EEE8' : colors.soft;
  const fg = tone === 'good' ? colors.good : tone === 'muted' ? '#5C4A2A' : colors.brandInk;
  return (
    <View style={[styles.pill, { backgroundColor: bg }]}>
      <Text style={{ color: fg, fontWeight: '700', fontSize: 13 }}>{children}</Text>
    </View>
  );
}

export function Choice({ options, value, onChange }) {
  return (
    <View style={styles.choiceWrap}>
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={o.value}
            onPress={() => onChange(o.value)}
            accessibilityRole="button"
            style={[styles.choice, selected && styles.choiceOn]}
          >
            <Text style={{ color: selected ? '#FFFFFF' : colors.text, fontWeight: '600' }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Row({ label, value }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

/** Password input with a Show/Hide toggle and an optional strength meter. */
export function PasswordField({ label, value, onChangeText, strength = false, hint, ...props }) {
  const [show, setShow] = useState(false);
  const s = passwordStrength(value || '');
  return (
    <View style={{ marginBottom: 14 }}>
      <Text style={styles.label}>{label}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <TextInput style={[styles.input, { flex: 1 }]} value={value} onChangeText={onChangeText} secureTextEntry={!show}
          autoCapitalize="none" autoCorrect={false} placeholderTextColor="#7A8D8B" {...props} />
        <Pressable onPress={() => setShow(!show)} accessibilityRole="button" accessibilityLabel={show ? 'Hide password' : 'Show password'}
          style={{ paddingHorizontal: 12, paddingVertical: 11, borderRadius: 8, borderWidth: 1, borderColor: colors.brand }} hitSlop={8}>
          <Text style={{ color: colors.brand, fontWeight: '700' }}>{show ? 'Hide' : 'Show'}</Text>
        </Pressable>
      </View>
      {strength && value ? (
        <View style={{ marginTop: 8 }}>
          <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.line, overflow: 'hidden' }}>
            <View style={{ height: 6, width: `${(s.score / 5) * 100}%`, backgroundColor: s.color }} />
          </View>
          <Text style={[styles.hint, { color: s.color }]}>Strength: {s.label}</Text>
        </View>
      ) : hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

export function passwordStrength(p) {
  let score = 0;
  if (p.length >= 8) score++;
  if (p.length >= 12) score++;
  if (/[a-z]/.test(p) && /[A-Z]/.test(p)) score++;
  if (/\d/.test(p)) score++;
  if (/[^A-Za-z0-9]/.test(p)) score++;
  const label = ['Too short', 'Weak', 'Fair', 'Fair', 'Strong', 'Very strong'][score];
  const color = score <= 1 ? colors.bad : score <= 3 ? '#B54708' : colors.good;
  return { score, label, color };
}

/** Grey placeholder blocks shown while data loads, instead of a blank screen. */
export const Skeleton = memo(function Skeleton({ lines = 3, height = 14 }) {
  return (
    <View style={[styles.card, { gap: 10 }]} accessibilityLabel="Loading">
      {Array.from({ length: lines }, (_, i) => (
        <View key={i} style={{ height, borderRadius: 6, backgroundColor: '#E8EEED', width: i === lines - 1 ? '60%' : '100%' }} />
      ))}
    </View>
  );
});

export function SectionTitle({ children, right }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8, marginBottom: 8 }}>
      <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 18 }}>{children}</Text>
      {right || null}
    </View>
  );
}

export function LinkButton({ title, onPress, color = colors.brand }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" hitSlop={10} style={{ paddingVertical: 6 }}>
      <Text style={{ color, fontWeight: '700' }}>{title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 20, paddingBottom: 40, width: '100%', maxWidth: 1180, alignSelf: 'center' },
  eyebrow: { color: colors.accent, fontWeight: '700', fontSize: 12, letterSpacing: 1, textTransform: 'uppercase', marginBottom: 6 },
  h1: { color: colors.brandInk, fontSize: 26, fontWeight: '700' },
  card: { backgroundColor: colors.surface, borderRadius: 14, borderWidth: 1, borderColor: colors.line, padding: 18, marginBottom: 14 },
  label: { color: colors.text, fontWeight: '600', marginBottom: 6, fontSize: 15 },
  input: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#8AA4A1', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 11, fontSize: 16, color: colors.text },
  hint: { color: colors.muted, fontSize: 13, marginTop: 4 },
  btn: { borderRadius: 999, paddingVertical: 13, paddingHorizontal: 18, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  btnPrimary: { backgroundColor: colors.brand },
  btnPrimaryText: { color: '#FFFFFF', fontWeight: '700', fontSize: 16 },
  btnAccent: { backgroundColor: colors.accent },
  btnAccentText: { color: colors.text, fontWeight: '700', fontSize: 16 },
  btnGhost: { backgroundColor: 'transparent', borderWidth: 2, borderColor: colors.brand },
  btnGhostText: { color: colors.brand, fontWeight: '700', fontSize: 16 },
  msg: { borderWidth: 1, borderRadius: 10, padding: 12, marginBottom: 14 },
  pill: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3, marginBottom: 6 },
  choiceWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
  choice: { borderWidth: 1, borderColor: '#8AA4A1', borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: '#FFFFFF' },
  choiceOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.line },
  rowLabel: { color: colors.muted, fontSize: 14 },
  rowValue: { color: colors.brandInk, fontWeight: '600', fontSize: 14, maxWidth: '60%', textAlign: 'right' }
});
