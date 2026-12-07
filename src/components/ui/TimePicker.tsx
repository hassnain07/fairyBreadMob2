import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { Clock3 } from 'lucide-react-native';
import { colors, type, space, radius } from '@/theme';
import { Button } from '@/components/ui/Button';

/**
 * Time picker (hour · minute · AM/PM scroll wheels) — pure React Native, no native module,
 * so it works in the current dev build without rebuilding.
 *
 * value / min / max are 24-hour strings: 'HH:MM' (a trailing ':SS' from the database is ignored).
 * onChange is only called with a valid 'HH:MM' that is inside [min, max].
 */

const ITEM_H = 44;
const VISIBLE = 5; // rows visible in a wheel

/** 'HH:MM[:SS]' -> 'HH:MM' (or null if not a time) */
export function normalizeTime(v?: string | null): string | null {
  if (!v) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(v);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/** '15:30' -> '3:30 PM' ('' when empty/invalid) */
export function to12h(v?: string | null): string {
  const n = normalizeTime(v);
  if (!n) return '';
  const [h, m] = n.split(':').map(Number);
  const ap = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${ap}`;
}

function toMinutes(v?: string | null): number | null {
  const n = normalizeTime(v);
  if (!n) return null;
  const [h, m] = n.split(':').map(Number);
  return h * 60 + m;
}

// ── one scroll wheel ───────────────────────────────────────────────────────────

function Wheel({
  items,
  index,
  onChange,
  width,
}: {
  items: string[];
  index: number;
  onChange: (i: number) => void;
  width: number;
}) {
  const ref = useRef<ScrollView>(null);

  useEffect(() => {
    const t = setTimeout(() => ref.current?.scrollTo({ y: index * ITEM_H, animated: false }), 0);
    return () => clearTimeout(t);
    // only on mount: the wheel then drives its own position
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function settle(e: NativeSyntheticEvent<NativeScrollEvent>) {
    const i = Math.round(e.nativeEvent.contentOffset.y / ITEM_H);
    onChange(Math.max(0, Math.min(items.length - 1, i)));
  }

  return (
    <View style={{ height: ITEM_H * VISIBLE, width }}>
      <ScrollView
        ref={ref}
        showsVerticalScrollIndicator={false}
        snapToInterval={ITEM_H}
        decelerationRate="fast"
        scrollEventThrottle={16}
        onMomentumScrollEnd={settle}
        onScrollEndDrag={settle}
        contentContainerStyle={{ paddingVertical: ITEM_H * Math.floor(VISIBLE / 2) }}
        nestedScrollEnabled
      >
        {items.map((label, i) => (
          <TouchableOpacity
            key={label}
            style={s.item}
            activeOpacity={0.6}
            onPress={() => {
              ref.current?.scrollTo({ y: i * ITEM_H, animated: true });
              onChange(i);
            }}
          >
            <Text style={[s.itemText, i === index && s.itemTextSel]}>{label}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
      {/* highlight band over the selected row */}
      <View pointerEvents="none" style={[s.band, { top: ITEM_H * Math.floor(VISIBLE / 2) }]} />
    </View>
  );
}

// ── the field + its picker sheet ───────────────────────────────────────────────

export function TimeField({
  label,
  value,
  onChange,
  minuteInterval = 5,
  min,
  max,
  placeholder = 'Select time',
  error,
  disabled,
  defaultValue = '15:00',
}: {
  label?: string;
  value: string;
  onChange: (hhmm: string) => void;
  minuteInterval?: number;
  min?: string;
  max?: string;
  placeholder?: string;
  error?: string;
  disabled?: boolean;
  defaultValue?: string;
}) {
  const [open, setOpen] = useState(false);

  const minutes = useMemo(() => {
    const out: string[] = [];
    for (let m = 0; m < 60; m += minuteInterval) out.push(String(m).padStart(2, '0'));
    return out;
  }, [minuteInterval]);
  const hours = useMemo(() => Array.from({ length: 12 }, (_, i) => String(i + 1)), []);
  const ampm = ['AM', 'PM'];

  // draft selection while the sheet is open
  const [hIdx, setHIdx] = useState(2);
  const [mIdx, setMIdx] = useState(0);
  const [pIdx, setPIdx] = useState(1);

  function openSheet() {
    if (disabled) return;
    const start = normalizeTime(value) ?? normalizeTime(min) ?? normalizeTime(defaultValue) ?? '15:00';
    const [h, m] = start.split(':').map(Number);
    setHIdx((h % 12 === 0 ? 12 : h % 12) - 1);
    // nearest allowed minute for this interval
    setMIdx(Math.min(minutes.length - 1, Math.round(m / minuteInterval)));
    setPIdx(h >= 12 ? 1 : 0);
    setOpen(true);
  }

  const draft24 = useMemo(() => {
    const h12 = hIdx + 1;
    const h24 = (h12 % 12) + (pIdx === 1 ? 12 : 0);
    return `${String(h24).padStart(2, '0')}:${minutes[mIdx] ?? '00'}`;
  }, [hIdx, mIdx, pIdx, minutes]);

  const dMin = toMinutes(draft24) ?? 0;
  const lo = toMinutes(min);
  const hi = toMinutes(max);
  const outOfRange = (lo !== null && dMin < lo) || (hi !== null && dMin > hi);
  const hasWindow = lo !== null || hi !== null;

  const shown = to12h(value);

  return (
    <View>
      {label ? (
        <Text style={[type.caption, { color: colors.mutedSoft, marginBottom: space.xs, textTransform: 'uppercase' }]}>
          {label}
        </Text>
      ) : null}

      <TouchableOpacity
        style={[s.field, error ? s.fieldError : null, disabled ? { opacity: 0.5 } : null]}
        onPress={openSheet}
        activeOpacity={0.8}
      >
        <Text style={[type.body, { color: shown ? colors.ink : colors.muted, flex: 1 }]}>{shown || placeholder}</Text>
        <Clock3 size={16} color={colors.muted} />
      </TouchableOpacity>
      {error ? <Text style={s.errorText}>{error}</Text> : null}

      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
        <Pressable style={s.backdrop} onPress={() => setOpen(false)}>
          <Pressable style={s.sheet} onPress={e => e.stopPropagation()}>
            <View style={s.handle} />
            <Text style={[type.h3, { color: colors.ink, textAlign: 'center' }]}>{label ?? 'Select time'}</Text>

            <View style={s.wheels}>
              <Wheel items={hours} index={hIdx} onChange={setHIdx} width={84} />
              <Text style={s.colon}>:</Text>
              <Wheel items={minutes} index={mIdx} onChange={setMIdx} width={84} />
              <Wheel items={ampm} index={pIdx} onChange={setPIdx} width={84} />
            </View>

            <Text style={[type.small, { textAlign: 'center', color: outOfRange ? colors.error.fg : colors.muted }]}>
              {hasWindow
                ? `Choose a time between ${to12h(min) || 'any time'} and ${to12h(max) || 'any time'}`
                : `Selected: ${to12h(draft24)}`}
              {hasWindow && !outOfRange ? `  ·  ${to12h(draft24)}` : ''}
            </Text>

            <View style={s.footer}>
              <Button label="Cancel" variant="ghost" onPress={() => setOpen(false)} style={{ flex: 1 }} />
              <Button
                label="Done"
                variant="primary"
                disabled={outOfRange}
                onPress={() => {
                  onChange(draft24);
                  setOpen(false);
                }}
                style={{ flex: 2 }}
              />
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    backgroundColor: colors.card,
    paddingHorizontal: space.md,
    paddingVertical: 13,
  },
  fieldError: { borderColor: colors.error.fg },
  errorText: { fontSize: 12, color: colors.error.fg, marginTop: 4 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.card,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: space.lg,
    paddingBottom: space.xl,
    paddingTop: space.sm,
    gap: space.md,
  },
  handle: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.line, marginBottom: space.xs },
  wheels: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  colon: { fontSize: 22, fontWeight: '700', color: colors.ink, marginHorizontal: 2 },
  item: { height: ITEM_H, alignItems: 'center', justifyContent: 'center' },
  itemText: { fontSize: 20, color: colors.muted },
  itemTextSel: { color: colors.ink, fontWeight: '700' },
  band: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: ITEM_H,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.line,
    backgroundColor: 'rgba(0,0,0,0.03)',
  },
  footer: { flexDirection: 'row', gap: space.md, marginTop: space.xs },
});