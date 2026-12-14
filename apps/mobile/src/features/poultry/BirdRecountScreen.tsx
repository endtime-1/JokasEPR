import { useMemo, useState } from "react";
import { Alert, StyleSheet, Text, View } from "react-native";
import * as Crypto from "expo-crypto";
import { useNavigation } from "@react-navigation/native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { ScreenWrapper } from "../../components/ScreenWrapper";
import { FormCard } from "../../components/FormCard";
import { FormFooter } from "../../components/FormFooter";
import { FormField } from "../../components/FormField";
import { DateField } from "../../components/DateField";
import { SelectField, SelectOption } from "../../components/SelectField";
import { SegmentedControl } from "../../components/SegmentedControl";
import { useSubmit } from "../../hooks/useSubmit";
import { useNetwork } from "../../hooks/useNetwork";
import { apiFetch } from "../../api/client";
import { useLookup } from "../../hooks/useLookup";
import { fetchFlockBatches, fetchFarms, fetchPoultryOptions, fetchRecountSheet, housesForBatch, pensForBatch, type RecountSheet } from "../../api/endpoints";
import { useAuth } from "../../auth/AuthContext";
import { colors, font, spacing } from "../../constants/theme";

// A physical head-count. The system computes what it expected and stores the
// signed difference; every live-bird figure then includes it. The Excel sheets
// do this as a transfer with a "Recount" remark.
export function BirdRecountScreen() {
  const [mode, setMode] = useState<"house" | "batch">("house");
  const header = (
    <SegmentedControl
      segments={[{ key: "house", label: "House, pen by pen" }, { key: "batch", label: "One batch" }]}
      active={mode}
      onChange={(k) => setMode(k as "house" | "batch")}
    />
  );
  return mode === "house" ? <HouseRecount header={header} /> : <BatchRecount header={header} />;
}

// Pick a house and every pen appears with the flock batch it holds (Kyla, Simon...) and the count the system expects.
// Count each pen, then save the whole house at once. Needs a connection: the expected counts come from the server.
function HouseRecount({ header }: { header: React.ReactNode }) {
  const { user } = useAuth();
  const { online } = useNetwork();
  const navigation = useNavigation<any>();
  const [farmId, setFarmId] = useState("");
  const [houseId, setHouseId] = useState("");
  const [date, setDate] = useState(new Date().toISOString().split("T")[0]);
  const [reason, setReason] = useState("");
  const [sheet, setSheet] = useState<RecountSheet["data"] | null>(null);
  const [loadingSheet, setLoadingSheet] = useState(false);
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [results, setResults] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");

  const { data: rawFarms } = useLookup("farms", async () => { const r = await fetchFarms(); return (r.data as any[]) ?? []; });
  const farms: SelectOption[] = useMemo(() => {
    const all = rawFarms ?? [];
    const assigned = (user?.hasGlobalAccess || !user?.farmIds?.length) ? all : all.filter((f: any) => user?.farmIds?.includes(f.id));
    return assigned.map((f: any) => ({ label: f.name, value: f.id }));
  }, [rawFarms, user]);
  const { data: opts } = useLookup("poultry-options", fetchPoultryOptions);
  const houses: SelectOption[] = useMemo(
    () => (opts?.data?.houses ?? []).filter((h) => !farmId || h.farmId === farmId).map((h) => ({ label: h.code ? `${h.name} (${h.code})` : h.name, value: h.id })),
    [opts, farmId],
  );

  async function pickHouse(id: string) {
    setHouseId(id); setSheet(null); setCounted({}); setKeys({}); setResults({}); setProblem("");
    if (!id) return;
    setLoadingSheet(true);
    try {
      setSheet((await fetchRecountSheet(id)).data);
    } catch (e: any) {
      setProblem(e?.message ?? "Could not load the pens. Check your connection and try again.");
    } finally {
      setLoadingSheet(false);
    }
  }

  const rows = sheet?.rows ?? [];
  const filled = rows.filter((r) => (counted[r.penId] ?? "") !== "");
  const invalid = filled.some((r) => !/^\d+$/.test(counted[r.penId]));

  async function saveAll() {
    if (!online) { Alert.alert("No connection", "Counting a whole house needs a connection, because the expected counts come from the server. Use \"One batch\" to save a count offline."); return; }
    if (filled.length === 0) { Alert.alert("Nothing to save", "Type the birds counted in at least one pen."); return; }
    if (invalid) { Alert.alert("Check the counts", "Counts must be whole numbers."); return; }
    setSaving(true); setProblem("");
    const next: Record<string, { ok: boolean; text: string }> = {};
    const usedKeys = { ...keys };
    for (const r of filled) {
      const key = usedKeys[r.penId] ?? Crypto.randomUUID();
      usedKeys[r.penId] = key;
      try {
        const res = await apiFetch<{ data: { delta: number; expectedTotal: number } }>("/poultry/count-adjustments", {
          method: "POST",
          body: JSON.stringify({ flockBatchId: r.batchId, penId: r.penId, recordDate: date, countedTotal: Number(counted[r.penId]), reason: reason || undefined, idempotencyKey: key }),
        });
        const d = res.data.delta;
        next[r.penId] = { ok: true, text: `Saved. Expected ${res.data.expectedTotal.toLocaleString()}, ${d === 0 ? "the same" : d > 0 ? `+${d}` : d}.` };
      } catch (e: any) {
        next[r.penId] = { ok: false, text: e?.message ?? "Not saved." };
      }
    }
    setKeys(usedKeys); setResults(next); setSaving(false);
    const failed = Object.values(next).filter((o) => !o.ok).length;
    if (failed === 0) {
      Alert.alert("Recount recorded", `${Object.keys(next).length} pen counts saved.`, [{ text: "OK", onPress: () => navigation.goBack() }]);
    } else {
      Alert.alert("Some pens were not saved", `${Object.keys(next).length - failed} saved, ${failed} not. Fix the ones marked in red and save again. Saved pens will not be counted twice.`);
      setCounted((c) => Object.fromEntries(Object.entries(c).filter(([id]) => !next[id]?.ok)));
      setKeys((k) => Object.fromEntries(Object.entries(k).filter(([id]) => !next[id]?.ok)));
    }
  }

  return (
    <ScreenWrapper footer={<FormFooter saveLabel={filled.length > 0 ? `Save ${filled.length} pen ${filled.length === 1 ? "count" : "counts"}` : "Save counts"} onSave={saveAll} loading={saving} />}>
      <View style={styles.pageHeader}>
        <View style={styles.pageIconWrap}><MaterialCommunityIcons name="counter" size={22} color={colors.brand} /></View>
        <View>
          <Text style={styles.title}>Bird Recount</Text>
          <Text style={styles.sub}>Count the house pen by pen</Text>
        </View>
      </View>
      {header}
      <FormCard label="HOUSE">
        <SelectField label="Farm" value={farmId} options={farms} onChange={(v) => { setFarmId(v); void pickHouse(""); }} placeholder="Select farm" />
        <SelectField label="House" value={houseId} options={houses} onChange={(v) => void pickHouse(v)} placeholder="Select house" />
        <DateField label="Count date" required value={date} onChangeText={setDate} />
        <FormField label="Reason (optional)" value={reason} onChangeText={setReason} placeholder="e.g. monthly recount" />
      </FormCard>
      {loadingSheet && <Text style={styles.sub}>Loading the pens…</Text>}
      {problem ? <Text style={styles.errorText}>{problem}</Text> : null}
      {sheet && rows.length === 0 && <Text style={styles.sub}>No pen in this house holds an active flock batch, so there is nothing to count.</Text>}
      {rows.map((r) => {
        const raw = counted[r.penId] ?? "";
        const diff = /^\d+$/.test(raw) ? Number(raw) - r.expected : null;
        const res = results[r.penId];
        return (
          <FormCard key={r.penId}>
            <Text style={styles.penTitle}>Pen {r.penCode}{r.penName ? ` — ${r.penName}` : ""}</Text>
            <Text style={styles.belongs}>Belongs to {r.batchName}</Text>
            <Text style={styles.sub}>{r.batchCode} · {r.birdType.toLowerCase()} · system expects {r.expected.toLocaleString()} ({r.placed.toLocaleString()} placed){r.lastCount ? ` · last count ${r.lastCount.counted.toLocaleString()} on ${r.lastCount.date}` : " · never counted"}</Text>
            <FormField label="Birds counted" value={raw} onChangeText={(v) => setCounted({ ...counted, [r.penId]: v.trim() })} keyboardType="numeric" placeholder="count" />
            {diff !== null && <Text style={[styles.sub, { color: diff === 0 ? colors.inkMid : diff < 0 ? colors.error : colors.success }]}>{diff === 0 ? "Same as the system" : `${diff > 0 ? "+" : ""}${diff.toLocaleString()} against the system`}</Text>}
            {res && <Text style={[styles.sub, { color: res.ok ? colors.success : colors.error }]}>{res.text}</Text>}
          </FormCard>
        );
      })}
    </ScreenWrapper>
  );
}

function BatchRecount({ header }: { header: React.ReactNode }) {
  const { user } = useAuth();
  const navigation = useNavigation<any>();
  const [farmId, setFarmId] = useState("");
  const [batchId, setBatchId] = useState("");
  const [houseId, setHouseId] = useState("");
  const [penId, setPenId] = useState("");
  const [date, setDate] = useState(new Date().toISOString().split("T")[0]);
  const [counted, setCounted] = useState("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});

  const { data: rawFarms, loading: farmsLoading } = useLookup("farms", async () => {
    const r = await fetchFarms();
    return (r.data as any[]) ?? [];
  });
  const farms: SelectOption[] = useMemo(() => {
    const all = rawFarms ?? [];
    const assigned = (user?.hasGlobalAccess || !user?.farmIds?.length) ? all : all.filter((f: any) => user?.farmIds?.includes(f.id));
    return assigned.map((f: any) => ({ label: f.name, value: f.id }));
  }, [rawFarms, user]);

  const { data: rawBatches } = useLookup(
    `flockBatches:${farmId}`,
    async () => { const r = await fetchFlockBatches(farmId); return (r.data as any[]) ?? []; },
    !farmId,
  );
  const batches: SelectOption[] = useMemo(
    () => (rawBatches ?? []).map((b: any) => ({ label: `${b.code} — ${b.name}`, value: b.id })),
    [rawBatches],
  );

  const { data: opts } = useLookup("poultry-options", fetchPoultryOptions);
  const houses: SelectOption[] = useMemo(
    () => housesForBatch(opts?.data, batchId).map((h) => ({ label: h.code ? `${h.name} (${h.code})` : h.name, value: h.id })),
    [opts, batchId],
  );
  const pens: SelectOption[] = useMemo(
    () => {
      // Say which flock batch each pen holds, so "Pen 1" is never ambiguous.
      const names = new Map((opts?.data?.batches ?? []).map((b) => [b.id, b.name]));
      const holders = (penId: string) => [...new Set((opts?.data?.allocations ?? []).filter((a) => a.penId === penId).map((a) => names.get(a.flockBatchId)).filter(Boolean))].join(", ");
      return pensForBatch(opts?.data, batchId, houseId || undefined).map((p) => {
        const who = holders(p.id);
        return { label: `Pen ${p.penNumber} — ${p.name}${who ? ` (${who})` : ""}`, value: p.id };
      });
    },
    [opts, batchId, houseId],
  );

  function validate() {
    const e: Record<string, string> = {};
    if (!farmId) e.farmId = "Select a farm";
    if (!batchId) e.batchId = "Select a flock batch";
    if (!date) e.date = "Date is required";
    if (counted === "" || isNaN(Number(counted)) || Number(counted) < 0) e.counted = "Enter the count";
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  const { submit, loading } = useSubmit({
    module: "poultry_count_adjustment",
    endpoint: "/poultry/count-adjustments",
    sendIdempotencyKeyInBody: true,
    onSuccess: (queued, response) => {
      const d = !queued ? (response as { data?: { delta?: number; expectedTotal?: number } } | undefined)?.data : undefined;
      Alert.alert(
        queued ? "Saved Offline" : "Recount recorded",
        queued
          ? "Your recount was saved on this device and will sync automatically once you're back online."
          : d && typeof d.delta === "number"
            ? `System expected ${d.expectedTotal?.toLocaleString()}, you counted ${Number(counted).toLocaleString()} — ${d.delta > 0 ? `+${d.delta}` : d.delta}.`
            : "Recount recorded.",
        [{ text: "OK", onPress: () => navigation.goBack() }],
      );
    },
  });

  async function handleSubmit() {
    if (!validate()) return;
    await submit({
      flockBatchId: batchId,
      recordDate: date,
      countedTotal: Number(counted),
      reason: reason || undefined,
      poultryHouseId: penId ? undefined : (houseId || undefined),
      penId: penId || undefined,
    });
  }

  const scopeLabel = penId ? "this pen" : houseId ? "this house" : "the whole batch";

  return (
    <ScreenWrapper footer={<FormFooter saveLabel="Save Recount" onSave={handleSubmit} loading={loading} />}>
      <View style={styles.pageHeader}>
        <View style={styles.pageIconWrap}>
          <MaterialCommunityIcons name="counter" size={22} color={colors.brand} />
        </View>
        <View>
          <Text style={styles.title}>Bird Recount</Text>
          <Text style={styles.sub}>Log a physical head-count for {scopeLabel}</Text>
        </View>
      </View>
      {header}

      <FormCard label="FLOCK / BATCH">
        <SelectField label="Farm" value={farmId} options={farms} onChange={(v) => { setFarmId(v); setBatchId(""); setHouseId(""); setPenId(""); setErrors((e) => ({ ...e, farmId: "" })); }} error={errors.farmId} required loading={farmsLoading} />
        <SelectField label="Flock Batch" value={batchId} options={batches} onChange={(v) => { setBatchId(v); setHouseId(""); setPenId(""); setErrors((e) => ({ ...e, batchId: "" })); }} error={errors.batchId} required placeholder={farmId ? "Select batch…" : "Select farm first"} />
        {houses.length > 1 && <SelectField label="House" value={houseId} options={houses} onChange={(v) => { setHouseId(v); setPenId(""); }} placeholder="All houses in batch" />}
        {pens.length > 0 && <SelectField label="Pen (optional)" value={penId} options={pens} onChange={setPenId} placeholder="All pens" />}
        <DateField label="Count date" required value={date} onChangeText={(v) => { setDate(v); setErrors((e) => ({ ...e, date: "" })); }} error={errors.date} />
      </FormCard>

      <FormCard label="COUNT">
        <FormField label="Birds counted" required value={counted} onChangeText={(v) => { setCounted(v); setErrors((e) => ({ ...e, counted: "" })); }} error={errors.counted} keyboardType="numeric" placeholder="e.g. 1002" />
        <FormField label="Reason (optional)" value={reason} onChangeText={setReason} placeholder="e.g. quarterly recount" />
      </FormCard>
    </ScreenWrapper>
  );
}

const styles = StyleSheet.create({
  pageHeader: { flexDirection: "row", alignItems: "center", gap: 12 },
  pageIconWrap: {
    width: 48, height: 48, borderRadius: 12,
    backgroundColor: colors.brandLight,
    borderWidth: 1, borderColor: colors.brandMid,
    alignItems: "center", justifyContent: "center",
  },
  title: { fontSize: font.size.xl, fontFamily: font.family.extrabold, color: colors.ink },
  sub: { fontSize: font.size.sm, color: colors.inkMid, fontFamily: font.family.regular },
  penTitle: { fontSize: font.size.lg, fontFamily: font.family.extrabold, color: colors.ink },
  belongs: { fontSize: font.size.md, fontFamily: font.family.bold, color: colors.brand },
  errorText: { fontSize: font.size.sm, color: colors.error, fontFamily: font.family.regular },
  row: { flexDirection: "row", gap: spacing.md },
  half: { flex: 1 },
});
