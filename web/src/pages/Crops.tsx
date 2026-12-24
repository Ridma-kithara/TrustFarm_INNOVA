import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  CalendarDays, Edit3, Leaf, Package, Plus, RefreshCw, Sprout, Tractor, Wheat,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { fmtDate, fmtDateTime, fmtNum, humanize } from "../lib/format";
import type { CropCycle, Equipment, Farm, Harvest, ResourceLog, Zone } from "../lib/types";
import DataTable, { type Column } from "../components/DataTable";
import { PriorityBadge, StatCard, StatusBadge } from "../components/Bits";
import {
  Badge, Button, Card, EmptyState, ErrorState, Field, InlineAlert, Input, LoadingBlock, Modal,
  PageHeader, SectionHeader, Select, Tabs, Textarea, useToast,
} from "../components/ui";

function dateLocal(d = new Date()): string {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function isoToLocalInput(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function localInputToIso(value: string): string | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

type TabId = "cycles" | "harvests" | "resources" | "equipment";

export default function CropsPage() {
  const { can } = useAuth();
  const toast = useToast();
  const canManage = can("crops.manage");
  const canEquipment = can("equipment.manage");
  const [tab, setTab] = useState<TabId>("cycles");

  const farmsRes = useResource(() => api.farms(), []);
  const farms: Farm[] = farmsRes.data || [];
  const cyclesRes = useResource(() => api.cropCycles(), []);
  const harvestsRes = useResource(() => api.harvests(), []);
  const resourcesRes = useResource(() => api.resourceLogs(), []);
  const equipmentRes = useResource(() => api.equipment(), []);

  const cycles = cyclesRes.data || [];
  const harvests = harvestsRes.data || [];
  const resources = resourcesRes.data || [];
  const equipment = equipmentRes.data || [];

  const farmName = useMemo(() => new Map(farms.map((f) => [f.id, f.name])), [farms]);
  const totalHarvestKg = harvests.reduce((s, h) => s + (h.quantity_kg || 0), 0);

  /* ---------------- crop cycle modal ---------------- */
  const [cycleOpen, setCycleOpen] = useState(false);
  const [cycleForm, setCycleForm] = useState({
    farm_id: "", zone_id: "", crop_name: "", variety: "", planting_date: dateLocal(), expected_harvest: "", status: "active", notes: "",
  });
  const [cycleZones, setCycleZones] = useState<Zone[]>([]);
  const [cycleError, setCycleError] = useState<string | null>(null);
  const [cycleBusy, setCycleBusy] = useState(false);
  const [cycleFarmFilter, setCycleFarmFilter] = useState("all");
  const [cycleStatusFilter, setCycleStatusFilter] = useState("all");

  const loadZones = async (farmId: string, setter: (z: Zone[]) => void) => {
    if (!farmId) { setter([]); return; }
    try { setter(await api.farmZones(Number(farmId))); } catch { setter([]); }
  };
  useEffect(() => { if (cycleOpen) void loadZones(cycleForm.farm_id, setCycleZones); }, [cycleOpen, cycleForm.farm_id]);

  const openCycle = () => {
    setCycleForm({ farm_id: farms[0] ? String(farms[0].id) : "", zone_id: "", crop_name: "", variety: "", planting_date: dateLocal(), expected_harvest: "", status: "active", notes: "" });
    setCycleError(null);
    setCycleOpen(true);
  };
  const submitCycle = async (e: FormEvent) => {
    e.preventDefault();
    if (cycleBusy) return;
    setCycleError(null);
    if (!cycleForm.farm_id) { setCycleError("Select a farm."); return; }
    if (!cycleForm.crop_name.trim()) { setCycleError("Crop name is required."); return; }
    if (cycleForm.planting_date && cycleForm.expected_harvest && cycleForm.expected_harvest < cycleForm.planting_date) {
      setCycleError("Expected harvest cannot be before planting."); return;
    }
    setCycleBusy(true);
    try {
      await api.createCropCycle({
        farm_id: Number(cycleForm.farm_id),
        ...(cycleForm.zone_id ? { zone_id: Number(cycleForm.zone_id) } : {}),
        crop_name: cycleForm.crop_name.trim(),
        ...(cycleForm.variety.trim() ? { variety: cycleForm.variety.trim() } : {}),
        ...(cycleForm.planting_date ? { planting_date: cycleForm.planting_date } : {}),
        ...(cycleForm.expected_harvest ? { expected_harvest: cycleForm.expected_harvest } : {}),
        status: cycleForm.status,
        ...(cycleForm.notes.trim() ? { notes: cycleForm.notes.trim() } : {}),
      });
      toast.push(`Crop cycle “${cycleForm.crop_name.trim()}” created`, "success");
      setCycleOpen(false);
      await cyclesRes.reload(true);
    } catch (err) {
      setCycleError(err instanceof Error ? err.message : "Could not create crop cycle");
    } finally {
      setCycleBusy(false);
    }
  };

  /* ---------------- harvest modal ---------------- */
  const [harvestOpen, setHarvestOpen] = useState(false);
  const [harvestForm, setHarvestForm] = useState({ farm_id: "", zone_id: "", crop_name: "", quantity_kg: "", grade: "", harvested_at: dateLocal(), notes: "" });
  const [harvestZones, setHarvestZones] = useState<Zone[]>([]);
  const [harvestError, setHarvestError] = useState<string | null>(null);
  const [harvestBusy, setHarvestBusy] = useState(false);
  useEffect(() => { if (harvestOpen) void loadZones(harvestForm.farm_id, setHarvestZones); }, [harvestOpen, harvestForm.farm_id]);
  const openHarvest = (cropName?: string) => {
    setHarvestForm({ farm_id: farms[0] ? String(farms[0].id) : "", zone_id: "", crop_name: cropName || "", quantity_kg: "", grade: "", harvested_at: dateLocal(), notes: "" });
    setHarvestError(null);
    setHarvestOpen(true);
  };
  const submitHarvest = async (e: FormEvent) => {
    e.preventDefault();
    if (harvestBusy) return;
    setHarvestError(null);
    if (!harvestForm.farm_id) { setHarvestError("Select a farm."); return; }
    if (!harvestForm.crop_name.trim()) { setHarvestError("Crop name is required."); return; }
    const qty = Number(harvestForm.quantity_kg);
    if (!Number.isFinite(qty) || qty <= 0) { setHarvestError("Quantity must be a positive number of kilograms."); return; }
    setHarvestBusy(true);
    try {
      await api.createHarvest({
        farm_id: Number(harvestForm.farm_id),
        ...(harvestForm.zone_id ? { zone_id: Number(harvestForm.zone_id) } : {}),
        crop_name: harvestForm.crop_name.trim(),
        quantity_kg: qty,
        ...(harvestForm.grade.trim() ? { grade: harvestForm.grade.trim() } : {}),
        harvested_at: harvestForm.harvested_at,
        ...(harvestForm.notes.trim() ? { notes: harvestForm.notes.trim() } : {}),
      });
      toast.push("Harvest recorded", "success");
      setHarvestOpen(false);
      await harvestsRes.reload(true);
    } catch (err) {
      setHarvestError(err instanceof Error ? err.message : "Could not record harvest");
    } finally {
      setHarvestBusy(false);
    }
  };

  /* ---------------- resource log modal ---------------- */
  const [resOpen, setResOpen] = useState(false);
  const [resForm, setResForm] = useState({ farm_id: "", zone_id: "", resource_type: "water", quantity: "", unit: "L", product_name: "", applied_at: isoToLocalInput(new Date().toISOString()), notes: "" });
  const [resZones, setResZones] = useState<Zone[]>([]);
  const [resError, setResError] = useState<string | null>(null);
  const [resBusy, setResBusy] = useState(false);
  useEffect(() => { if (resOpen) void loadZones(resForm.farm_id, setResZones); }, [resOpen, resForm.farm_id]);
  const openRes = () => {
    setResForm({ farm_id: farms[0] ? String(farms[0].id) : "", zone_id: "", resource_type: "water", quantity: "", unit: "L", product_name: "", applied_at: isoToLocalInput(new Date().toISOString()), notes: "" });
    setResError(null);
    setResOpen(true);
  };
  const submitRes = async (e: FormEvent) => {
    e.preventDefault();
    if (resBusy) return;
    setResError(null);
    if (!resForm.farm_id) { setResError("Select a farm."); return; }
    const qty = Number(resForm.quantity);
    if (!Number.isFinite(qty) || qty <= 0) { setResError("Quantity must be greater than zero."); return; }
    if (!resForm.unit.trim()) { setResError("Unit is required (e.g. L, kg, hours)."); return; }
    setResBusy(true);
    try {
      await api.createResourceLog({
        farm_id: Number(resForm.farm_id),
        ...(resForm.zone_id ? { zone_id: Number(resForm.zone_id) } : {}),
        resource_type: resForm.resource_type,
        quantity: qty,
        unit: resForm.unit.trim(),
        ...(resForm.product_name.trim() ? { product_name: resForm.product_name.trim() } : {}),
        applied_at: localInputToIso(resForm.applied_at) || new Date().toISOString(),
        ...(resForm.notes.trim() ? { notes: resForm.notes.trim() } : {}),
      });
      toast.push("Resource application recorded", "success");
      setResOpen(false);
      await resourcesRes.reload(true);
    } catch (err) {
      setResError(err instanceof Error ? err.message : "Could not record resource log");
    } finally {
      setResBusy(false);
    }
  };

  /* ---------------- equipment modal ---------------- */
  const [equipModal, setEquipModal] = useState<{ mode: "create" } | { mode: "edit"; item: Equipment } | null>(null);
  const [equipForm, setEquipForm] = useState({ farm_id: "", name: "", category: "general", serial: "", quantity: "1", status: "available", purchase_ref: "" });
  const [equipError, setEquipError] = useState<string | null>(null);
  const [equipBusy, setEquipBusy] = useState(false);
  const openEquip = (item?: Equipment) => {
    if (item) {
      setEquipForm({
        farm_id: item.farm_id ? String(item.farm_id) : "", name: item.name, category: item.category,
        serial: item.serial || "", quantity: String(item.quantity), status: item.status, purchase_ref: item.purchase_ref || "",
      });
      setEquipModal({ mode: "edit", item });
    } else {
      setEquipForm({ farm_id: "", name: "", category: "general", serial: "", quantity: "1", status: "available", purchase_ref: "" });
      setEquipModal({ mode: "create" });
    }
    setEquipError(null);
  };
  const submitEquip = async (e: FormEvent) => {
    e.preventDefault();
    if (!equipModal || equipBusy) return;
    setEquipError(null);
    if (equipForm.name.trim().length < 2) { setEquipError("Name must be at least 2 characters."); return; }
    const qty = Number(equipForm.quantity);
    if (!Number.isFinite(qty) || qty < 0 || !Number.isInteger(qty)) { setEquipError("Quantity must be a whole number zero or greater."); return; }
    setEquipBusy(true);
    try {
      if (equipModal.mode === "create") {
        await api.createEquipment({
          ...(equipForm.farm_id ? { farm_id: Number(equipForm.farm_id) } : {}),
          name: equipForm.name.trim(), category: equipForm.category.trim() || "general",
          ...(equipForm.serial.trim() ? { serial: equipForm.serial.trim() } : {}),
          quantity: qty, status: equipForm.status,
          ...(equipForm.purchase_ref.trim() ? { purchase_ref: equipForm.purchase_ref.trim() } : {}),
        });
        toast.push(`Equipment “${equipForm.name.trim()}” added`, "success");
      } else {
        await api.updateEquipment(equipModal.item.id, {
          name: equipForm.name.trim(), category: equipForm.category.trim() || "general",
          serial: equipForm.serial.trim() || null, quantity: qty, status: equipForm.status,
          purchase_ref: equipForm.purchase_ref.trim() || null,
        });
        toast.push("Equipment updated", "success");
      }
      setEquipModal(null);
      await equipmentRes.reload(true);
    } catch (err) {
      setEquipError(err instanceof Error ? err.message : "Could not save equipment");
    } finally {
      setEquipBusy(false);
    }
  };

  const cycleCols: Column<CropCycle>[] = [
    {
      key: "crop", header: "Crop cycle",
      render: (c) => <div className="cell-main"><strong>{c.crop_name}</strong><small>{c.variety || "Variety not set"} · Cycle #{c.id}</small></div>,
      sortValue: (c) => c.crop_name,
      searchValue: (c) => `${c.crop_name} ${c.variety || ""} ${c.zone_name || ""} ${farmName.get(c.farm_id) || ""}`,
    },
    {
      key: "location", header: "Farm / zone",
      render: (c) => <div className="cell-main"><strong>{farmName.get(c.farm_id) || `Farm #${c.farm_id}`}</strong><small>{c.zone_name || "Whole farm"}</small></div>,
      sortValue: (c) => farmName.get(c.farm_id) || "",
    },
    { key: "planting", header: "Planted", render: (c) => c.planting_date ? fmtDate(c.planting_date) : <span className="muted">—</span>, sortValue: (c) => c.planting_date || "" },
    { key: "expected", header: "Expected harvest", render: (c) => c.expected_harvest ? fmtDate(c.expected_harvest) : <span className="muted">—</span>, sortValue: (c) => c.expected_harvest || "" },
    { key: "status", header: "Status", render: (c) => <StatusBadge status={c.status} />, sortValue: (c) => c.status },
    {
      key: "harvest", header: "Yield",
      render: (c) => canManage ? <Button size="sm" variant="ghost" icon={<Wheat size={13} />} onClick={() => openHarvest(c.crop_name)}>Record harvest</Button> : null,
    },
  ];

  const harvestCols: Column<Harvest>[] = [
    { key: "crop", header: "Crop", render: (h) => <strong>{h.crop_name}</strong>, sortValue: (h) => h.crop_name, searchValue: (h) => `${h.crop_name} ${h.grade || ""} ${h.notes || ""}` },
    { key: "farm", header: "Farm", render: (h) => farmName.get(h.farm_id) || `Farm #${h.farm_id}`, sortValue: (h) => farmName.get(h.farm_id) || "" },
    { key: "qty", header: "Quantity", render: (h) => <span className="mono">{fmtNum(h.quantity_kg, 1)} kg</span>, sortValue: (h) => h.quantity_kg },
    { key: "grade", header: "Grade", render: (h) => h.grade ? <Badge tone="green">{h.grade}</Badge> : <span className="muted">—</span>, sortValue: (h) => h.grade || "" },
    { key: "date", header: "Harvested", render: (h) => fmtDate(h.harvested_at), sortValue: (h) => h.harvested_at },
    { key: "notes", header: "Notes", className: "cell-wrap", render: (h) => <span className="cell-advice">{h.notes || "—"}</span> },
  ];

  const resCols: Column<ResourceLog>[] = [
    {
      key: "type", header: "Resource",
      render: (r) => <div className="cell-main"><strong>{humanize(r.resource_type)}</strong><small>{r.product_name || "Unspecified product"}</small></div>,
      sortValue: (r) => r.resource_type,
      searchValue: (r) => `${r.resource_type} ${r.product_name || ""} ${r.notes || ""}`,
    },
    { key: "qty", header: "Quantity", render: (r) => <span className="mono">{fmtNum(r.quantity, 2)} {r.unit}</span>, sortValue: (r) => r.quantity },
    { key: "farm", header: "Farm", render: (r) => farmName.get(r.farm_id) || `Farm #${r.farm_id}`, sortValue: (r) => farmName.get(r.farm_id) || "" },
    { key: "applied", header: "Applied", render: (r) => fmtDateTime(r.applied_at), sortValue: (r) => new Date(r.applied_at).getTime() },
    { key: "notes", header: "Notes", className: "cell-wrap", render: (r) => <span className="cell-advice">{r.notes || "—"}</span> },
  ];

  const equipCols: Column<Equipment>[] = [
    {
      key: "name", header: "Equipment",
      render: (e) => <div className="cell-main"><strong>{e.name}</strong><small>{e.category}{e.serial ? ` · ${e.serial}` : ""}</small></div>,
      sortValue: (e) => e.name,
      searchValue: (e) => `${e.name} ${e.category} ${e.serial || ""} ${e.purchase_ref || ""}`,
    },
    { key: "farm", header: "Farm", render: (e) => e.farm_id ? farmName.get(e.farm_id) || `Farm #${e.farm_id}` : <span className="muted">Shared / unassigned</span>, sortValue: (e) => (e.farm_id ? farmName.get(e.farm_id) || "" : "") },
    { key: "qty", header: "Quantity", render: (e) => <span className="mono">{e.quantity}</span>, sortValue: (e) => e.quantity },
    { key: "status", header: "Status", render: (e) => <StatusBadge status={e.status} />, sortValue: (e) => e.status },
    { key: "ref", header: "Purchase ref", render: (e) => e.purchase_ref || <span className="muted">—</span> },
    ...(canEquipment ? [{
      key: "actions", header: "Actions", className: "cell-actions",
      render: (e: Equipment) => <Button size="sm" variant="ghost" icon={<Edit3 size={13} />} onClick={() => openEquip(e)}>Edit</Button>,
    } satisfies Column<Equipment>] : []),
  ];

  const noFarms = !farmsRes.loading && farms.length === 0;

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Agronomy"
        title="Crops & inventory"
        subtitle="Crop cycles, harvests, input applications and farm equipment — kept beside live sensor trust and advisory guidance."
        actions={(
          <Button variant="ghost" icon={<RefreshCw size={15} />} loading={cyclesRes.loading || resourcesRes.loading} onClick={() => { void farmsRes.reload(true); void cyclesRes.reload(true); void harvestsRes.reload(true); void resourcesRes.reload(true); void equipmentRes.reload(true); }}>Refresh</Button>
        )}
      />

      {noFarms && (
        <InlineAlert tone="info" title="No farms yet" action={can("farms.manage") ? <Link to="/app/farms" className="btn btn-secondary btn-sm">Open farms</Link> : undefined}>
          Agronomy records are scoped to farms. Create a farm first to add crop cycles, harvests, resource applications and equipment.
        </InlineAlert>
      )}

      <div className="stat-grid stat-grid-4">
        <StatCard label="Crop cycles" value={cycles.length} sub={`${cycles.filter((c) => c.status === "active").length} active`} icon={<Sprout size={18} />} tone="green" loading={cyclesRes.loading && !cyclesRes.data} />
        <StatCard label="Recorded harvest" value={`${fmtNum(totalHarvestKg, 0)} kg`} sub={`${harvests.length} harvest ${harvests.length === 1 ? "entry" : "entries"}`} icon={<Wheat size={18} />} tone="amber" loading={harvestsRes.loading && !harvestsRes.data} />
        <StatCard label="Input applications" value={resources.length} sub="Water, fertiliser, pesticide, fuel, labour" icon={<Leaf size={18} />} tone="blue" loading={resourcesRes.loading && !resourcesRes.data} />
        <StatCard label="Equipment items" value={equipment.length} sub={`${equipment.filter((e) => e.status === "maintenance").length} in maintenance`} icon={<Tractor size={18} />} tone="plain" loading={equipmentRes.loading && !equipmentRes.data} />
      </div>

      <Tabs
        ariaLabel="Agronomy sections"
        value={tab}
        onChange={(v) => setTab(v as TabId)}
        tabs={[
          { id: "cycles", label: "Crop cycles", icon: <Sprout size={15} />, badge: cycles.length },
          { id: "harvests", label: "Harvests", icon: <Wheat size={15} />, badge: harvests.length },
          { id: "resources", label: "Resource logs", icon: <Leaf size={15} />, badge: resources.length },
          { id: "equipment", label: "Equipment", icon: <Tractor size={15} />, badge: equipment.length },
        ]}
      />

      {tab === "cycles" && (
        <Card>
          <SectionHeader
            eyebrow="Planting plan"
            title="Crop cycles"
            subtitle="Track what is planted where, from planning through harvest."
            actions={canManage ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openCycle} disabled={noFarms}>New crop cycle</Button> : undefined}
          />
          <DataTable
            rows={cycles}
            columns={canManage ? cycleCols : cycleCols.filter((c) => c.key !== "harvest")}
            rowKey={(c) => c.id}
            loading={cyclesRes.loading}
            error={cyclesRes.error}
            onRetry={() => void cyclesRes.reload()}
            pageSize={10}
            searchPlaceholder="Search crops, varieties, zones…"
            filter={(c) => (cycleFarmFilter === "all" || String(c.farm_id) === cycleFarmFilter) && (cycleStatusFilter === "all" || c.status === cycleStatusFilter)}
            toolbarExtra={(
              <>
                <label className="inline-select"><span>Farm</span>
                  <Select value={cycleFarmFilter} onChange={(e) => setCycleFarmFilter(e.target.value)} aria-label="Filter crop cycles by farm">
                    <option value="all">All farms</option>
                    {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </Select>
                </label>
                <label className="inline-select"><span>Status</span>
                  <Select value={cycleStatusFilter} onChange={(e) => setCycleStatusFilter(e.target.value)} aria-label="Filter crop cycles by status">
                    <option value="all">All statuses</option>
                    <option value="planned">Planned</option>
                    <option value="active">Active</option>
                    <option value="harvested">Harvested</option>
                    <option value="abandoned">Abandoned</option>
                  </Select>
                </label>
              </>
            )}
            emptyIcon={<Sprout size={24} />}
            emptyTitle="No crop cycles yet"
            emptyDescription={canManage ? "Record a crop cycle to track planting dates, expected harvest and yields." : "Ask a manager or administrator to add crop cycles. Your role can view agronomy records."}
            emptyAction={canManage && !noFarms ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openCycle}>Add crop cycle</Button> : undefined}
          />
        </Card>
      )}

      {tab === "harvests" && (
        <Card>
          <SectionHeader
            eyebrow="Yield"
            title="Harvest records"
            subtitle="Quantities in kilograms with grade and date for traceability."
            actions={canManage ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={() => openHarvest()} disabled={noFarms}>Record harvest</Button> : undefined}
          />
          <DataTable
            rows={harvests}
            columns={harvestCols}
            rowKey={(h) => h.id}
            loading={harvestsRes.loading}
            error={harvestsRes.error}
            onRetry={() => void harvestsRes.reload()}
            pageSize={10}
            searchPlaceholder="Search crop, grade or notes…"
            initialSort={{ key: "date", dir: "desc" }}
            emptyIcon={<Wheat size={24} />}
            emptyTitle="No harvests recorded yet"
            emptyDescription={canManage ? "Record harvested quantities when a crop cycle is picked." : "Harvest entries will appear here once recorded by the farm team."}
            emptyAction={canManage && !noFarms ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={() => openHarvest()}>Record first harvest</Button> : undefined}
          />
        </Card>
      )}

      {tab === "resources" && (
        <Card>
          <SectionHeader
            eyebrow="Inputs"
            title="Resource application log"
            subtitle="Water, fertiliser, pesticide, fuel and labour applications with quantity and product."
            actions={canManage ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openRes} disabled={noFarms}>Log application</Button> : undefined}
          />
          <DataTable
            rows={resources}
            columns={resCols}
            rowKey={(r) => r.id}
            loading={resourcesRes.loading}
            error={resourcesRes.error}
            onRetry={() => void resourcesRes.reload()}
            pageSize={10}
            searchPlaceholder="Search resource type, product or notes…"
            initialSort={{ key: "applied", dir: "desc" }}
            emptyIcon={<Leaf size={24} />}
            emptyTitle="No resource applications yet"
            emptyDescription={canManage ? "Log irrigation water, fertiliser or other inputs to keep field records complete." : "Resource records logged by managers will appear here."}
            emptyAction={canManage && !noFarms ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openRes}>Log first application</Button> : undefined}
          />
        </Card>
      )}

      {tab === "equipment" && (
        <Card>
          <SectionHeader
            eyebrow="Assets"
            title="Farm equipment"
            subtitle="Machinery, tools and inventory with status and purchase reference."
            actions={canEquipment ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={() => openEquip()}>Add equipment</Button> : undefined}
          />
          <DataTable
            rows={equipment}
            columns={equipCols}
            rowKey={(e) => e.id}
            loading={equipmentRes.loading}
            error={equipmentRes.error}
            onRetry={() => void equipmentRes.reload()}
            pageSize={10}
            searchPlaceholder="Search equipment, category or serial…"
            emptyIcon={<Tractor size={24} />}
            emptyTitle="No equipment recorded"
            emptyDescription={canEquipment ? "Add pumps, tools, tanks or machinery to keep an inventory for maintenance." : "Equipment registered by managers will appear here."}
            emptyAction={canEquipment ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={() => openEquip()}>Add first item</Button> : undefined}
          />
        </Card>
      )}

      {/* Crop cycle modal */}
      <Modal
        open={cycleOpen}
        onClose={() => { if (!cycleBusy) setCycleOpen(false); }}
        title="New crop cycle"
        description="Assign a crop to a farm or specific zone with planting and expected harvest dates."
        size="lg"
        footer={(
          <>
            <Button variant="ghost" disabled={cycleBusy} onClick={() => setCycleOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={cycleBusy} icon={<Sprout size={15} />} onClick={(e) => void submitCycle(e as unknown as FormEvent)}>Create cycle</Button>
          </>
        )}
      >
        {cycleError && <InlineAlert tone="danger" title="Could not create crop cycle">{cycleError}</InlineAlert>}
        <form className="form-grid" onSubmit={submitCycle}>
          <Field label="Farm" htmlFor="cy-farm" required>
            <Select id="cy-farm" data-autofocus value={cycleForm.farm_id} onChange={(e) => setCycleForm({ ...cycleForm, farm_id: e.target.value, zone_id: "" })}>
              <option value="">Select a farm…</option>
              {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </Select>
          </Field>
          <Field label="Zone (optional)" htmlFor="cy-zone">
            <Select id="cy-zone" value={cycleForm.zone_id} onChange={(e) => setCycleForm({ ...cycleForm, zone_id: e.target.value })} disabled={!cycleForm.farm_id}>
              <option value="">Whole farm</option>
              {cycleZones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
            </Select>
          </Field>
          <Field label="Crop name" htmlFor="cy-crop" required>
            <Input id="cy-crop" value={cycleForm.crop_name} onChange={(e) => setCycleForm({ ...cycleForm, crop_name: e.target.value })} placeholder="e.g. Tomato, Tea, Cabbage" maxLength={120} />
          </Field>
          <Field label="Variety" htmlFor="cy-variety">
            <Input id="cy-variety" value={cycleForm.variety} onChange={(e) => setCycleForm({ ...cycleForm, variety: e.target.value })} placeholder="Optional" maxLength={120} />
          </Field>
          <Field label="Planting date" htmlFor="cy-planted">
            <Input id="cy-planted" type="date" value={cycleForm.planting_date} onChange={(e) => setCycleForm({ ...cycleForm, planting_date: e.target.value })} />
          </Field>
          <Field label="Expected harvest" htmlFor="cy-harvest">
            <Input id="cy-harvest" type="date" value={cycleForm.expected_harvest} onChange={(e) => setCycleForm({ ...cycleForm, expected_harvest: e.target.value })} />
          </Field>
          <Field label="Status" htmlFor="cy-status">
            <Select id="cy-status" value={cycleForm.status} onChange={(e) => setCycleForm({ ...cycleForm, status: e.target.value })}>
              <option value="planned">Planned</option>
              <option value="active">Active</option>
              <option value="harvested">Harvested</option>
              <option value="abandoned">Abandoned</option>
            </Select>
          </Field>
          <Field label="Notes" htmlFor="cy-notes" className="span-2">
            <Textarea id="cy-notes" rows={2} value={cycleForm.notes} onChange={(e) => setCycleForm({ ...cycleForm, notes: e.target.value })} placeholder="Optional agronomic notes" maxLength={2000} />
          </Field>
          <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
        </form>
      </Modal>

      {/* Harvest modal */}
      <Modal
        open={harvestOpen}
        onClose={() => { if (!harvestBusy) setHarvestOpen(false); }}
        title="Record harvest"
        description="Yield is recorded in kilograms against the farm and optional zone."
        size="md"
        footer={(
          <>
            <Button variant="ghost" disabled={harvestBusy} onClick={() => setHarvestOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={harvestBusy} icon={<Wheat size={15} />} onClick={(e) => void submitHarvest(e as unknown as FormEvent)}>Save harvest</Button>
          </>
        )}
      >
        {harvestError && <InlineAlert tone="danger" title="Could not record harvest">{harvestError}</InlineAlert>}
        <form className="form-grid" onSubmit={submitHarvest}>
          <Field label="Farm" htmlFor="hv-farm" required>
            <Select id="hv-farm" data-autofocus value={harvestForm.farm_id} onChange={(e) => setHarvestForm({ ...harvestForm, farm_id: e.target.value, zone_id: "" })}>
              <option value="">Select a farm…</option>
              {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </Select>
          </Field>
          <Field label="Zone (optional)" htmlFor="hv-zone">
            <Select id="hv-zone" value={harvestForm.zone_id} onChange={(e) => setHarvestForm({ ...harvestForm, zone_id: e.target.value })} disabled={!harvestForm.farm_id}>
              <option value="">Whole farm</option>
              {harvestZones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
            </Select>
          </Field>
          <Field label="Crop name" htmlFor="hv-crop" required>
            <Input id="hv-crop" value={harvestForm.crop_name} onChange={(e) => setHarvestForm({ ...harvestForm, crop_name: e.target.value })} placeholder="e.g. Tomato" maxLength={120} />
          </Field>
          <Field label="Quantity (kg)" htmlFor="hv-qty" required>
            <Input id="hv-qty" inputMode="decimal" value={harvestForm.quantity_kg} onChange={(e) => setHarvestForm({ ...harvestForm, quantity_kg: e.target.value })} placeholder="e.g. 125.5" />
          </Field>
          <Field label="Grade" htmlFor="hv-grade">
            <Input id="hv-grade" value={harvestForm.grade} onChange={(e) => setHarvestForm({ ...harvestForm, grade: e.target.value })} placeholder="e.g. A, B, export" maxLength={40} />
          </Field>
          <Field label="Harvest date" htmlFor="hv-date" required>
            <Input id="hv-date" type="date" value={harvestForm.harvested_at} onChange={(e) => setHarvestForm({ ...harvestForm, harvested_at: e.target.value })} />
          </Field>
          <Field label="Notes" htmlFor="hv-notes" className="span-2">
            <Textarea id="hv-notes" rows={2} value={harvestForm.notes} onChange={(e) => setHarvestForm({ ...harvestForm, notes: e.target.value })} placeholder="Optional" maxLength={1000} />
          </Field>
          <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
        </form>
      </Modal>

      {/* Resource log modal */}
      <Modal
        open={resOpen}
        onClose={() => { if (!resBusy) setResOpen(false); }}
        title="Log resource application"
        description="Record water, fertiliser, pesticide, fuel or labour applied to a farm or zone."
        size="lg"
        footer={(
          <>
            <Button variant="ghost" disabled={resBusy} onClick={() => setResOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={resBusy} icon={<Package size={15} />} onClick={(e) => void submitRes(e as unknown as FormEvent)}>Save record</Button>
          </>
        )}
      >
        {resError && <InlineAlert tone="danger" title="Could not save record">{resError}</InlineAlert>}
        <form className="form-grid" onSubmit={submitRes}>
          <Field label="Farm" htmlFor="rs-farm" required>
            <Select id="rs-farm" data-autofocus value={resForm.farm_id} onChange={(e) => setResForm({ ...resForm, farm_id: e.target.value, zone_id: "" })}>
              <option value="">Select a farm…</option>
              {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </Select>
          </Field>
          <Field label="Zone (optional)" htmlFor="rs-zone">
            <Select id="rs-zone" value={resForm.zone_id} onChange={(e) => setResForm({ ...resForm, zone_id: e.target.value })} disabled={!resForm.farm_id}>
              <option value="">Whole farm</option>
              {resZones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
            </Select>
          </Field>
          <Field label="Resource type" htmlFor="rs-type" required>
            <Select id="rs-type" value={resForm.resource_type} onChange={(e) => setResForm({ ...resForm, resource_type: e.target.value })}>
              <option value="water">Water</option>
              <option value="fertilizer">Fertiliser</option>
              <option value="pesticide">Pesticide</option>
              <option value="fuel">Fuel</option>
              <option value="labour">Labour</option>
              <option value="other">Other</option>
            </Select>
          </Field>
          <Field label="Product name" htmlFor="rs-product">
            <Input id="rs-product" value={resForm.product_name} onChange={(e) => setResForm({ ...resForm, product_name: e.target.value })} placeholder="Optional product or brand" maxLength={160} />
          </Field>
          <Field label="Quantity" htmlFor="rs-qty" required>
            <Input id="rs-qty" inputMode="decimal" value={resForm.quantity} onChange={(e) => setResForm({ ...resForm, quantity: e.target.value })} placeholder="e.g. 250" />
          </Field>
          <Field label="Unit" htmlFor="rs-unit" required hint="e.g. L, kg, hours">
            <Input id="rs-unit" value={resForm.unit} onChange={(e) => setResForm({ ...resForm, unit: e.target.value })} maxLength={30} />
          </Field>
          <Field label="Applied at" htmlFor="rs-date" className="span-2">
            <Input id="rs-date" type="datetime-local" value={resForm.applied_at} onChange={(e) => setResForm({ ...resForm, applied_at: e.target.value })} />
          </Field>
          <Field label="Notes" htmlFor="rs-notes" className="span-2">
            <Textarea id="rs-notes" rows={2} value={resForm.notes} onChange={(e) => setResForm({ ...resForm, notes: e.target.value })} placeholder="Optional application notes" maxLength={1000} />
          </Field>
          <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
        </form>
      </Modal>

      {/* Equipment modal */}
      <Modal
        open={equipModal !== null}
        onClose={() => { if (!equipBusy) setEquipModal(null); }}
        title={equipModal?.mode === "edit" ? "Edit equipment" : "Add equipment"}
        description={equipModal?.mode === "edit" ? `Equipment #${equipModal.item.id}` : "Add machinery, tools or inventory for maintenance tracking."}
        size="md"
        footer={(
          <>
            <Button variant="ghost" disabled={equipBusy} onClick={() => setEquipModal(null)}>Cancel</Button>
            <Button variant="primary" loading={equipBusy} icon={equipModal?.mode === "edit" ? <Edit3 size={15} /> : <Plus size={15} />} onClick={(e) => void submitEquip(e as unknown as FormEvent)}>{equipModal?.mode === "edit" ? "Save changes" : "Add equipment"}</Button>
          </>
        )}
      >
        {equipError && <InlineAlert tone="danger" title="Could not save equipment">{equipError}</InlineAlert>}
        <form className="form-grid" onSubmit={submitEquip}>
          <Field label="Name" htmlFor="eq-name" required className="span-2">
            <Input id="eq-name" data-autofocus value={equipForm.name} onChange={(e) => setEquipForm({ ...equipForm, name: e.target.value })} placeholder="e.g. Water pump P-02" maxLength={160} />
          </Field>
          <Field label="Category" htmlFor="eq-cat">
            <Input id="eq-cat" value={equipForm.category} onChange={(e) => setEquipForm({ ...equipForm, category: e.target.value })} placeholder="e.g. pump, tool, vehicle" maxLength={60} />
          </Field>
          <Field label="Status" htmlFor="eq-status">
            <Select id="eq-status" value={equipForm.status} onChange={(e) => setEquipForm({ ...equipForm, status: e.target.value })}>
              <option value="available">Available</option>
              <option value="in_use">In use</option>
              <option value="maintenance">Maintenance</option>
              <option value="retired">Retired</option>
              <option value="lost">Lost</option>
            </Select>
          </Field>
          <Field label="Farm (optional)" htmlFor="eq-farm">
            <Select id="eq-farm" value={equipForm.farm_id} onChange={(e) => setEquipForm({ ...equipForm, farm_id: e.target.value })} disabled={equipModal?.mode === "edit"}>
              <option value="">Shared / not farm-specific</option>
              {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </Select>
          </Field>
          <Field label="Quantity" htmlFor="eq-qty" required>
            <Input id="eq-qty" type="number" min={0} step={1} value={equipForm.quantity} onChange={(e) => setEquipForm({ ...equipForm, quantity: e.target.value })} />
          </Field>
          <Field label="Serial number / tag" htmlFor="eq-serial">
            <Input id="eq-serial" value={equipForm.serial} onChange={(e) => setEquipForm({ ...equipForm, serial: e.target.value })} maxLength={120} />
          </Field>
          <Field label="Purchase reference" htmlFor="eq-ref">
            <Input id="eq-ref" value={equipForm.purchase_ref} onChange={(e) => setEquipForm({ ...equipForm, purchase_ref: e.target.value })} placeholder="Invoice or PO number" maxLength={120} />
          </Field>
          <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
        </form>
      </Modal>

      <p className="page-updated muted small"><CalendarDays size={12} aria-hidden="true" /> Agronomy records are informational and audited. They never trigger irrigation or machinery automatically.</p>
    </div>
  );
}
