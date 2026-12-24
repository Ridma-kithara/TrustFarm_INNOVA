import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  Archive, CloudSun, Compass, Edit3, Leaf, MapPin, Plus, Radio, RefreshCw, SlidersHorizontal, Sprout,
  ThermometerSun,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { fmtDate, fmtDateTime, fmtNum } from "../lib/format";
import type { Farm, Zone, ZoneProfile } from "../lib/types";
import {
  Badge, Button, Card, ConfirmDialog, EmptyState, ErrorState, Field as FormField, InlineAlert,
  Input, LoadingBlock, Modal, PageHeader, SectionHeader, Select, Textarea, useToast,
} from "../components/ui";
import { KeyValue, PageNote } from "../components/Bits";

const EMPTY_FARM = {
  name: "", location: "", crop: "", district: "", address: "", latitude: "", longitude: "", timezone: "Asia/Colombo",
};
type FarmForm = typeof EMPTY_FARM;

const EMPTY_ZONE = { name: "", area_ha: "", soil_type: "" };

export default function FarmsPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const canManageFarms = can("farms.manage");
  const canManageZones = can("zones.manage");
  const canEditProfile = can("crops.manage");

  const farmsRes = useResource(() => api.farms(), []);
  const farms = farmsRes.data || [];
  const [selectedFarmId, setSelectedFarmId] = useState<number | null>(null);
  const [selectedZoneId, setSelectedZoneId] = useState<number | null>(null);

  const selectedFarm = useMemo(
    () => farms.find((f) => f.id === selectedFarmId) || farms[0] || null,
    [farms, selectedFarmId],
  );

  useEffect(() => {
    if (selectedFarm && selectedFarm.id !== selectedFarmId) setSelectedFarmId(selectedFarm.id);
  }, [selectedFarm, selectedFarmId]);

  const zonesRes = useResource(
    () => (selectedFarm ? api.farmZones(selectedFarm.id) : Promise.resolve([])),
    [selectedFarm?.id],
    { enabled: Boolean(selectedFarm) },
  );
  const zones = zonesRes.data || [];
  const selectedZone = zones.find((z) => z.id === selectedZoneId) || null;

  useEffect(() => {
    if (selectedZoneId && !zones.some((z) => z.id === selectedZoneId)) setSelectedZoneId(null);
  }, [zones, selectedZoneId]);

  const hasFarmCoords = Boolean(selectedFarm && selectedFarm.latitude !== null && selectedFarm.latitude !== undefined && selectedFarm.longitude !== null && selectedFarm.longitude !== undefined);
  const weatherRes = useResource(
    () => (hasFarmCoords && selectedFarm ? api.zoneWeather(selectedFarm.id) : Promise.resolve(null)),
    [selectedFarm?.id, hasFarmCoords],
    { enabled: hasFarmCoords },
  );
  const [weatherBusy, setWeatherBusy] = useState(false);
  const refreshWeather = async () => {
    if (!selectedFarm) return;
    if (!hasFarmCoords) {
      toast.push("Set farm latitude and longitude before fetching weather.", "info");
      return;
    }
    setWeatherBusy(true);
    try {
      const res = await api.zoneWeather(selectedFarm.id, true);
      weatherRes.setData(res);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Weather refresh failed", "error");
    } finally {
      setWeatherBusy(false);
    }
  };

  const profileRes = useResource(
    () => (selectedZone ? api.zoneProfile(selectedZone.id) : Promise.resolve(null as unknown as ZoneProfile)),
    [selectedZone?.id],
    { enabled: Boolean(selectedZone) && canManageZones },
  );

  const [farmModal, setFarmModal] = useState<{ mode: "create" } | { mode: "edit"; farm: Farm } | null>(null);
  const [farmForm, setFarmForm] = useState<FarmForm>(EMPTY_FARM);
  const [farmError, setFarmError] = useState<string | null>(null);
  const [farmBusy, setFarmBusy] = useState(false);

  const openCreateFarm = () => {
    setFarmForm(EMPTY_FARM);
    setFarmError(null);
    setFarmModal({ mode: "create" });
  };
  const openEditFarm = (farm: Farm) => {
    setFarmForm({
      name: farm.name, location: farm.location || "", crop: farm.crop || "", district: farm.district || "",
      address: farm.address || "", latitude: farm.latitude !== null && farm.latitude !== undefined ? String(farm.latitude) : "",
      longitude: farm.longitude !== null && farm.longitude !== undefined ? String(farm.longitude) : "",
      timezone: farm.timezone || "Asia/Colombo",
    });
    setFarmError(null);
    setFarmModal({ mode: "edit", farm });
  };

  const submitFarm = async (e: FormEvent) => {
    e.preventDefault();
    if (farmBusy || !farmModal) return;
    setFarmError(null);
    if (farmForm.name.trim().length < 2) { setFarmError("Farm name must be at least 2 characters."); return; }
    const lat = farmForm.latitude.trim() === "" ? null : Number(farmForm.latitude);
    const lon = farmForm.longitude.trim() === "" ? null : Number(farmForm.longitude);
    if (lat !== null && (Number.isNaN(lat) || lat < -90 || lat > 90)) { setFarmError("Latitude must be between -90 and 90."); return; }
    if (lon !== null && (Number.isNaN(lon) || lon < -180 || lon > 180)) { setFarmError("Longitude must be between -180 and 180."); return; }
    const payload = {
      name: farmForm.name.trim(),
      location: farmForm.location.trim() || null,
      crop: farmForm.crop.trim() || null,
      district: farmForm.district.trim() || null,
      address: farmForm.address.trim() || null,
      latitude: lat,
      longitude: lon,
      timezone: farmForm.timezone.trim() || "Asia/Colombo",
    };
    setFarmBusy(true);
    try {
      if (farmModal.mode === "create") {
        const created = await api.createFarm(payload);
        await farmsRes.reload(true);
        setSelectedFarmId(created.id);
        toast.push(`Farm “${created.name}” created`, "success");
      } else {
        const updated = await api.updateFarm(farmModal.farm.id, payload);
        await farmsRes.reload(true);
        toast.push(`Farm “${updated.name}” updated`, "success");
      }
      setFarmModal(null);
    } catch (err) {
      setFarmError(err instanceof Error ? err.message : "Could not save farm");
    } finally {
      setFarmBusy(false);
    }
  };

  const [archiveFarm, setArchiveFarm] = useState<Farm | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const confirmArchiveFarm = async () => {
    if (!archiveFarm || archiveBusy) return;
    setArchiveBusy(true);
    try {
      await api.archiveFarm(archiveFarm.id);
      toast.push(`Farm “${archiveFarm.name}” archived`, "success");
      setArchiveFarm(null);
      setSelectedFarmId(null);
      await farmsRes.reload(true);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not archive farm", "error");
    } finally {
      setArchiveBusy(false);
    }
  };

  /* ---- Zones ---- */
  const [zoneModal, setZoneModal] = useState<{ mode: "create" } | { mode: "edit"; zone: Zone } | null>(null);
  const [zoneForm, setZoneForm] = useState(EMPTY_ZONE);
  const [zoneError, setZoneError] = useState<string | null>(null);
  const [zoneBusy, setZoneBusy] = useState(false);

  const openCreateZone = () => { setZoneForm(EMPTY_ZONE); setZoneError(null); setZoneModal({ mode: "create" }); };
  const openEditZone = (zone: Zone) => {
    setZoneForm({ name: zone.name, area_ha: zone.area_ha !== null && zone.area_ha !== undefined ? String(zone.area_ha) : "", soil_type: zone.soil_type || "" });
    setZoneError(null);
    setZoneModal({ mode: "edit", zone });
  };
  const submitZone = async (e: FormEvent) => {
    e.preventDefault();
    if (zoneBusy || !zoneModal || !selectedFarm) return;
    setZoneError(null);
    if (zoneForm.name.trim().length < 2) { setZoneError("Zone name must be at least 2 characters."); return; }
    const area = zoneForm.area_ha.trim() === "" ? null : Number(zoneForm.area_ha);
    if (area !== null && (Number.isNaN(area) || area < 0)) { setZoneError("Area must be zero or greater."); return; }
    const payload = { name: zoneForm.name.trim(), area_ha: area, soil_type: zoneForm.soil_type.trim() || null };
    setZoneBusy(true);
    try {
      if (zoneModal.mode === "create") {
        const created = await api.createZone(selectedFarm.id, payload);
        await zonesRes.reload(true);
        setSelectedZoneId(created.id);
        toast.push(`Zone “${created.name}” created`, "success");
      } else {
        await api.updateZone(zoneModal.zone.id, payload);
        await zonesRes.reload(true);
        toast.push("Zone updated", "success");
      }
      setZoneModal(null);
    } catch (err) {
      setZoneError(err instanceof Error ? err.message : "Could not save zone");
    } finally {
      setZoneBusy(false);
    }
  };

  const [archiveZone, setArchiveZone] = useState<Zone | null>(null);
  const [archiveZoneBusy, setArchiveZoneBusy] = useState(false);
  const confirmArchiveZone = async () => {
    if (!archiveZone || archiveZoneBusy) return;
    setArchiveZoneBusy(true);
    try {
      await api.archiveZone(archiveZone.id);
      toast.push(`Zone “${archiveZone.name}” archived`, "success");
      if (selectedZoneId === archiveZone.id) setSelectedZoneId(null);
      setArchiveZone(null);
      await zonesRes.reload(true);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not archive zone", "error");
    } finally {
      setArchiveZoneBusy(false);
    }
  };

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Operations"
        title="Farms & zones"
        subtitle="Create farms and zones, keep thresholds current and review local weather for each site."
        actions={(
          <>
            <Button variant="ghost" icon={<RefreshCw size={15} />} loading={farmsRes.loading} onClick={() => { void farmsRes.reload(true); if (selectedFarm) void zonesRes.reload(true); }}>Refresh</Button>
            {canManageFarms && <Button variant="primary" icon={<Plus size={15} />} onClick={openCreateFarm}>New farm</Button>}
          </>
        )}
      />

      {farmsRes.error && farms.length === 0 ? (
        <ErrorState message={farmsRes.error} onRetry={() => void farmsRes.reload()} />
      ) : farmsRes.loading && farms.length === 0 ? (
        <LoadingBlock label="Loading farms" rows={4} />
      ) : farms.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Sprout size={24} />}
            title="No farms yet"
            description={canManageFarms ? "Create your first farm to start adding zones, devices and crop records." : "No farms have been created in this organisation yet. Ask an owner or administrator to add one."}
            action={canManageFarms ? <Button variant="primary" icon={<Plus size={15} />} onClick={openCreateFarm}>Create your first farm</Button> : undefined}
          />
        </Card>
      ) : (
        <div className="master-detail">
          <aside className="farm-list" aria-label="Farms">
            <div className="farm-list-head">
              <span className="eyebrow">Farms</span>
              <Badge tone="neutral">{farms.length}</Badge>
            </div>
            <ul>
              {farms.map((f) => (
                <li key={f.id}>
                  <button
                    type="button"
                    className={`farm-list-item${selectedFarm?.id === f.id ? " is-active" : ""}`}
                    onClick={() => { setSelectedFarmId(f.id); setSelectedZoneId(null); }}
                    aria-current={selectedFarm?.id === f.id ? "true" : undefined}
                  >
                    <span className="farm-list-icon"><Leaf size={17} aria-hidden="true" /></span>
                    <span className="farm-list-copy">
                      <strong>{f.name}</strong>
                      <small>{f.location || f.district || "No location"} · {f.zone_count ?? 0} zone{(f.zone_count ?? 0) === 1 ? "" : "s"}</small>
                    </span>
                    {f.crop && <span className="farm-crop-tag">{f.crop}</span>}
                  </button>
                </li>
              ))}
            </ul>
            <p className="farm-list-note">Access is limited to the farms assigned to your membership by server-side policy.</p>
          </aside>

          {selectedFarm && (
            <div className="detail-column">
              <Card className="farm-hero">
                <div className="farm-hero-head">
                  <div>
                    <div className="row wrap">
                      <h2 className="card-title">{selectedFarm.name}</h2>
                      <Badge tone="green" dot>{selectedFarm.status}</Badge>
                    </div>
                    <p className="muted">{selectedFarm.location || "No location set"}{selectedFarm.district ? ` · ${selectedFarm.district}` : ""}{selectedFarm.crop ? ` · ${selectedFarm.crop}` : ""}</p>
                  </div>
                  <div className="row wrap">
                    {(can("farm.view", "telemetry.view")) && (
                      <Button variant="secondary" size="sm" icon={<Radio size={14} />} onClick={() => navigate("/app/field")}>Field monitor</Button>
                    )}
                    {canManageFarms && <Button variant="secondary" size="sm" icon={<Edit3 size={14} />} onClick={() => openEditFarm(selectedFarm)}>Edit farm</Button>}
                    {canManageFarms && <Button variant="ghost" size="sm" icon={<Archive size={14} />} onClick={() => setArchiveFarm(selectedFarm)}>Archive</Button>}
                  </div>
                </div>
                <div className="meta-cols">
                  <KeyValue label="Farm ID"><span className="mono">#{selectedFarm.id}</span></KeyValue>
                  <KeyValue label="Crop">{selectedFarm.crop || "—"}</KeyValue>
                  <KeyValue label="District">{selectedFarm.district || "—"}</KeyValue>
                  <KeyValue label="Timezone">{selectedFarm.timezone}</KeyValue>
                  <KeyValue label="Coordinates">{selectedFarm.latitude !== null && selectedFarm.longitude !== null ? `${fmtNum(selectedFarm.latitude, 4)}, ${fmtNum(selectedFarm.longitude, 4)}` : "Not set"}</KeyValue>
                  <KeyValue label="Address">{selectedFarm.address || "—"}</KeyValue>
                </div>
              </Card>

              <div className="two-col">
                <Card>
                  <SectionHeader
                    eyebrow="Zones"
                    title={`Zones in ${selectedFarm.name}`}
                    subtitle={`${zones.length} active zone${zones.length === 1 ? "" : "s"}. Select a zone to inspect its thresholds.`}
                    actions={canManageZones ? <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={openCreateZone}>Add zone</Button> : undefined}
                  />
                  {zonesRes.error && !zonesRes.data ? (
                    <ErrorState message={zonesRes.error} onRetry={() => void zonesRes.reload()} />
                  ) : zonesRes.loading && !zonesRes.data ? (
                    <LoadingBlock label="Loading zones" rows={2} />
                  ) : zones.length === 0 ? (
                    <EmptyState
                      compact
                      icon={<MapPin size={22} />}
                      title="No zones on this farm yet"
                      description={canManageZones ? "Add a zone to represent a block, plot or growing area." : "Ask a manager or administrator to add zones."}
                      action={canManageZones ? <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={openCreateZone}>Add the first zone</Button> : undefined}
                    />
                  ) : (
                    <ul className="zone-cards">
                      {zones.map((z) => (
                        <li key={z.id}>
                          <div className={`zone-card${selectedZoneId === z.id ? " is-selected" : ""}`}>
                            <button type="button" className="zone-card-main" onClick={() => setSelectedZoneId(selectedZoneId === z.id ? null : z.id)} aria-expanded={selectedZoneId === z.id}>
                              <span className="zone-card-icon"><MapPin size={17} aria-hidden="true" /></span>
                              <span className="zone-card-copy">
                                <strong>{z.name}</strong>
                                <small>{z.area_ha !== null && z.area_ha !== undefined ? `${fmtNum(z.area_ha, 2)} ha` : "Area not set"}{z.soil_type ? ` · ${z.soil_type}` : ""}</small>
                              </span>
                              <Badge tone="green">{z.status}</Badge>
                            </button>
                            <div className="zone-card-actions">
                              {can("telemetry.view", "farm.view") && (
                                <Button size="sm" variant="ghost" icon={<Radio size={13} />} onClick={() => navigate(`/app/field?zone=${z.id}`)}>Monitor</Button>
                              )}
                              {canManageZones && <Button size="sm" variant="ghost" icon={<Edit3 size={13} />} onClick={() => openEditZone(z)}>Edit</Button>}
                              {canManageZones && <Button size="sm" variant="ghost" icon={<Archive size={13} />} onClick={() => setArchiveZone(z)}>Archive</Button>}
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>

                <div className="stack-gap">
                  <Card>
                    <SectionHeader
                      eyebrow="Weather context"
                      title="Local weather"
                      subtitle="Fixed external provider (Open-Meteo) by farm coordinates; cached for 30 minutes."
                      actions={<Button size="sm" variant="ghost" icon={<RefreshCw size={13} />} loading={weatherBusy} onClick={() => void refreshWeather()}>Refresh</Button>}
                    />
                    {!hasFarmCoords ? (
                      <div className="weather-empty">
                        <CloudSun size={22} aria-hidden="true" />
                        <strong>Weather unavailable</strong>
                        <p className="muted small">Set farm latitude and longitude to fetch weather.</p>
                        {canManageFarms && <Button size="sm" variant="secondary" icon={<Edit3 size={13} />} onClick={() => openEditFarm(selectedFarm)}>Set farm coordinates</Button>}
                      </div>
                    ) : weatherRes.loading && !weatherRes.data ? (
                      <LoadingBlock label="Loading weather" rows={2} />
                    ) : weatherRes.error ? (
                      <div className="weather-empty">
                        <CloudSun size={22} aria-hidden="true" />
                        <strong>Weather unavailable</strong>
                        <p className="muted small">{weatherRes.error}</p>
                        {canManageFarms && <Button size="sm" variant="secondary" icon={<Edit3 size={13} />} onClick={() => openEditFarm(selectedFarm)}>Set farm coordinates</Button>}
                      </div>
                    ) : weatherRes.data ? (
                      <WeatherView data={weatherRes.data} />
                    ) : null}
                  </Card>

                  <Card>
                    <SectionHeader
                      eyebrow="Zone profile"
                      title={selectedZone ? `${selectedZone.name} thresholds` : "Select a zone"}
                      subtitle={selectedZone ? "Thresholds and model profile used when evaluating irrigation advice." : "Choose a zone above to view and edit its soil thresholds."}
                    />
                    {!selectedZone ? (
                      <p className="muted small">Soil thresholds and sensor calibration are versioned per zone and applied in the trust and advice pipeline.</p>
                    ) : !canManageZones ? (
                      <p className="muted small">You do not have permission to view or edit zone thresholds. Ask a farm manager or administrator.</p>
                    ) : profileRes.loading && !profileRes.data ? (
                      <LoadingBlock label="Loading zone profile" rows={3} />
                    ) : profileRes.error ? (
                      <ErrorState message={profileRes.error} onRetry={() => void profileRes.reload()} />
                    ) : profileRes.data ? (
                      <ZoneProfileView
                        profile={profileRes.data}
                        zone={selectedZone}
                        canEdit={canEditProfile}
                        onSaved={() => { void profileRes.reload(true); }}
                      />
                    ) : null}
                  </Card>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      <PageNote icon={<Compass size={16} />}>
        Farm, zone and threshold changes are audited. Trust evaluations never trigger irrigation or equipment automatically.
      </PageNote>

      {/* Farm modal */}
      <Modal
        open={farmModal !== null}
        onClose={() => { if (!farmBusy) setFarmModal(null); }}
        title={farmModal?.mode === "edit" ? "Edit farm" : "Create a new farm"}
        description="Farm metadata helps with weather context, reporting and assigning team access."
        size="lg"
        footer={(
          <>
            <Button variant="ghost" disabled={farmBusy} onClick={() => setFarmModal(null)}>Cancel</Button>
            <Button variant="primary" loading={farmBusy} onClick={(e) => void submitFarm(e as unknown as FormEvent)}>{farmModal?.mode === "edit" ? "Save changes" : "Create farm"}</Button>
          </>
        )}
      >
        {farmError && <InlineAlert tone="danger" title="Could not save farm">{farmError}</InlineAlert>}
        <form className="form-grid" onSubmit={submitFarm}>
          <FormField label="Farm name" htmlFor="farm-name" required className="span-2">
            <Input id="farm-name" data-autofocus value={farmForm.name} onChange={(e) => setFarmForm({ ...farmForm, name: e.target.value })} placeholder="e.g. Kandy Hills Estate" maxLength={160} />
          </FormField>
          <FormField label="Location" htmlFor="farm-location">
            <Input id="farm-location" value={farmForm.location} onChange={(e) => setFarmForm({ ...farmForm, location: e.target.value })} placeholder="e.g. Kandy, Sri Lanka" />
          </FormField>
          <FormField label="Primary crop" htmlFor="farm-crop">
            <Input id="farm-crop" value={farmForm.crop} onChange={(e) => setFarmForm({ ...farmForm, crop: e.target.value })} placeholder="e.g. Tea, Vegetables" />
          </FormField>
          <FormField label="District" htmlFor="farm-district">
            <Input id="farm-district" value={farmForm.district} onChange={(e) => setFarmForm({ ...farmForm, district: e.target.value })} placeholder="Administrative district" />
          </FormField>
          <FormField label="Timezone" htmlFor="farm-timezone">
            <Input id="farm-timezone" value={farmForm.timezone} onChange={(e) => setFarmForm({ ...farmForm, timezone: e.target.value })} placeholder="Asia/Colombo" />
          </FormField>
          <FormField label="Latitude" htmlFor="farm-lat" hint="Optional. Required for live weather lookups (-90 to 90).">
            <Input id="farm-lat" inputMode="decimal" value={farmForm.latitude} onChange={(e) => setFarmForm({ ...farmForm, latitude: e.target.value })} placeholder="7.2906" />
          </FormField>
          <FormField label="Longitude" htmlFor="farm-lon" hint="Optional. Required for live weather lookups (-180 to 180).">
            <Input id="farm-lon" inputMode="decimal" value={farmForm.longitude} onChange={(e) => setFarmForm({ ...farmForm, longitude: e.target.value })} placeholder="80.6337" />
          </FormField>
          <FormField label="Address" htmlFor="farm-address" className="span-2">
            <Textarea id="farm-address" rows={2} value={farmForm.address} onChange={(e) => setFarmForm({ ...farmForm, address: e.target.value })} placeholder="Optional address or directions for field staff" />
          </FormField>
          <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
        </form>
      </Modal>

      {/* Zone modal */}
      <Modal
        open={zoneModal !== null}
        onClose={() => { if (!zoneBusy) setZoneModal(null); }}
        title={zoneModal?.mode === "edit" ? "Edit zone" : "Add a zone"}
        description={selectedFarm ? `Zones belong to ${selectedFarm.name}.` : undefined}
        size="md"
        footer={(
          <>
            <Button variant="ghost" disabled={zoneBusy} onClick={() => setZoneModal(null)}>Cancel</Button>
            <Button variant="primary" loading={zoneBusy} onClick={(e) => void submitZone(e as unknown as FormEvent)}>{zoneModal?.mode === "edit" ? "Save zone" : "Create zone"}</Button>
          </>
        )}
      >
        {zoneError && <InlineAlert tone="danger" title="Could not save zone">{zoneError}</InlineAlert>}
        <form className="form-grid" onSubmit={submitZone}>
          <FormField label="Zone name" htmlFor="zone-name" required className="span-2">
            <Input id="zone-name" data-autofocus value={zoneForm.name} onChange={(e) => setZoneForm({ ...zoneForm, name: e.target.value })} placeholder="e.g. North Block" maxLength={120} />
          </FormField>
          <FormField label="Area (hectares)" htmlFor="zone-area">
            <Input id="zone-area" inputMode="decimal" value={zoneForm.area_ha} onChange={(e) => setZoneForm({ ...zoneForm, area_ha: e.target.value })} placeholder="e.g. 1.25" />
          </FormField>
          <FormField label="Soil type" htmlFor="zone-soil">
            <Input id="zone-soil" value={zoneForm.soil_type} onChange={(e) => setZoneForm({ ...zoneForm, soil_type: e.target.value })} placeholder="e.g. Sandy loam" />
          </FormField>
          <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
        </form>
      </Modal>

      <ConfirmDialog
        open={archiveFarm !== null}
        onClose={() => { if (!archiveBusy) setArchiveFarm(null); }}
        onConfirm={() => void confirmArchiveFarm()}
        busy={archiveBusy}
        title="Archive this farm?"
        confirmLabel="Archive farm"
      >
        <p><strong>{archiveFarm?.name}</strong> will be archived and removed from active lists. Historical readings, alerts and audit records are retained. Zones and devices under the farm should be reassigned or archived first.</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={archiveZone !== null}
        onClose={() => { if (!archiveZoneBusy) setArchiveZone(null); }}
        onConfirm={() => void confirmArchiveZone()}
        busy={archiveZoneBusy}
        title="Archive this zone?"
        confirmLabel="Archive zone"
      >
        <p><strong>{archiveZone?.name}</strong> will be archived. Zones with an active device assignment cannot be archived — unassign or revoke the device first. Historical readings and alerts are kept for audit.</p>
      </ConfirmDialog>
    </div>
  );
}

function WeatherView({ data }: { data: { source: string; ts: string; cached: boolean; stale?: boolean; note?: string; payload: any } }) {
  const current = data.payload?.current && typeof data.payload.current === "object" ? data.payload.current : null;
  return (
    <div className="weather-view">
      {data.stale && <InlineAlert tone="warning">Showing a cached weather snapshot because the provider is unavailable.</InlineAlert>}
      {data.note && <p className="muted small">{data.note}</p>}
      {current ? (
        <div className="weather-stats">
          <div><ThermometerSun size={17} aria-hidden="true" /><span><strong>{fmtNum(current.temperature_2m)}°C</strong><small>Temperature</small></span></div>
          <div><CloudSun size={17} aria-hidden="true" /><span><strong>{fmtNum(current.relative_humidity_2m, 0)}%</strong><small>Humidity</small></span></div>
          <div><span className="weather-glyph" aria-hidden="true">☂</span><span><strong>{fmtNum(current.precipitation)} mm</strong><small>Precipitation</small></span></div>
          <div><span className="weather-glyph" aria-hidden="true">≋</span><span><strong>{fmtNum(current.wind_speed_10m)} km/h</strong><small>Wind</small></span></div>
        </div>
      ) : (
        <p className="muted small">Weather snapshot received from {data.source}.</p>
      )}
      <p className="weather-foot muted small">Source: {data.source} · {data.cached ? "cached" : "fresh"} · {fmtDateTime(data.ts)}</p>
    </div>
  );
}

function ZoneProfileView({ profile, zone, canEdit, onSaved }: { profile: ZoneProfile; zone: Zone; canEdit: boolean; onSaved: () => void }) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const th = profile.soil_thresholds || {};
  const [high, setHigh] = useState(String(th.high_below ?? 25));
  const [medium, setMedium] = useState(String(th.medium_below ?? 35));
  const [wilting, setWilting] = useState(String(th.wilting ?? 20));
  const [modelProfile, setModelProfile] = useState(profile.model_profile || "default-v1");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const startEdit = () => {
    const t = profile.soil_thresholds || {};
    setHigh(String(t.high_below ?? 25));
    setMedium(String(t.medium_below ?? 35));
    setWilting(String(t.wilting ?? 20));
    setModelProfile(profile.model_profile || "default-v1");
    setError(null);
    setEditing(true);
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    const h = Number(high), m = Number(medium), w = Number(wilting);
    if ([h, m, w].some((v) => Number.isNaN(v))) { setError("All thresholds must be numbers."); return; }
    if (w <= 0 || h > 100 || m > 100 || w >= h || w >= m) { setError("Use soil moisture values between 0 and 100 with wilting lower than the high and medium thresholds."); return; }
    if (!modelProfile.trim()) { setError("Model profile is required."); return; }
    setBusy(true);
    try {
      await api.putZoneProfile(zone.id, {
        soil_thresholds: { ...(profile.soil_thresholds || {}), high_below: h, medium_below: m, wilting: w },
        irrigation_rules: { ...(profile.irrigation_rules || {}), advisory_only: true },
        sensor_calibration: profile.sensor_calibration || {},
        model_profile: modelProfile.trim(),
      });
      toast.push(`Zone profile for ${zone.name} updated`, "success");
      setEditing(false);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update zone profile");
    } finally {
      setBusy(false);
    }
  };

  if (editing) {
    return (
      <form className="profile-form" onSubmit={save}>
        {error && <InlineAlert tone="danger" title="Could not save thresholds">{error}</InlineAlert>}
        <div className="form-grid">
          <FormField label="High-stress threshold" htmlFor="th-high" hint="Soil moisture below this value triggers high need.">
            <Input id="th-high" inputMode="decimal" value={high} onChange={(e) => setHigh(e.target.value)} />
          </FormField>
          <FormField label="Medium-stress threshold" htmlFor="th-medium" hint="Soil moisture below this value raises moderate need.">
            <Input id="th-medium" inputMode="decimal" value={medium} onChange={(e) => setMedium(e.target.value)} />
          </FormField>
          <FormField label="Wilting threshold" htmlFor="th-wilt" hint="Lowest acceptable moisture before wilting risk.">
            <Input id="th-wilt" inputMode="decimal" value={wilting} onChange={(e) => setWilting(e.target.value)} />
          </FormField>
          <FormField label="Model profile" htmlFor="th-model">
            <Input id="th-model" value={modelProfile} onChange={(e) => setModelProfile(e.target.value)} maxLength={80} />
          </FormField>
        </div>
        <InlineAlert tone="info">Irrigation rules remain advisory-only. Automatic actuation rules are rejected by the server.</InlineAlert>
        <div className="row end gap-sm">
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setEditing(false)}>Cancel</Button>
          <Button type="submit" variant="primary" size="sm" loading={busy}>Save profile</Button>
        </div>
      </form>
    );
  }

  return (
    <div className="profile-view">
      <div className="meta-grid meta-grid-3">
        <KeyValue label="High-stress below"><span className="mono">{String(th.high_below ?? "—")}</span></KeyValue>
        <KeyValue label="Medium-stress below"><span className="mono">{String(th.medium_below ?? "—")}</span></KeyValue>
        <KeyValue label="Wilting below"><span className="mono">{String(th.wilting ?? "—")}</span></KeyValue>
        <KeyValue label="Profile version"><span className="mono">v{profile.version}</span></KeyValue>
        <KeyValue label="Model profile">{profile.model_profile}</KeyValue>
        <KeyValue label="Mode"><Badge tone="green" icon={<Sprout size={12} />}>Advisory only</Badge></KeyValue>
      </div>
      <p className="muted small">Last updated {profile.created_at ? fmtDateTime(profile.created_at) : "—"} · created {fmtDate(profile.created_at)}</p>
      {canEdit ? (
        <Button variant="secondary" size="sm" icon={<SlidersHorizontal size={14} />} onClick={startEdit}>Edit thresholds</Button>
      ) : (
        <p className="muted small">Your role can view thresholds but not edit them.</p>
      )}
    </div>
  );
}
