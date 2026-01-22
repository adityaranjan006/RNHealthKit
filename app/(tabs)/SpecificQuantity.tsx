import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import dayjs from 'dayjs';

import {
  Button,
  ContextMenu,
  DateTimePicker,
  Host,
  List,
  Picker,
  Switch,
  VStack,
} from '@expo/ui/swift-ui';
import { frame } from '@expo/ui/swift-ui/modifiers';
// sleep stage helpers not needed for raw listing
import {
  queryStatisticsCollectionForQuantity,
  queryQuantitySamples,
  queryCategorySamples,
} from '@kingstinct/react-native-healthkit'
import { ListItem } from '../../components/SwiftListItem'

import type { QuantitySample } from '@kingstinct/react-native-healthkit';
import { QuantityTypes } from '@kingstinct/react-native-healthkit/modules';

// ----- Types / helpers -----
type SleepValue =
  | 'inBed'
  | 'asleep'
  | 'awake'
  | 'asleepUnspecified'
  | 'asleepCore'
  | 'asleepDeep'
  | 'asleepREM';

export type SleepInterval = {
    startDate: Date;
    endDate: Date;
    value: number; // raw HK numeric value
    sourceName?: string;
    wasUserEntered?: boolean;
    uuid?: string;
};
export type MinuteStage = { time: Date; value: SleepValue | null };
type MinutePoint = { t: Date; value: number | null };
type SeriesKind = 'HeartRate' | 'RespiratoryRate' | 'HRV_SDNN'| 'SleepAnalysis';

type HRVSampleRaw = {
  uuid?: string;
  startDate: Date;
  endDate: Date;
  sdnnMs: number;                 // value in milliseconds
  unit?: string;                  // should be "ms"
  sourceName?: string;
  wasUserEntered?: boolean;
  metadata?: Record<string, unknown>;
};

async function getHRVRawSamples(
  date: Date,
  opts: { appleWatchOnly?: boolean; excludeUserEntered?: boolean } = {}
): Promise<HRVSampleRaw[]> {
  const { startDate, endDate } = dayWindow(date);

  // v9: prefer the namespaced call for consistent typing
  const samples = await QuantityTypes.queryQuantitySamples(
    'HKQuantityTypeIdentifierHeartRateVariabilitySDNN',
    { filter: { startDate, endDate }, ascending: true }
  );

  let out: HRVSampleRaw[] = samples.map((s) => ({
    uuid: (s as any).uuid, // uuid is present in v9 samples
    startDate: s.startDate,
    endDate: s.endDate,
    // quantity may already be a number; fall back to Number() safely
    sdnnMs:
      typeof (s as any).quantity === 'number'
        ? (s as any).quantity
        : Number((s as any).quantity ?? 0),
    unit: (s as any).unit,
    sourceName:
      (s as any).sourceName ??
      (s as any).sourceRevision?.source?.name,
    wasUserEntered: (s as any).metadata?.HKWasUserEntered === true,
    metadata: (s as any).metadata ?? undefined,
  }));

  if (opts.appleWatchOnly) out = onlyAppleWatch(out);
  if (opts.excludeUserEntered) out = out.filter(s => !s.wasUserEntered);

  // Sort just in case
  out.sort((a, b) => +a.startDate - +b.startDate);
  return out;
}
const SERIES_OPTIONS: SeriesKind[] = ['HeartRate', 'RespiratoryRate', 'HRV_SDNN', 'SleepAnalysis'];

const oneMinuteInterval = { unit: 'minute', value: 1 } as const;

const dayWindow = (d: Date) => ({
  startDate: dayjs(d).startOf('day').toDate(),
  endDate: dayjs(d).add(1, 'day').startOf('day').toDate(), // next day's midnight to include full day
});

// Format in IST (Asia/Kolkata)
const formatIST = (d: Date) =>
  d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });

// Map HKCategoryValueSleepAnalysis numeric → label per latest enum
const sleepLabel = (n: number): string => {
  switch (n) {
    case 0: return 'InBed';
    case 1: return 'Asleep'; // unspecified stage
    case 2: return 'Awake';
    case 3: return 'AsleepCore';
    case 4: return 'AsleepDeep';
    case 5: return 'AsleepREM';
    default: return `Unknown`;
  }
};

// Optional: only keep samples whose source mentions Apple Watch (avoid iPhone dupes)
// Replace your onlyAppleWatch with this:
const onlyAppleWatch = <T extends {
  sourceName?: string;
  sourceRevision?: { source?: { name?: string } };
}>(arr: T[]) =>
  arr.filter(s => {
    const name =
      (s.sourceName ?? s.sourceRevision?.source?.name ?? '').toLowerCase();
    return name.includes('apple watch');
  });


// Pretty label
const labelForKind = (k: SeriesKind) =>
  k === 'HeartRate'
    ? 'Heart Rate (per minute)'
    : k === 'RespiratoryRate'
      ? 'Respiratory Rate (per minute)'
      : k === 'SleepAnalysis'
        ? 'Sleep Analysis (hourly)'
      : 'HRV SDNN (raw events)';

// ----- Data fetchers -----

async function getHeartRatePerMinute(date: Date) {
  const { startDate, endDate } = dayWindow(date)
  const res = await queryStatisticsCollectionForQuantity(
    'HKQuantityTypeIdentifierHeartRate',
    ['discreteAverage'],
    startDate.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    { minute: 1 },
    { filter: { startDate, endDate } }
  )
  return res.map<MinutePoint>((b, i) => ({
    t: new Date(startDate.getTime() + i * 60_000),
    value: b.averageQuantity?.quantity ?? null,
  }))
}

async function getSleepStagesForWindow( params: {
  startDate: Date;
  endDate: Date;
  appleWatchOnly?: boolean;
  excludeUserEntered?: boolean;
}): Promise<SleepInterval[]> {
  const res = await queryCategorySamples(
    'HKCategoryTypeIdentifierSleepAnalysis',
  );
  console.log(res);
  let items: SleepInterval[] = res.map((s: any) => ({
    uuid: s.uuid,
    startDate: new Date(s.startDate),
    endDate: new Date(s.endDate),
    value: Number(s.value),
  }));

  if (params.appleWatchOnly) items = onlyAppleWatch(items);
  if (params.excludeUserEntered) items = items.filter(i => !i.wasUserEntered);

  // Health can return overlapping intervals from multiple sources. Keep sorted.
  items.sort((a, b) => +a.startDate - +b.startDate);
  return items;
}


async function getRespiratoryRatePerMinute(date: Date) {
  const { startDate, endDate } = dayWindow(date)
  const res = await queryStatisticsCollectionForQuantity(
    'HKQuantityTypeIdentifierRespiratoryRate',
    ['discreteAverage'],
    startDate.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    { minute: 1 },
    { filter: { startDate, endDate } }
  )
  return res.map<MinutePoint>((b, i) => ({
    t: new Date(startDate.getTime() + i * 60_000),
    value: b.averageQuantity?.quantity ?? null,
  }))
}

async function getHRVSamples(date: Date, { appleWatchOnly = true } = {}) {
  const { startDate, endDate } = dayWindow(date);
  // Raw, episodic SDNN (ms)
  const samples = await queryQuantitySamples(
    'HKQuantityTypeIdentifierHeartRateVariabilitySDNN',
    { filter: { startDate, endDate }, ascending: true }
  )
  const sorted = [...samples].sort((a: QuantitySample, b: QuantitySample) => +a.startDate - +b.startDate)
  const filtered = appleWatchOnly ? onlyAppleWatch(sorted) : sorted
  const points: MinutePoint[] = filtered.map((s: QuantitySample) => ({
    t: s.startDate,
    value: typeof s.quantity === 'number' ? s.quantity : Number(s.quantity),
  }))
  return points;
}

// ----- UI Screen -----

export default function PerMinuteVitalsScreen() {
  const [day, setDay] = useState<Date>(dayjs().subtract(1, 'day').toDate());
  const [seriesKind, setSeriesKind] = useState<SeriesKind>('HeartRate');
  const [includeUserEntered, setIncludeUserEntered] = useState(true);
  const [appleWatchOnly, setAppleWatchOnly] = useState(true);
  const [queryMs, setQueryMs] = useState<number | undefined>(undefined);

  const [data, setData] = useState<MinutePoint[]>([]);
  const [sleepStages, setSleepStages] = useState<SleepInterval[]>([]);

  // Optional: filter out user-entered samples for HRV only (quantity samples)
  const filteredHRV = useMemo(() => {
    if (seriesKind !== 'HRV_SDNN') return data;
    if (includeUserEntered) return data;
    // We need original samples to know HKWasUserEntered; keep it simple:
    // If you want strict filtering, fetch raw again and filter by metadata.HKWasUserEntered !== true.
    return data; // (keep as-is to avoid a 2nd fetch; see note above)
  }, [data, seriesKind, includeUserEntered]);

  const fetchSeries = useCallback(async () => {
    const t0 = Date.now();
    try {
      let points: MinutePoint[] = [];
      let sleepStagepoints: SleepInterval[] = []
      if (seriesKind === 'HeartRate') {
        points = await getHeartRatePerMinute(day);
        setSleepStages([]);
      } else if (seriesKind === 'RespiratoryRate') {
        points = await getRespiratoryRatePerMinute(day);
        setSleepStages([]);
      } else if (seriesKind === 'SleepAnalysis') {
        const { startDate, endDate } = dayWindow(day);
        const intervals = await getSleepStagesForWindow({
          startDate,
          endDate,
          appleWatchOnly,
          excludeUserEntered: !includeUserEntered,
        });
        console.log("Intervals", intervals);
        sleepStagepoints = intervals;
        setSleepStages(sleepStagepoints);
      } else {
          // RAW HRV samples → show as point events (no minutely forcing)
          // const raw = await getHRVRawSamples(day, {
          //   appleWatchOnly,
          //   excludeUserEntered: !includeUserEntered,
          // });
          // points = raw.map(r => ({ t: r.startDate, value: r.sdnnMs }));
        setSleepStages([]);
        points = await getHRVSamples(day, { appleWatchOnly });
      }
      setData(points);
    } catch (e) {
      console.error('Fetch error:', e);
      setData([]);
      setSleepStages([]);
    } finally {
      setQueryMs(Date.now() - t0);
    }
  }, [day, seriesKind, appleWatchOnly, includeUserEntered]);

  useEffect(() => {
    fetchSeries();
  }, [fetchSeries]);

  // Simple formatting for display
  const rows = useMemo(() => {
    const fmt = (v: number | null) => (v == null ? '—' : Math.round(v * 100) / 100)
    if (seriesKind === 'SleepAnalysis') {
      const sorted = [...sleepStages].sort((a, b) => +a.startDate - +b.startDate);
      return sorted.map((s, i) => ({
        key: `${s.uuid ?? ''}-${s.startDate.getTime()}-${i}`,
        title: `${sleepLabel(s.value)} (${s.value})`,
        subtitle: `${formatIST(s.startDate)} – ${formatIST(s.endDate)}`,
      }));
    }

    return filteredHRV.map((p: MinutePoint) => ({
      key: `${p.t.getTime()}`,
      title: seriesKind === 'HeartRate'
        ? `${fmt(p.value)} bpm`
        : seriesKind === 'RespiratoryRate'
          ? `${fmt(p.value)} brpm`
          : `${fmt(p.value)} ms`,
      subtitle: p.t.toLocaleString(),
    }))
  }, [filteredHRV, seriesKind, sleepStages, day])

  return (
    <View style={{ flex: 1 }}>
      <Host style={{ flex: 1 }}>
        <VStack spacing={8}>
          {/* Pick a day (00:00 → 24:00 local) */}
          <DateTimePicker
            title="Day"
            displayedComponents="date"
            initialDate={day.toISOString()}
            onDateSelected={d => setDay(d)}
            modifiers={[frame({ height: 80 })]}
          />

          {/* Choose metric */}
          <Picker
            options={SERIES_OPTIONS.map(labelForKind)}
            selectedIndex={SERIES_OPTIONS.indexOf(seriesKind)}
            onOptionSelected={({ nativeEvent: { index } }) => {
              const safeIndex = Math.max(0, Math.min(index ?? 0, SERIES_OPTIONS.length - 1));
              const nextKind: SeriesKind = SERIES_OPTIONS[safeIndex] as SeriesKind;
              setSeriesKind(nextKind);
            }}
            variant="segmented"
          />

          {/* Options */}
          <Switch
            value={appleWatchOnly}
            onValueChange={setAppleWatchOnly}
            label="Apple Watch only (filter by source)"
            variant="switch"
          />
          <Switch
            value={includeUserEntered}
            onValueChange={setIncludeUserEntered}
            label="Include user-entered (HRV only)"
            variant="switch"
          />

          {/* Reload */}
          <Button onPress={fetchSeries} variant="bordered">Refresh ({queryMs ? `${queryMs} ms` : '—'})</Button>

          <List scrollEnabled>
            {rows.map((r, i) => (
              <ListItem key={`${String(r.key)}-${r.title}-${i}`} title={r.title} subtitle={r.subtitle} />
            ))}
            <View style={{ height: 120 }} />
          </List>
        </VStack>
      </Host>
    </View>
  );
}
