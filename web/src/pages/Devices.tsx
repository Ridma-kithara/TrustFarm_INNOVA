import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  Archive, BatteryCharging, Cpu, Edit3, KeyRound, MapPin, Plus, Radio, RefreshCw, ShieldAlert,
  ShieldCheck, Smartphone, Wifi, WifiOff,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { fmtDate, fmtDateTime, fmtNum, humanize, timeAgo, timeUntil } from "../lib/format";
import type { Device, DeviceHistoryItem, Farm, Member, Zone } from "../lib/types";
import DataTable, { type Column } from "../components/DataTable";
import { KeyValue, PageNote, StatCard, StatusBadge } from "../components/Bits";
import {
  Badge, Button, Card, ConfirmDialog, CopyButton, EmptyState, ErrorState, Field, InlineAlert,
  Input, LoadingBlock, Modal, PageHeader, SectionHeader, Select, Textarea, useToast,
} from "../components/ui";

function DeviceHealthBadge({ device }: { device: Device }) {
  const h = device.health || "unknown";
  const tone = h === "online" ? "green" : h === "offline" ? "amber" : h === "stolen" || h === "faulty" ? "red" : "neutral";
  const Icon = h === "online" ? <Wifi size={12} /> : h === "offline" ? <WifiOff size={12} /> : <Cpu size={12} />;
  return <Badge tone={tone} icon={Icon}>{humanize(h)}</Badge>;
}

/* ------------------------------------------------------------------ */
/* Customer devices workspace                                           */
/* ------------------------------------------------------------------ */
export function DevicesPage() {
  const { can } = useAuth();
  const toast = useToast();
  const canManage = can("devices.manage");
  const devicesRes = useResource(() => api.devices(), [], { pollMs: 60000 });
  const farmsRes = useResource(() => api.farms(), []);
  const devices = devicesRes.data || [];
  const farms: Farm[] = farmsRes.data || [];

  const online = devices.filter((d) => d.health === "online").length;
  const offline = devices.filter((d) => d.health === "offline").length;
  const inventory = devices.filter((d) => ["inventory", "provisioning", "commissioning"].includes(d.status)).length;
  const blocklisted = devices.filter((d) => d.blocklisted).length;

  const [detailId, setDetailId] = useState<number | null>(null);
  const detailRes = useResource(
    () => (detailId ? api.device(detailId) : Promise.resolve(null as unknown as Device)),
    [detailId],
    { enabled: detailId !== null },
  );
  const historyRes = useResource(
    () => (detailId ? api.deviceHistory(detailId) : Promise.resolve([] as DeviceHistoryItem[])),
    [detailId],
    { enabled: detailId !== null },
  );
  const activeDetail = detailRes.data || devices.find((d) => d.id === detailId) || null;

  /* provisioning token */
  const [provOpen, setProvOpen] = useState(false);
  const [provForm, setProvForm] = useState({ farm_id: "", zone_id: "", expires_minutes: "30", device_id: "" });
  const [provZones, setProvZones] = useState<Zone[]>([]);
  const [provBusy, setProvBusy] = useState(false);
  const [provError, setProvError] = useState<string | null>(null);
  const [provResult, setProvResult] = useState<{ token: string; expires_at: string; farm_id: number; zone_id: number | null } | null>(null);

  useEffect(() => {
    if (!provOpen || !provForm.farm_id) { setProvZones([]); return; }
    let cancelled = false;
    api.farmZones(Number(provForm.farm_id)).then((z) => { if (!cancelled) setProvZones(z); }).catch(() => { if (!cancelled) setProvZones([]); });
    return () => { cancelled = true; };
  }, [provOpen, provForm.farm_id]);

  const submitProvision = async (e: FormEvent) => {
    e.preventDefault();
    if (provBusy) return;
    setProvError(null);
    if (!provForm.farm_id) { setProvError("Select the farm where the device will be installed."); return; }
    setProvBusy(true);
    try {
      const res = await api.provisioningToken({
        farm_id: Number(provForm.farm_id),
        ...(provForm.zone_id ? { zone_id: Number(provForm.zone_id) } : {}),
        ...(provForm.device_id.trim() ? { device_id: Number(provForm.device_id.trim()) } : {}),
        expires_minutes: Math.min(120, Math.max(5, Number(provForm.expires_minutes) || 30)),
      });
      setProvResult(res);
      toast.push("Provisioning token generated — shown once", "success");
    } catch (err) {
      setProvError(err instanceof Error ? err.message : "Could not create provisioning token");
    } finally {
      setProvBusy(false);
    }
  };

  /* rotate credential */
  const [rotateTarget, setRotateTarget] = useState<Device | null>(null);
  const [rotateBusy, setRotateBusy] = useState(false);
  const [rotateResult, setRotateResult] = useState<{ username: string; password: string; client_id: string } | null>(null);
  const doRotate = async () => {
    if (!rotateTarget || rotateBusy) return;
    setRotateBusy(true);
    try {
      const res = await api.rotateCredential(rotateTarget.id);
      setRotateResult({ username: res.username, password: res.password, client_id: res.client_id });
      toast.push("Device credential rotated. Previous credential revoked.", "success");
      setRotateTarget(null);
      await devicesRes.reload(true);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not rotate credential", "error");
    } finally {
      setRotateBusy(false);
    }
  };

  /* revoke */
  const [revokeTarget, setRevokeTarget] = useState<Device | null>(null);
  const [revokeForm, setRevokeForm] = useState({ status: "retired", reason: "" });
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const doRevoke = async () => {
    if (!revokeTarget || revokeBusy) return;
    setRevokeError(null);
    if (revokeForm.reason.trim().length < 3) { setRevokeError("Give a reason of at least 3 characters."); return; }
    setRevokeBusy(true);
    try {
      await api.revokeDevice(revokeTarget.id, revokeForm.reason.trim(), revokeForm.status);
      toast.push(`Device ${revokeTarget.serial_uid} marked ${revokeForm.status}`, "success");
      setRevokeTarget(null);
      await devicesRes.reload(true);
    } catch (err) {
      setRevokeError(err instanceof Error ? err.message : "Could not revoke device");
    } finally {
      setRevokeBusy(false);
    }
  };

  /* assign */
  const [assignTarget, setAssignTarget] = useState<Device | null>(null);
  const [assignFarmId, setAssignFarmId] = useState("");
  const [assignZones, setAssignZones] = useState<Zone[]>([]);
  const [assignZoneId, setAssignZoneId] = useState("");
  const [assignReason, setAssignReason] = useState("");
  const [assignError, setAssignError] = useState<string | null>(null);
  const [assignBusy, setAssignBusy] = useState(false);
  useEffect(() => {
    if (!assignTarget || !assignFarmId) { setAssignZones([]); return; }
    let cancelled = false;
    api.farmZones(Number(assignFarmId)).then((z) => { if (!cancelled) setAssignZones(z); }).catch(() => { if (!cancelled) setAssignZones([]); });
    return () => { cancelled = true; };
  }, [assignTarget, assignFarmId]);
  const openAssign = (d: Device) => {
    setAssignTarget(d);
    const farmId = d.assignment?.farm_id ? String(d.assignment.farm_id) : (farms[0] ? String(farms[0].id) : "");
    setAssignFarmId(farmId);
    setAssignZoneId(d.assignment?.zone_id ? String(d.assignment.zone_id) : "");
    setAssignReason("");
    setAssignError(null);
  };
  const doAssign = async () => {
    if (!assignTarget || assignBusy) return;
    setAssignError(null);
    if (!assignZoneId) { setAssignError("Select the zone where this device is installed."); return; }
    setAssignBusy(true);
    try {
      await api.assignDevice(assignTarget.id, Number(assignZoneId), assignReason.trim() || undefined);
      toast.push("Device assignment updated", "success");
      setAssignTarget(null);
      await devicesRes.reload(true);
      if (detailId === assignTarget.id) { void detailRes.reload(true); void historyRes.reload(true); }
    } catch (err) {
      setAssignError(err instanceof Error ? err.message : "Could not assign device");
    } finally {
      setAssignBusy(false);
    }
  };

  const columns: Column<Device>[] = [
    {
      key: "serial", header: "Device",
      render: (d) => (
        <div className="cell-main">
          <strong className="mono">{d.serial_uid}</strong>
          <small>{d.model}{d.firmware_version ? ` · fw ${d.firmware_version}` : ""}</small>
        </div>
      ),
      sortValue: (d) => d.serial_uid,
      searchValue: (d) => `${d.serial_uid} ${d.model} ${d.firmware_version || ""} ${d.assignment?.zone_name || ""} ${d.assignment?.farm_name || ""}`,
    },
    {
      key: "health", header: "Health",
      render: (d) => (
        <div className="cell-stack">
          <DeviceHealthBadge device={d} />
          <StatusBadge status={d.status} />
        </div>
      ),
      sortValue: (d) => d.health,
    },
    {
      key: "assignment", header: "Installed at",
      render: (d) => d.assignment ? (
        <div className="cell-main">
          <strong>{d.assignment.zone_name || `Zone #${d.assignment.zone_id}`}</strong>
          <small>{d.assignment.farm_name || "Farm"}</small>
        </div>
      ) : <span className="muted">Not assigned</span>,
      sortValue: (d) => d.assignment?.zone_name || "",
    },
    {
      key: "last_seen", header: "Last seen",
      render: (d) => <span title={fmtDateTime(d.last_seen_at)}>{d.last_seen_at ? timeAgo(d.last_seen_at) : "Never reported"}</span>,
      sortValue: (d) => (d.last_seen_at ? new Date(d.last_seen_at).getTime() : 0),
    },
    {
      key: "warranty", header: "Warranty",
      render: (d) => d.warranty_end ? (
        <span className={new Date(d.warranty_end).getTime() < Date.now() ? "text-danger" : ""}>Ends {fmtDate(d.warranty_end)}</span>
      ) : <span className="muted">—</span>,
      sortValue: (d) => (d.warranty_end ? new Date(d.warranty_end).getTime() : 0),
    },
    {
      key: "actions", header: "Actions", className: "cell-actions",
      render: (d) => (
        <div className="row-actions">
          <Button size="sm" variant="secondary" onClick={() => setDetailId(d.id)}>Details</Button>
          {canManage && d.status !== "retired" && d.status !== "stolen" && (
            <Button size="sm" variant="ghost" icon={<MapPin size={13} />} onClick={() => openAssign(d)}>Assign</Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Operations"
        title="Devices"
        subtitle="Provisioned sensors installed on your farms. Credentials, assignments and health are managed by the platform team and your farm managers."
        actions={(
          <>
            <Button variant="ghost" icon={<RefreshCw size={15} />} loading={devicesRes.loading} onClick={() => void devicesRes.reload(true)}>Refresh</Button>
            {canManage && (
              <Button variant="primary" icon={<KeyRound size={15} />} onClick={() => { setProvResult(null); setProvError(null); setProvForm({ farm_id: farms[0] ? String(farms[0].id) : "", zone_id: "", expires_minutes: "30", device_id: "" }); setProvOpen(true); }}>
                Provisioning token
              </Button>
            )}
          </>
        )}
      />

      <div className="stat-grid stat-grid-4">
        <StatCard label="Total devices" value={devices.length} sub={`${inventory} awaiting commissioning`} icon={<Cpu size={18} />} tone="blue" loading={devicesRes.loading && !devicesRes.data} />
        <StatCard label="Online" value={online} sub="Seen within the last 10 minutes" icon={<Wifi size={18} />} tone={online > 0 ? "green" : "plain"} loading={devicesRes.loading && !devicesRes.data} />
        <StatCard label="Offline" value={offline} sub="No recent telemetry" icon={<WifiOff size={18} />} tone={offline > 0 ? "amber" : "green"} loading={devicesRes.loading && !devicesRes.data} />
        <StatCard label="Blocklisted" value={blocklisted} sub="Stolen or revoked sensors" icon={<ShieldAlert size={18} />} tone={blocklisted > 0 ? "red" : "plain"} loading={devicesRes.loading && !devicesRes.data} />
      </div>

      <PageNote icon={<ShieldCheck size={16} />}>
        Every device has its own MQTT username, password and pinned client ID. Secrets are shown once at provisioning or rotation — the server stores only hashes. Hardware is advisory-only; TrustFarm never switches pumps or valves.
      </PageNote>

      <Card>
        <SectionHeader
          eyebrow="Fleet"
          title="Installed devices"
          subtitle="Health is estimated from received telemetry time — device clocks are not trusted for freshness."
        />
        <DataTable
          rows={devices}
          columns={columns}
          rowKey={(d) => d.id}
          loading={devicesRes.loading}
          error={devicesRes.error}
          onRetry={() => void devicesRes.reload()}
          pageSize={10}
          searchPlaceholder="Search serial, model, zone or farm…"
          emptyIcon={<Cpu size={24} />}
          emptyTitle="No devices provisioned yet"
          emptyDescription={canManage ? "Generate a provisioning token after the platform team registers your sensor serial, then claim it from the device setup flow." : "Ask a manager or administrator to provision a device for a zone."}
          emptyAction={canManage && farms.length > 0 ? <Button variant="primary" size="sm" icon={<KeyRound size={14} />} onClick={() => { setProvResult(null); setProvForm({ farm_id: String(farms[0].id), zone_id: "", expires_minutes: "30", device_id: "" }); setProvOpen(true); }}>Create provisioning token</Button> : undefined}
        />
      </Card>

      {/* Device detail modal */}
      <Modal
        open={detailId !== null}
        onClose={() => setDetailId(null)}
        title={activeDetail ? activeDetail.serial_uid : "Device details"}
        description={activeDetail ? `${activeDetail.model} · Device #${activeDetail.id}` : undefined}
        size="lg"
        footer={(
          <>
            <Button variant="ghost" onClick={() => setDetailId(null)}>Close</Button>
            {canManage && activeDetail && activeDetail.status !== "retired" && activeDetail.status !== "stolen" && (
              <>
                <Button variant="secondary" icon={<KeyRound size={14} />} onClick={() => { setRotateTarget(activeDetail); }}>Rotate credential</Button>
                <Button variant="secondary" icon={<MapPin size={14} />} onClick={() => { setDetailId(null); openAssign(activeDetail); }}>Assign zone</Button>
                <Button variant="danger" icon={<Archive size={14} />} onClick={() => { setRevokeTarget(activeDetail); setRevokeForm({ status: "retired", reason: "" }); setRevokeError(null); }}>Retire / revoke</Button>
              </>
            )}
          </>
        )}
      >
        {detailRes.loading && !detailRes.data ? (
          <LoadingBlock label="Loading device details" rows={4} />
        ) : detailRes.error && !detailRes.data ? (
          <ErrorState message={detailRes.error} onRetry={() => void detailRes.reload()} />
        ) : activeDetail ? (
          <div className="stack-gap">
            <div className="row wrap gap-sm">
              <DeviceHealthBadge device={activeDetail} />
              <StatusBadge status={activeDetail.status} />
              {activeDetail.blocklisted && <Badge tone="red" icon={<ShieldAlert size={12} />}>Blocklisted</Badge>}
              <Badge tone={activeDetail.assignment ? "blue" : "neutral"} icon={<MapPin size={12} />}>
                {activeDetail.assignment ? `${activeDetail.assignment.farm_name || "Farm"} / ${activeDetail.assignment.zone_name || `Zone #${activeDetail.assignment.zone_id}`}` : "Not assigned"}
              </Badge>
            </div>
            <div className="meta-grid meta-grid-3">
              <KeyValue label="Serial UID"><span className="mono">{activeDetail.serial_uid}</span></KeyValue>
              <KeyValue label="Model">{activeDetail.model}</KeyValue>
              <KeyValue label="Firmware">{activeDetail.firmware_version || "—"}</KeyValue>
              <KeyValue label="Hardware revision">{activeDetail.hardware_revision || "—"}</KeyValue>
              <KeyValue label="Last seen">{activeDetail.last_seen_at ? `${timeAgo(activeDetail.last_seen_at)} · ${fmtDateTime(activeDetail.last_seen_at)}` : "Never"}</KeyValue>
              <KeyValue label="Warranty">{activeDetail.warranty_start || activeDetail.warranty_end ? `${fmtDate(activeDetail.warranty_start)} → ${fmtDate(activeDetail.warranty_end)}` : "Not recorded"}</KeyValue>
            </div>
            {activeDetail.blocklist_reason && <InlineAlert tone="danger" title="Blocklist reason">{activeDetail.blocklist_reason}</InlineAlert>}
            {activeDetail.latest_reading && (
              <Card className="inner-card">
                <SectionHeader eyebrow="Latest reading" title={timeAgo(activeDetail.latest_reading.ts)} subtitle={fmtDateTime(activeDetail.latest_reading.ts)} />
                <div className="meta-grid meta-grid-3">
                  <KeyValue label="Soil sensor 1">{fmtNum(activeDetail.latest_reading.soil1)}</KeyValue>
                  <KeyValue label="Soil sensor 2">{fmtNum(activeDetail.latest_reading.soil2)}</KeyValue>
                  <KeyValue label="Temperature">{fmtNum(activeDetail.latest_reading.temp)}°C</KeyValue>
                  <KeyValue label="Humidity">{fmtNum(activeDetail.latest_reading.hum, 0)}%</KeyValue>
                  <KeyValue label="Battery">{fmtNum(activeDetail.latest_reading.batt_soc, 0)}%</KeyValue>
                </div>
                <p className="muted small">Values are the latest validated telemetry stored for this device. Check the Field monitor for trust gating and advice.</p>
              </Card>
            )}
            <div>
              <SectionHeader eyebrow="Installation history" title="Zone assignments" subtitle="Active and previous installations in order." />
              {historyRes.loading && !historyRes.data ? (
                <LoadingBlock label="Loading device history" rows={2} />
              ) : (historyRes.data || []).length === 0 ? (
                <p className="muted small">This device has not been assigned to a zone yet.</p>
              ) : (
                <ol className="timeline">
                  {(historyRes.data || []).map((h) => (
                    <li key={h.id}>
                      <span className={`timeline-dot${h.removed_at ? " is-muted" : " is-active"}`} aria-hidden="true" />
                      <div>
                        <p><strong>{h.zone_name || `Zone #${h.zone_id}`}</strong>{h.removed_at ? " · removed" : " · active"}</p>
                        <small className="muted">Installed {fmtDateTime(h.installed_at)}{h.removed_at ? ` · removed ${fmtDateTime(h.removed_at)}` : ""}{h.reason ? ` · ${h.reason}` : ""}</small>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        ) : null}
      </Modal>

      {/* Provisioning modal */}
      <Modal
        open={provOpen}
        onClose={() => { if (!provBusy) { setProvOpen(false); setProvResult(null); } }}
        title="Provisioning token"
        description="Single-use, time-limited token used during physical device installation."
        size="md"
        footer={(
          <>
            <Button variant="ghost" disabled={provBusy} onClick={() => { setProvOpen(false); setProvResult(null); }}>Close</Button>
            {!provResult && <Button variant="primary" loading={provBusy} icon={<KeyRound size={15} />} onClick={(e) => void submitProvision(e as unknown as FormEvent)}>Generate token</Button>}
          </>
        )}
      >
        {provResult ? (
          <div className="stack-gap">
            <InlineAlert tone="warning" title="Shown once — copy it now">
              This token cannot be viewed again. The installer claims it from the device setup flow along with the registered serial UID. It expires in {timeUntil(provResult.expires_at)}.
            </InlineAlert>
            <div className="secret-card">
              <span className="eyebrow">Provisioning token</span>
              <code className="secret-value">{provResult.token}</code>
              <div className="row wrap gap-sm">
                <CopyButton value={provResult.token} label="Copy token" />
                <Badge tone="amber">Expires {fmtDateTime(provResult.expires_at)}</Badge>
              </div>
            </div>
            <p className="muted small">The platform team must register the sensor's serial UID in device inventory first. Tokens work only for the selected farm{provResult.zone_id ? " and zone" : ""} in this organisation.</p>
          </div>
        ) : (
          <>
            {provError && <InlineAlert tone="danger" title="Could not generate token">{provError}</InlineAlert>}
            {farms.length === 0 ? (
              <EmptyState compact icon={<MapPin size={20} />} title="No farms available" description="Create a farm before provisioning a device." action={<Link to="/app/farms" className="btn btn-secondary btn-sm">Open farms</Link>} />
            ) : (
              <form className="form-grid" onSubmit={submitProvision}>
                <Field label="Farm" htmlFor="prov-farm" required className="span-2">
                  <Select id="prov-farm" data-autofocus value={provForm.farm_id} onChange={(e) => setProvForm({ ...provForm, farm_id: e.target.value, zone_id: "" })}>
                    <option value="">Select a farm…</option>
                    {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </Select>
                </Field>
                <Field label="Zone (optional)" htmlFor="prov-zone" hint="Assigns the device to this zone when claimed.">
                  <Select id="prov-zone" value={provForm.zone_id} onChange={(e) => setProvForm({ ...provForm, zone_id: e.target.value })} disabled={!provForm.farm_id}>
                    <option value="">No zone yet (commissioning only)</option>
                    {provZones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
                  </Select>
                </Field>
                <Field label="Valid for (minutes)" htmlFor="prov-mins" hint="Between 5 and 120 minutes.">
                  <Input id="prov-mins" type="number" min={5} max={120} value={provForm.expires_minutes} onChange={(e) => setProvForm({ ...provForm, expires_minutes: e.target.value })} />
                </Field>
                <Field label="Inventory device ID (optional)" htmlFor="prov-dev" hint="Only when the platform team gave you a specific inventory device ID." className="span-2">
                  <Input id="prov-dev" inputMode="numeric" value={provForm.device_id} onChange={(e) => setProvForm({ ...provForm, device_id: e.target.value })} placeholder="e.g. 12" />
                </Field>
                <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
              </form>
            )}
          </>
        )}
      </Modal>

      {/* Rotate result modal */}
      <Modal
        open={rotateResult !== null}
        onClose={() => setRotateResult(null)}
        title="New device credentials"
        description="Update the firmware configuration with these values now."
        size="md"
        footer={<Button variant="primary" onClick={() => setRotateResult(null)}>I have saved the credentials</Button>}
      >
        {rotateResult && (
          <div className="stack-gap">
            <InlineAlert tone="warning" title="Shown once">The previous credential is revoked immediately. Only the new secret hash is stored on the server.</InlineAlert>
            <div className="secret-card">
              <span className="eyebrow">MQTT username</span>
              <code className="secret-value">{rotateResult.username}</code>
              <CopyButton value={rotateResult.username} label="Copy username" />
            </div>
            <div className="secret-card">
              <span className="eyebrow">MQTT password</span>
              <code className="secret-value">{rotateResult.password}</code>
              <CopyButton value={rotateResult.password} label="Copy password" />
            </div>
            <div className="secret-card">
              <span className="eyebrow">Pinned client ID</span>
              <code className="secret-value">{rotateResult.client_id}</code>
              <CopyButton value={rotateResult.client_id} label="Copy client ID" />
            </div>
            <p className="muted small">Telemetry is published to <code>tf/v1/devices/&lt;serial&gt;/telemetry</code> over TLS. The device must connect with the pinned client ID above.</p>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={rotateTarget !== null}
        onClose={() => { if (!rotateBusy) setRotateTarget(null); }}
        onConfirm={() => void doRotate()}
        busy={rotateBusy}
        title="Rotate device credential?"
        confirmLabel="Rotate credential"
      >
        <p><strong>{rotateTarget?.serial_uid}</strong> will immediately stop authenticating with its current MQTT password. A new single-use secret will be shown once — plan a visit or remote firmware update to apply it.</p>
      </ConfirmDialog>

      {/* Revoke modal */}
      <Modal
        open={revokeTarget !== null}
        onClose={() => { if (!revokeBusy) setRevokeTarget(null); }}
        title="Retire or revoke device"
        description={revokeTarget ? `${revokeTarget.serial_uid} · this is a destructive, audited action` : undefined}
        size="md"
        footer={(
          <>
            <Button variant="ghost" disabled={revokeBusy} onClick={() => setRevokeTarget(null)}>Cancel</Button>
            <Button variant="danger" loading={revokeBusy} icon={<Archive size={15} />} onClick={() => void doRevoke()}>Confirm {revokeForm.status}</Button>
          </>
        )}
      >
        {revokeError && <InlineAlert tone="danger" title="Could not revoke device">{revokeError}</InlineAlert>}
        <div className="stack-gap">
          <InlineAlert tone="warning">Retiring removes active zone assignments and revokes all MQTT credentials. Marking a device <strong>stolen</strong> blocklists its serial in the broker and API. Historical readings are kept for audit.</InlineAlert>
          <Field label="Outcome" htmlFor="rev-status" required>
            <Select id="rev-status" value={revokeForm.status} onChange={(e) => setRevokeForm({ ...revokeForm, status: e.target.value })}>
              <option value="retired">Retired — end of life or removed</option>
              <option value="faulty">Faulty — suspected hardware fault</option>
              <option value="stolen">Stolen — blocklist immediately</option>
            </Select>
          </Field>
          <Field label="Reason" htmlFor="rev-reason" required hint="Recorded in the audit log. At least 3 characters.">
            <Textarea id="rev-reason" data-autofocus rows={3} value={revokeForm.reason} onChange={(e) => setRevokeForm({ ...revokeForm, reason: e.target.value })} placeholder="e.g. Probe destroyed during harvest" maxLength={300} />
          </Field>
        </div>
      </Modal>

      {/* Assign modal */}
      <Modal
        open={assignTarget !== null}
        onClose={() => { if (!assignBusy) setAssignTarget(null); }}
        title="Assign device to zone"
        description={assignTarget ? `${assignTarget.serial_uid} · previous active assignment ends automatically` : undefined}
        size="md"
        footer={(
          <>
            <Button variant="ghost" disabled={assignBusy} onClick={() => setAssignTarget(null)}>Cancel</Button>
            <Button variant="primary" loading={assignBusy} icon={<MapPin size={15} />} onClick={() => void doAssign()}>Save assignment</Button>
          </>
        )}
      >
        {assignError && <InlineAlert tone="danger" title="Could not assign device">{assignError}</InlineAlert>}
        <div className="stack-gap">
          <div className="form-grid">
            <Field label="Farm" htmlFor="assign-farm" required>
              <Select id="assign-farm" value={assignFarmId} onChange={(e) => { setAssignFarmId(e.target.value); setAssignZoneId(""); }}>
                <option value="">Select a farm…</option>
                {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </Select>
            </Field>
            <Field label="Zone" htmlFor="assign-zone" required hint="Readings will be attributed to this zone.">
              <Select id="assign-zone" data-autofocus value={assignZoneId} onChange={(e) => setAssignZoneId(e.target.value)} disabled={!assignFarmId}>
                <option value="">Select a zone…</option>
                {assignZones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
              </Select>
            </Field>
            <Field label="Reason (optional)" htmlFor="assign-reason" className="span-2">
              <Input id="assign-reason" value={assignReason} onChange={(e) => setAssignReason(e.target.value)} placeholder="e.g. Replaced sensor after storm damage" maxLength={300} />
            </Field>
          </div>
          <p className="muted small">The device begins contributing to the new zone's trust gate once validated telemetry arrives. Re-assignment is audited.</p>
        </div>
      </Modal>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Platform device inventory                                            */
/* ------------------------------------------------------------------ */
export function PlatformDevicesPage() {
  const { can } = useAuth();
  const toast = useToast();
  const canRegister = can("platform.devices", "orgs.manage");
  const devicesRes = useResource(() => api.platformDevices(), [], { pollMs: 60000 });
  const devices = devicesRes.data || [];

  const [registerOpen, setRegisterOpen] = useState(false);
  const [form, setForm] = useState({ serial_uid: "", model: "esp32-trustfarm", hardware_revision: "", firmware_version: "", warranty_start: "", warranty_end: "" });
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFormError(null);
    const serial = form.serial_uid.trim();
    if (!/^[A-Za-z0-9._:-]{3,64}$/.test(serial)) { setFormError("Serial UID must be 3–64 characters: letters, numbers, dot, underscore, colon or dash."); return; }
    if (form.warranty_start && form.warranty_end && form.warranty_end < form.warranty_start) { setFormError("Warranty end must be on or after the start date."); return; }
    setBusy(true);
    try {
      const created = await api.registerDevice({
        serial_uid: serial, model: form.model.trim() || "esp32-trustfarm",
        ...(form.hardware_revision.trim() ? { hardware_revision: form.hardware_revision.trim() } : {}),
        ...(form.firmware_version.trim() ? { firmware_version: form.firmware_version.trim() } : {}),
        ...(form.warranty_start ? { warranty_start: form.warranty_start } : {}),
        ...(form.warranty_end ? { warranty_end: form.warranty_end } : {}),
      });
      toast.push(`Inventory device ${created.serial_uid} registered`, "success");
      setRegisterOpen(false);
      await devicesRes.reload(true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not register device");
    } finally {
      setBusy(false);
    }
  };

  const inventory = devices.filter((d) => !d.org_id || ["inventory", "provisioning", "commissioning"].includes(d.status));

  const columns: Column<Device>[] = [
    {
      key: "serial", header: "Device",
      render: (d) => <div className="cell-main"><strong className="mono">{d.serial_uid}</strong><small>{d.model}{d.hardware_revision ? ` · rev ${d.hardware_revision}` : ""}</small></div>,
      sortValue: (d) => d.serial_uid,
      searchValue: (d) => `${d.serial_uid} ${d.model} ${d.firmware_version || ""} ${d.org_id ?? "inventory"}`,
    },
    {
      key: "tenant", header: "Ownership",
      render: (d) => d.org_id ? (
        <Badge tone="blue" icon={<ShieldCheck size={12} />}>Customer org #{d.org_id}</Badge>
      ) : (
        <Badge tone="amber" icon={<Archive size={12} />}>Platform inventory</Badge>
      ),
      sortValue: (d) => (d.org_id ? String(d.org_id) : "0"),
    },
    {
      key: "status", header: "Status / health",
      render: (d) => <div className="cell-stack"><StatusBadge status={d.status} /><DeviceHealthBadge device={d} /></div>,
      sortValue: (d) => d.status,
    },
    {
      key: "assignment", header: "Installation",
      render: (d) => d.assignment ? <span>{d.assignment.farm_name || "Farm"} · {d.assignment.zone_name || `Zone #${d.assignment.zone_id}`}</span> : <span className="muted">Unassigned</span>,
      sortValue: (d) => d.assignment?.zone_name || "",
    },
    {
      key: "last_seen", header: "Last seen",
      render: (d) => <span title={fmtDateTime(d.last_seen_at)}>{d.last_seen_at ? timeAgo(d.last_seen_at) : "Never"}</span>,
      sortValue: (d) => (d.last_seen_at ? new Date(d.last_seen_at).getTime() : 0),
    },
    {
      key: "warranty", header: "Warranty",
      render: (d) => d.warranty_end ? fmtDate(d.warranty_end) : <span className="muted">—</span>,
      sortValue: (d) => (d.warranty_end ? new Date(d.warranty_end).getTime() : 0),
    },
  ];

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Platform"
        title="Device inventory"
        subtitle="Register sensor hardware before it is claimed into a customer tenant. Metadata only — no customer telemetry is shown here."
        actions={(
          <>
            <Button variant="ghost" icon={<RefreshCw size={15} />} loading={devicesRes.loading} onClick={() => void devicesRes.reload(true)}>Refresh</Button>
            {canRegister && <Button variant="primary" icon={<Plus size={15} />} onClick={() => { setFormError(null); setForm({ serial_uid: "", model: "esp32-trustfarm", hardware_revision: "", firmware_version: "", warranty_start: "", warranty_end: "" }); setRegisterOpen(true); }}>Register device</Button>}
          </>
        )}
      />

      <div className="stat-grid stat-grid-4">
        <StatCard label="Total inventory" value={devices.length} sub="All registered hardware" icon={<Cpu size={18} />} tone="blue" loading={devicesRes.loading && !devicesRes.data} />
        <StatCard label="Unclaimed / onboarding" value={inventory.length} sub="Awaiting customer provisioning" icon={<Archive size={18} />} tone={inventory.length > 0 ? "amber" : "plain"} loading={devicesRes.loading && !devicesRes.data} />
        <StatCard label="Active" value={devices.filter((d) => d.status === "active").length} sub="Commissioned into tenants" icon={<ShieldCheck size={18} />} tone="green" loading={devicesRes.loading && !devicesRes.data} />
        <StatCard label="Blocklisted" value={devices.filter((d) => d.blocklisted).length} sub="Stolen or revoked" icon={<ShieldAlert size={18} />} tone={devices.filter((d) => d.blocklisted).length > 0 ? "red" : "plain"} loading={devicesRes.loading && !devicesRes.data} />
      </div>

      <PageNote icon={<Smartphone size={16} />}>
        Provisioning flow: register the serial here → customer generates a single-use token for a farm/zone (or technician claims it via an assigned work order) → the claim issues per-device MQTT credentials and binds the hardware to that tenant. A platform staff member with a service grant can inspect devices inside the customer workspace.
      </PageNote>

      <Card>
        <DataTable
          rows={devices}
          columns={columns}
          rowKey={(d) => d.id}
          loading={devicesRes.loading}
          error={devicesRes.error}
          onRetry={() => void devicesRes.reload()}
          pageSize={12}
          searchPlaceholder="Search serial, model, firmware or ownership…"
          initialSort={{ key: "serial", dir: "asc" }}
          emptyIcon={<Cpu size={24} />}
          emptyTitle="No devices registered"
          emptyDescription="Register a sensor serial before the customer or a technician can claim it."
          emptyAction={canRegister ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={() => setRegisterOpen(true)}>Register first device</Button> : undefined}
        />
      </Card>

      <Modal
        open={registerOpen}
        onClose={() => { if (!busy) setRegisterOpen(false); }}
        title="Register inventory device"
        description="Registers hardware with platform inventory. No tenant can see it until it is claimed with a provisioning token."
        size="lg"
        footer={(
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setRegisterOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} icon={<Plus size={15} />} onClick={(e) => void submit(e as unknown as FormEvent)}>Register device</Button>
          </>
        )}
      >
        {formError && <InlineAlert tone="danger" title="Could not register device">{formError}</InlineAlert>}
        <form className="form-grid" onSubmit={submit}>
          <Field label="Serial UID" htmlFor="reg-serial" required className="span-2" hint="Letters, numbers, dot, underscore, colon or dash; 3–64 characters. Printed on the device label.">
            <Input id="reg-serial" data-autofocus value={form.serial_uid} onChange={(e) => setForm({ ...form, serial_uid: e.target.value })} placeholder="e.g. TF-ESP32-00042" maxLength={64} />
          </Field>
          <Field label="Model" htmlFor="reg-model" required>
            <Input id="reg-model" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} maxLength={80} />
          </Field>
          <Field label="Hardware revision" htmlFor="reg-hw">
            <Input id="reg-hw" value={form.hardware_revision} onChange={(e) => setForm({ ...form, hardware_revision: e.target.value })} placeholder="e.g. rev-B" maxLength={60} />
          </Field>
          <Field label="Firmware version" htmlFor="reg-fw">
            <Input id="reg-fw" value={form.firmware_version} onChange={(e) => setForm({ ...form, firmware_version: e.target.value })} placeholder="e.g. 1.0.0" maxLength={60} />
          </Field>
          <Field label="Warranty start" htmlFor="reg-wstart">
            <Input id="reg-wstart" type="date" value={form.warranty_start} onChange={(e) => setForm({ ...form, warranty_start: e.target.value })} />
          </Field>
          <Field label="Warranty end" htmlFor="reg-wend">
            <Input id="reg-wend" type="date" value={form.warranty_end} onChange={(e) => setForm({ ...form, warranty_end: e.target.value })} />
          </Field>
          <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
        </form>
      </Modal>
    </div>
  );
}

export default function DevicesRoute() {
  const { isPlatform } = useAuth();
  return isPlatform ? <PlatformDevicesPage /> : <DevicesPage />;
}

/* unused type guard export to keep Member import meaningful for consumers */
export type DeviceMemberRef = Member;
