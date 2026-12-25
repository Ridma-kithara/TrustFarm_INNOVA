import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import {
  AlertTriangle, Bell, Building2, CheckCircle2, Clock, KeyRound, Lock, RefreshCw,
  Save, ShieldCheck, Sun, Trash2, User, UserX,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource, useTheme } from "../lib/hooks";
import { useI18n, type Lang } from "../lib/i18n";
import { fmtDateTime, humanize, roleLabel, timeUntil } from "../lib/format";
import type { NotificationPrefs, Organization, PushDevice } from "../lib/types";
import { browserPushSupport, refreshWebPushIfGranted, registerWebPush, unregisterWebPush } from "../lib/push";
import { StatusBadge } from "../components/Bits";
import {
  Badge, Button, Card, ConfirmDialog, CopyButton, ErrorState, Field, InlineAlert, Input,
  LoadingBlock, Modal, PageHeader, SectionHeader, Select, Tabs, Textarea, Toggle, useToast,
} from "../components/ui";

type TabId = "profile" | "security" | "appearance" | "notifications" | "organisation" | "data";

const LOCALES: Array<{ value: string; label: string }> = [
  { value: "en", label: "English" },
  { value: "si", label: "Sinhala (සිංහල)" },
  { value: "ta", label: "Tamil (தமிழ்)" },
];

const COMMON_TIMEZONES = [
  "Asia/Colombo", "Asia/Kolkata", "Asia/Dhaka", "Asia/Karachi", "Asia/Bangkok", "Asia/Singapore",
  "Asia/Dubai", "Africa/Nairobi", "Africa/Lagos", "Africa/Johannesburg", "Europe/London", "UTC",
];

export default function SettingsPage() {
  const { me, can, refreshMe, isPlatform, isGrantContext } = useAuth();
  const toast = useToast();
  const isCustomer = !isPlatform && me?.active_org?.type === "customer";
  const canOrg = isCustomer && can("org.manage");
  const canClose = isCustomer && me?.membership_role === "owner" && can("org.closure", "org.manage");

  const { theme, setTheme } = useTheme();
  const { t, lang, setLang, locales: i18nLocales } = useI18n();
  const [contrast, setContrast] = useState<"normal" | "high">(() => {
    try { return localStorage.getItem("tf.contrast") === "high" ? "high" : "normal"; } catch { return "normal"; }
  });
  useEffect(() => {
    document.documentElement.dataset.contrast = contrast;
    try { localStorage.setItem("tf.contrast", contrast); } catch { /* storage unavailable */ }
  }, [contrast]);

  const tabs: Array<{ id: TabId; label: string; icon: ReactNode; badge?: number }> = [
    { id: "profile", label: "Profile", icon: <User size={15} /> },
    { id: "security", label: "Security & MFA", icon: <ShieldCheck size={15} /> },
    { id: "appearance", label: "Appearance", icon: <Sun size={15} /> },
    ...(isCustomer ? [{ id: "notifications" as TabId, label: "Notifications", icon: <Bell size={15} /> }] : []),
    ...(isCustomer ? [{ id: "organisation" as TabId, label: "Organisation & plan", icon: <Building2 size={15} /> }] : []),
    ...(isCustomer ? [{ id: "data" as TabId, label: "Data & closure", icon: <Trash2 size={15} /> }] : []),
  ];
  const [tab, setTab] = useState<TabId>("profile");
  const activeTab = tabs.some((t) => t.id === tab) ? tab : "profile";

  /* ---------------- profile ---------------- */
  const [profile, setProfile] = useState({ name: "", phone: "", locale: "en" });
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileBusy, setProfileBusy] = useState(false);
  useEffect(() => {
    if (me) setProfile({ name: me.name || "", phone: me.phone || "", locale: lang });
  }, [me]);

  const saveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (profileBusy) return;
    setProfileError(null);
    if (profile.name.trim().length < 2) { setProfileError("Name must be at least 2 characters."); return; }
    setProfileBusy(true);
    try {
      await api.updateMe({
        name: profile.name.trim(),
        phone: profile.phone.trim() || null,
        locale: profile.locale,
      });
      await refreshMe();
      toast.push("Profile updated", "success");
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : "Could not update profile");
    } finally {
      setProfileBusy(false);
    }
  };

  /* ---------------- MFA ---------------- */
  const [enrollData, setEnrollData] = useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [enrollCode, setEnrollCode] = useState("");
  const [enrollBusy, setEnrollBusy] = useState(false);
  const [enrollError, setEnrollError] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  const startEnroll = async () => {
    if (enrollBusy) return;
    setEnrollBusy(true);
    setEnrollError(null);
    try {
      const res = await api.mfaEnroll();
      setEnrollData({ secret: res.secret, otpauth_uri: res.otpauth_uri });
      setEnrollCode("");
      setRecoveryCodes(null);
    } catch (err) {
      setEnrollError(err instanceof Error ? err.message : "Could not start MFA enrolment");
    } finally {
      setEnrollBusy(false);
    }
  };

  const verifyEnroll = async (e: FormEvent) => {
    e.preventDefault();
    if (enrollBusy) return;
    setEnrollError(null);
    const code = enrollCode.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(code)) { setEnrollError("Enter the 6-digit code from your authenticator app."); return; }
    setEnrollBusy(true);
    try {
      const res = await api.mfaVerify(code);
      setRecoveryCodes(res.recovery_codes);
      setEnrollData(null);
      setEnrollCode("");
      await refreshMe();
      toast.push("Multi-factor authentication enabled", "success");
    } catch (err) {
      setEnrollError(err instanceof Error ? err.message : "Invalid or expired code");
    } finally {
      setEnrollBusy(false);
    }
  };

  const [disableOpen, setDisableOpen] = useState(false);
  const [disableForm, setDisableForm] = useState({ password: "", code: "" });
  const [disableError, setDisableError] = useState<string | null>(null);
  const [disableBusy, setDisableBusy] = useState(false);
  const doDisable = async (e?: FormEvent) => {
    e?.preventDefault();
    if (disableBusy) return;
    setDisableError(null);
    if (!disableForm.password) { setDisableError("Enter your account password."); return; }
    const code = disableForm.code.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(code) && !/^[a-f0-9]{8}$/i.test(code)) { setDisableError("Enter a valid authenticator code or one recovery code."); return; }
    setDisableBusy(true);
    try {
      await api.mfaDisable(disableForm.password, code);
      await refreshMe();
      toast.push("MFA disabled — your account is protected by password only", "success");
      setDisableOpen(false);
      setDisableForm({ password: "", code: "" });
    } catch (err) {
      setDisableError(err instanceof Error ? err.message : "Could not disable MFA");
    } finally {
      setDisableBusy(false);
    }
  };

  /* ---------------- notifications ---------------- */
  const prefsRes = useResource(() => api.notificationPrefs(), [], { enabled: isCustomer && activeTab === "notifications" });
  const browserTimezone = useMemo(() => {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
  }, []);
  const timezoneOptions = useMemo(
    () => Array.from(new Set([browserTimezone, ...COMMON_TIMEZONES])),
    [browserTimezone],
  );
  const categoryLabels: Array<{ key: string; label: string; description: string }> = [
    { key: "alerts", label: "Farm alerts", description: "Sensor trust, energy and alert notifications." },
    { key: "tasks", label: "Tasks", description: "Task assignments and updates." },
    { key: "work_orders", label: "Work orders", description: "Service work-order updates." },
    { key: "chat", label: "Team chat", description: "Direct messages and mentions. Push previews never include message content." },
    { key: "system", label: "System", description: "Account and workspace notices." },
  ];
  const [prefs, setPrefs] = useState<NotificationPrefs>({
    alert_severity_min: "warning", quiet_hours: {}, categories: {}, timezone: "UTC",
    email_enabled: false, push_enabled: false, sms_enabled: false,
  });
  const [categories, setCategories] = useState<Record<string, boolean>>({
    alerts: true, tasks: true, work_orders: true, chat: true, system: true,
  });
  const [quietStart, setQuietStart] = useState("");
  const [quietEnd, setQuietEnd] = useState("");
  const [quietEnabled, setQuietEnabled] = useState(false);
  const [quietCritical, setQuietCritical] = useState(true);
  const [prefsError, setPrefsError] = useState<string | null>(null);
  const [prefsBusy, setPrefsBusy] = useState(false);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  useEffect(() => {
    if (prefsRes.data && !prefsLoaded) {
      const q = prefsRes.data.quiet_hours || {};
      setPrefs({
        ...prefsRes.data,
        categories: prefsRes.data.categories || {},
        timezone: prefsRes.data.timezone || browserTimezone || "UTC",
      });
      setCategories({
        alerts: true, tasks: true, work_orders: true, chat: true, system: true,
        ...(prefsRes.data.categories || {}),
      });
      setQuietStart(typeof q.start === "string" ? q.start : "");
      setQuietEnd(typeof q.end === "string" ? q.end : "");
      setQuietEnabled(q.enabled === true || (q.enabled === undefined && Boolean(q.start && q.end)));
      setQuietCritical(q.allow_critical !== false);
      setPrefsLoaded(true);
    }
  }, [prefsRes.data, prefsLoaded, browserTimezone]);

  const savePrefs = async (e: FormEvent) => {
    e.preventDefault();
    if (prefsBusy) return;
    setPrefsError(null);
    if (quietEnabled && (!quietStart || !quietEnd)) {
      setPrefsError("Set both a quiet-hours start and end time when quiet hours are enabled."); return;
    }
    setPrefsBusy(true);
    try {
      const tz = prefs.timezone || browserTimezone || "UTC";
      const quiet_hours = quietEnabled
        ? { enabled: true, start: quietStart, end: quietEnd, timezone: tz, allow_critical: quietCritical }
        : { enabled: false };
      const saved = await api.putNotificationPrefs({
        ...prefs, timezone: tz, categories, quiet_hours,
      });
      setPrefs({
        ...saved,
        categories: saved.categories || categories,
        timezone: saved.timezone || tz,
      });
      setCategories({
        alerts: true, tasks: true, work_orders: true, chat: true, system: true,
        ...(saved.categories || categories),
      });
      setQuietEnabled(saved.quiet_hours?.enabled === true);
      toast.push("Notification preferences saved", "success");
    } catch (err) {
      setPrefsError(err instanceof Error ? err.message : "Could not save preferences");
    } finally {
      setPrefsBusy(false);
    }
  };

  /* ---------------- browser / device push registry ---------------- */
  const pushCfgRes = useResource(() => api.pushConfig(), [], { enabled: isCustomer && activeTab === "notifications" });
  const devicesRes = useResource(() => api.pushDevices(), [], { enabled: isCustomer && activeTab === "notifications" });
  const pushSupport = browserPushSupport();
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  useEffect(() => {
    if (isCustomer && activeTab === "notifications") void refreshWebPushIfGranted();
  }, [isCustomer, activeTab]);
  const enableBrowserPush = async () => {
    if (pushBusy) return;
    setPushBusy(true);
    setPushError(null);
    try {
      await registerWebPush();
      setPrefs((prev) => ({ ...prev, push_enabled: true }));
      toast.push("This browser is registered for push notifications", "success");
      void pushCfgRes.reload();
      void devicesRes.reload();
    } catch (err) {
      setPushError(err instanceof Error ? err.message : "Could not enable browser push");
    } finally {
      setPushBusy(false);
    }
  };
  const disableBrowserPush = async () => {
    if (pushBusy) return;
    setPushBusy(true);
    setPushError(null);
    try {
      await unregisterWebPush();
      toast.push("Browser push disabled on this device", "success");
      void devicesRes.reload();
    } catch (err) {
      setPushError(err instanceof Error ? err.message : "Could not disable browser push");
    } finally {
      setPushBusy(false);
    }
  };
  const revokeDevice = async (device: PushDevice) => {
    setPushError(null);
    try {
      await api.revokePushDevice(device.id);
      toast.push("Device revoked", "success");
      void devicesRes.reload();
    } catch (err) {
      setPushError(err instanceof Error ? err.message : "Could not revoke device");
    }
  };

  /* ---------------- organisation ---------------- */
  const orgRes = useResource(() => api.orgCurrent(), [], { enabled: isCustomer && (activeTab === "organisation" || activeTab === "data") });
  const org: Organization | null = orgRes.data;
  const [orgForm, setOrgForm] = useState({ name: "", timezone: "", country: "" });
  const [orgError, setOrgError] = useState<string | null>(null);
  const [orgBusy, setOrgBusy] = useState(false);
  const [orgLoaded, setOrgLoaded] = useState(false);
  useEffect(() => {
    if (org && !orgLoaded) {
      setOrgForm({ name: org.name, timezone: org.timezone || "UTC", country: org.country || "" });
      setOrgLoaded(true);
    }
  }, [org, orgLoaded]);

  const saveOrg = async (e: FormEvent) => {
    e.preventDefault();
    if (orgBusy) return;
    setOrgError(null);
    if (orgForm.name.trim().length < 2) { setOrgError("Organisation name must be at least 2 characters."); return; }
    if (!orgForm.timezone.trim()) { setOrgError("Timezone is required."); return; }
    if (orgForm.country.trim() && !/^[A-Za-z]{2}$/.test(orgForm.country.trim())) { setOrgError("Country must be a 2-letter code (e.g. LK)."); return; }
    setOrgBusy(true);
    try {
      await api.patchOrg({
        name: orgForm.name.trim(),
        timezone: orgForm.timezone.trim(),
        country: orgForm.country.trim().toUpperCase(),
      });
      toast.push("Organisation settings saved", "success");
      await orgRes.reload(true);
      await refreshMe();
    } catch (err) {
      setOrgError(err instanceof Error ? err.message : "Could not save organisation settings");
    } finally {
      setOrgBusy(false);
    }
  };

  const entitlementEntries = useMemo(() => {
    const ent = (org?.entitlements || {}) as Record<string, unknown>;
    return Object.entries(ent).filter(([, v]) => v !== null && v !== undefined);
  }, [org]);

  /* ---------------- closure ---------------- */
  const closureRequestedAt = typeof org?.settings?.closure_requested_at === "string" ? org.settings.closure_requested_at : null;
  const closureEffectiveAt = typeof org?.settings?.closure_effective_at === "string" ? org.settings.closure_effective_at : null;
  const savedClosureReason = typeof org?.settings?.closure_reason === "string" ? org.settings.closure_reason : null;

  const [closureOpen, setClosureOpen] = useState(false);
  const [closureConfirm, setClosureConfirm] = useState("");
  const [closureReason, setClosureReason] = useState("");
  const [closureError, setClosureError] = useState<string | null>(null);
  const [closureBusy, setClosureBusy] = useState(false);

  const submitClosure = async (e: FormEvent) => {
    e.preventDefault();
    if (closureBusy) return;
    setClosureError(null);
    if (closureConfirm.trim() !== (org?.name || "")) { setClosureError("Type the organisation name exactly as shown to confirm."); return; }
    if (closureReason.trim().length < 5) { setClosureError("Give a reason of at least 5 characters."); return; }
    setClosureBusy(true);
    try {
      await api.requestClosure(closureConfirm.trim(), closureReason.trim());
      toast.push("Closure requested — a 7-day cooling-off period applies", "success");
      setClosureOpen(false);
      setClosureConfirm("");
      setClosureReason("");
      await orgRes.reload(true);
    } catch (err) {
      setClosureError(err instanceof Error ? err.message : "Could not request closure");
    } finally {
      setClosureBusy(false);
    }
  };

  const [cancelClosureOpen, setCancelClosureOpen] = useState(false);
  const [cancelClosureBusy, setCancelClosureBusy] = useState(false);
  const doCancelClosure = async () => {
    if (cancelClosureBusy) return;
    setCancelClosureBusy(true);
    try {
      await api.cancelClosure();
      toast.push("Closure request cancelled — organisation remains active", "success");
      setCancelClosureOpen(false);
      await orgRes.reload(true);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not cancel closure", "error");
    } finally {
      setCancelClosureBusy(false);
    }
  };

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Workspace"
        title="Settings"
        subtitle="Your profile, account security, notification preferences and organisation controls."
        actions={(
          <Button variant="ghost" icon={<RefreshCw size={15} />} loading={orgRes.loading || prefsRes.loading} onClick={() => { void refreshMe(); if (isCustomer) void orgRes.reload(true); if (isCustomer) { setPrefsLoaded(false); void prefsRes.reload(true); } }}>Refresh</Button>
        )}
      />

      {isGrantContext && (
        <InlineAlert tone="warning" title="Platform service-grant context">
          You are viewing a customer workspace through a time-limited service grant. Changes here affect the customer's organisation and are audited against your platform account. Organisation profile editing is disabled in grant context.
        </InlineAlert>
      )}

      <Card className="settings-identity">
        <div className="identity-row">
          <span className="avatar avatar-lg" aria-hidden="true">{(me?.name || me?.email || "?").slice(0, 2).toUpperCase()}</span>
          <div className="identity-copy">
            <strong>{me?.name || "Unnamed user"}</strong>
            <span>{me?.email}</span>
            <div className="chip-wrap">
              <Badge tone="blue">{roleLabel(me?.membership_role)}</Badge>
              <Badge tone="outline">{me?.active_org?.name}</Badge>
              {me?.mfa_enabled ? <Badge tone="green" icon={<ShieldCheck size={12} />}>MFA enabled</Badge> : <Badge tone="amber" icon={<AlertTriangle size={12} />}>MFA not enabled</Badge>}
            </div>
          </div>
        </div>
      </Card>

      <Tabs ariaLabel="Settings sections" value={activeTab} onChange={(v) => setTab(v as TabId)} tabs={tabs} />

      {/* ------------------------------ Profile ------------------------------ */}
      {activeTab === "profile" && (
        <Card>
          <SectionHeader eyebrow="Account" title={t("settings.profile")} subtitle={t("settings.profileHint")} />
          {profileError && <InlineAlert tone="danger" title="Could not save profile">{profileError}</InlineAlert>}
          <form className="form-grid" onSubmit={saveProfile}>
            <Field label={t("settings.fullName")} htmlFor="pf-name" required>
              <Input id="pf-name" value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} autoComplete="name" maxLength={120} />
            </Field>
            <Field label={t("settings.email")} htmlFor="pf-email" hint="Email is the account identifier and cannot be changed here.">
              <Input id="pf-email" value={me?.email || ""} disabled readOnly />
            </Field>
            <Field label={t("settings.phone")} htmlFor="pf-phone" hint="Optional. Used for account contact only.">
              <Input id="pf-phone" type="tel" value={profile.phone} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} placeholder="+94 7X XXX XXXX" autoComplete="tel" maxLength={40} />
            </Field>
            <Field label={t("settings.language")} htmlFor="pf-locale" hint={t("settings.languageHint")}>
              <Select id="pf-locale" value={profile.locale} onChange={(e) => {
                const next = e.target.value;
                setProfile({ ...profile, locale: next });
                if (next === "en" || next === "si") setLang(next as Lang);
              }}>
                {LOCALES.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
              </Select>
            </Field>
            <div className="form-actions span-2">
              <Button type="submit" variant="primary" loading={profileBusy} icon={<Save size={15} />}>Save profile</Button>
            </div>
          </form>
          <div className="settings-extra">
            <SectionHeader eyebrow="Sessions & workspaces" title="Your workspaces" subtitle="Switch organisations from the workspace menu in the sidebar. Signing out ends this session; you can also sign out of all sessions from the account menu." />
            {me?.memberships && me.memberships.length > 0 ? (
              <ul className="membership-list">
                {me.memberships.map((m) => (
                  <li key={m.membership_id}>
                    <span className="membership-main"><strong>{m.org_name}</strong><small>{m.org_type === "platform" ? "Platform workspace" : "Customer workspace"} · {m.org_status}</small></span>
                    <Badge tone={m.role.startsWith("platform") ? "violet" : "neutral"}>{roleLabel(m.role)}</Badge>
                  </li>
                ))}
              </ul>
            ) : <p className="muted">No other workspaces.</p>}
          </div>
        </Card>
      )}

      {/* ------------------------------ Security ------------------------------ */}
      {activeTab === "security" && (
        <div className="stack-gap">
          {recoveryCodes && (
            <Card className="recovery-card">
              <SectionHeader eyebrow="One-time codes" title="Save your recovery codes now" subtitle="These single-use codes are shown once. Store them offline; each can replace an authenticator code if you lose your device." />
              <InlineAlert tone="warning" title="Shown once — cannot be retrieved later">
                Each code works once. Do not share them or store them with your password.
              </InlineAlert>
              <div className="recovery-grid">
                {recoveryCodes.map((c) => <code key={c} className="recovery-code">{c}</code>)}
              </div>
              <div className="row wrap gap-sm">
                <CopyButton value={recoveryCodes.join("\n")} label="Copy all codes" />
                <Button variant="secondary" onClick={() => { setRecoveryCodes(null); toast.push("Recovery codes hidden — make sure you saved them", "info"); }}>I have saved these codes</Button>
              </div>
            </Card>
          )}

          <Card>
            <SectionHeader
              eyebrow="Account security"
              title="Multi-factor authentication (MFA)"
              subtitle="Add a time-based one-time code from an authenticator app to protect your account beyond your password."
              actions={me?.mfa_enabled
                ? <Badge tone="green" icon={<ShieldCheck size={12} />}>MFA enabled</Badge>
                : <Badge tone="amber" icon={<AlertTriangle size={12} />}>Not enabled</Badge>}
            />

            {me?.mfa_enabled ? (
              <div className="stack-gap">
                <InlineAlert tone="success" title="Your account is protected with MFA">
                  Sign-in requires your password and a current 6-digit code from your authenticator app (or one unused recovery code). Keep your recovery codes offline.
                </InlineAlert>
                <div>
                  <Button variant="danger" icon={<Lock size={15} />} onClick={() => { setDisableForm({ password: "", code: "" }); setDisableError(null); setDisableOpen(true); }}>Disable MFA</Button>
                </div>
              </div>
            ) : enrollData ? (
              <form className="mfa-enroll" onSubmit={verifyEnroll}>
                {enrollError && <InlineAlert tone="danger" title="Could not verify code">{enrollError}</InlineAlert>}
                <ol className="step-list">
                  <li>
                    <strong>Add TrustFarm to your authenticator app</strong>
                    <p className="muted small">Open your authenticator app (e.g. Google Authenticator, Authy, 1Password) and add an account using this setup key — time-based, SHA-1, 6 digits, 30 seconds.</p>
                    <div className="secret-card">
                      <span className="eyebrow">Setup key (base32)</span>
                      <code className="secret-value">{enrollData.secret}</code>
                      <CopyButton value={enrollData.secret} label="Copy setup key" />
                    </div>
                    <details className="uri-details">
                      <summary>Show otpauth:// URI for a QR generator</summary>
                      <code className="secret-value">{enrollData.otpauth_uri}</code>
                      <CopyButton value={enrollData.otpauth_uri} label="Copy URI" />
                    </details>
                  </li>
                  <li>
                    <strong>Verify the 6-digit code</strong>
                    <div className="mfa-verify-row">
                      <Field label="Authenticator code" htmlFor="mfa-code" required className="mfa-code-field">
                        <Input
                          id="mfa-code"
                          data-autofocus
                          value={enrollCode}
                          onChange={(e) => setEnrollCode(e.target.value.replace(/[^\d\s]/g, "").slice(0, 7))}
                          placeholder="123456"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={7}
                        />
                      </Field>
                      <Button type="submit" variant="primary" loading={enrollBusy} icon={<ShieldCheck size={15} />}>Verify &amp; enable</Button>
                    </div>
                  </li>
                </ol>
                <div className="form-actions">
                  <Button variant="ghost" disabled={enrollBusy} onClick={() => { setEnrollData(null); setEnrollError(null); }}>Cancel enrolment</Button>
                </div>
              </form>
            ) : (
              <div className="stack-gap">
                {enrollError && <InlineAlert tone="danger" title="Could not start MFA enrolment">{enrollError}</InlineAlert>}
                <InlineAlert tone="info" title="Recommended for owners and administrators">
                  MFA is not enforced for every role in this deployment, but we strongly recommend it for anyone who can manage people, devices, exports or platform access. Enrolment takes about a minute.
                </InlineAlert>
                <div>
                  <Button variant="primary" loading={enrollBusy} icon={<KeyRound size={15} />} onClick={() => void startEnroll()}>Set up MFA</Button>
                </div>
              </div>
            )}
          </Card>

          <Card>
            <SectionHeader eyebrow="Password" title="Password & session hygiene" />
            <ul className="check-list">
              <li className="is-done"><span className="check-mark" aria-hidden="true"><CheckCircle2 size={13} /></span><div><strong>Password reset</strong><span>Use the “Forgot your password” link on the sign-in page if you need to change your password. Reset tokens are single-use and expire.</span></div></li>
              <li className="is-done"><span className="check-mark" aria-hidden="true"><CheckCircle2 size={13} /></span><div><strong>Session lifetime</strong><span>Access tokens are short-lived and refresh tokens rotate. Sign out of all sessions from the account menu if you suspect a device is shared or lost.</span></div></li>
              <li className="is-done"><span className="check-mark" aria-hidden="true"><CheckCircle2 size={13} /></span><div><strong>Role changes</strong><span>When an owner or administrator changes your role, your existing sessions are revoked and you must sign in again.</span></div></li>
            </ul>
          </Card>
        </div>
      )}

      {/* ------------------------------ Appearance ------------------------------ */}
      {activeTab === "appearance" && (
        <Card>
          <SectionHeader
            eyebrow="Display"
            title={`${t("settings.appearance")} & accessibility`}
            subtitle={t("settings.appearanceHint")}
          />
          <div className="appearance-grid">
            <div className="field">
              <span className="field-label" id="theme-label">Colour theme</span>
              <div className="theme-choices" role="radiogroup" aria-labelledby="theme-label">
                {([
                  { value: "dark", label: "Dark", hint: "Low-light field and office use" },
                  { value: "light", label: "Light", hint: "Bright outdoor daylight use" },
                  { value: "system", label: "System", hint: "Follow device setting" },
                ] as const).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={theme === opt.value}
                    className={`theme-choice${theme === opt.value ? " is-active" : ""}`}
                    onClick={() => setTheme(opt.value)}
                  >
                    <strong>{opt.label}</strong>
                    <small>{opt.hint}</small>
                  </button>
                ))}
              </div>
              <p className="field-hint">The toggle in the top bar switches quickly between light and dark.</p>
            </div>
            <div className="field">
              <span className="field-label" id="settings-lang-label">{t("settings.language")}</span>
              <div className="theme-choices" role="radiogroup" aria-labelledby="settings-lang-label">
                {i18nLocales.map((l) => (
                  <button
                    key={l.code}
                    type="button"
                    role="radio"
                    aria-checked={lang === l.code}
                    disabled={!l.ready}
                    title={l.ready ? l.englishLabel : `${l.englishLabel} — translation in preparation`}
                    className={`theme-choice${lang === l.code ? " is-active" : ""}`}
                    onClick={() => { setLang(l.code); setProfile((p) => ({ ...p, locale: l.code })); }}
                  >
                    <strong>{l.label}</strong>
                    <small>{l.ready ? l.englishLabel : "Coming soon"}</small>
                  </button>
                ))}
              </div>
              <p className="field-hint">{t("settings.languageHint")}</p>
            </div>
            <div className="pref-toggles">
              <Toggle
                checked={contrast === "high"}
                onChange={(v) => setContrast(v ? "high" : "normal")}
                label="High contrast surfaces"
                description="Increases border and text contrast for bright outdoor conditions. Trust indicators still pair colour with icons and text."
              />
              <div className="appearance-note">
                <strong>Motion &amp; trust indicators</strong>
                <p className="muted small">
                  Animations and 3D scenes follow your operating system's “Reduce motion” preference automatically.
                  Trust status is always shown as an icon, label and score — never by colour alone.
                </p>
              </div>
            </div>
          </div>
        </Card>
      )}

      {/* ------------------------------ Notifications ------------------------------ */}
      {activeTab === "notifications" && isCustomer && (
        <>
          <Card>
            <SectionHeader
              eyebrow="Inbox & alerting"
              title="Notification preferences"
              subtitle="Choose which alerts appear in your in-app inbox, how push categories behave and when quiet hours apply."
            />
            {prefsRes.error && !prefsRes.data ? (
              <ErrorState message={prefsRes.error} onRetry={() => { setPrefsLoaded(false); void prefsRes.reload(); }} />
            ) : prefsRes.loading && !prefsRes.data ? (
              <LoadingBlock label="Loading notification preferences" rows={4} />
            ) : (
              <form className="stack-gap" onSubmit={savePrefs}>
                {prefsError && <InlineAlert tone="danger" title="Could not save preferences">{prefsError}</InlineAlert>}
                <div className="form-grid">
                  <Field label="Minimum alert severity for notifications" htmlFor="np-severity" required hint="Lower-severity alerts are still visible on the Alerts page and in reports.">
                    <Select id="np-severity" value={prefs.alert_severity_min} onChange={(e) => setPrefs({ ...prefs, alert_severity_min: e.target.value })}>
                      <option value="info">Info — everything</option>
                      <option value="warning">Warning — warnings and critical</option>
                      <option value="critical">Critical only</option>
                    </Select>
                  </Field>
                  <Field label="Your timezone" htmlFor="np-timezone" required hint="Quiet hours and delivery timestamps use this timezone.">
                    <Select id="np-timezone" value={prefs.timezone || "UTC"} onChange={(e) => setPrefs({ ...prefs, timezone: e.target.value })}>
                      {timezoneOptions.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
                    </Select>
                  </Field>
                </div>
                <div className="pref-toggles">
                  <Toggle
                    checked={quietEnabled}
                    onChange={(v) => {
                      setQuietEnabled(v);
                      if (v && !quietStart) setQuietStart("22:00");
                      if (v && !quietEnd) setQuietEnd("06:00");
                    }}
                    label="Quiet hours"
                    description="Suppress non-critical push delivery during the selected local time window. In-app notifications are still recorded."
                  />
                  {quietEnabled && (
                    <>
                      <div className="quiet-row">
                        <label className="quiet-field"><span>From</span><Input type="time" value={quietStart} onChange={(e) => setQuietStart(e.target.value)} aria-label="Quiet hours start" required /></label>
                        <label className="quiet-field"><span>To</span><Input type="time" value={quietEnd} onChange={(e) => setQuietEnd(e.target.value)} aria-label="Quiet hours end" required /></label>
                      </div>
                      <Toggle
                        checked={quietCritical}
                        onChange={setQuietCritical}
                        label="Allow critical alerts during quiet hours"
                        description="Critical farm alerts can still break through quiet hours when enabled."
                      />
                    </>
                  )}
                </div>
                <div>
                  <strong className="field-label">Push categories</strong>
                  <p className="field-hint">Category switches apply to Web Push, FCM and APNs delivery. Chat push payloads never contain message text.</p>
                  <div className="pref-toggles">
                    {categoryLabels.map((cat) => (
                      <Toggle
                        key={cat.key}
                        checked={categories[cat.key] !== false}
                        onChange={(v) => setCategories({ ...categories, [cat.key]: v })}
                        label={cat.label}
                        description={cat.description}
                      />
                    ))}
                  </div>
                </div>
                <div className="pref-toggles">
                  <Toggle
                    checked={prefs.email_enabled}
                    onChange={(v) => setPrefs({ ...prefs, email_enabled: v })}
                    label="Email notifications"
                    description="Record that you want email delivery for eligible notifications. No outbound email gateway is configured in this deployment yet."
                  />
                  <Toggle
                    checked={prefs.push_enabled}
                    onChange={(v) => setPrefs({ ...prefs, push_enabled: v })}
                    label="Push notifications"
                    description="Allow push delivery to registered devices when a provider is configured server-side."
                  />
                  <Toggle
                    checked={prefs.sms_enabled}
                    onChange={(v) => setPrefs({ ...prefs, sms_enabled: v })}
                    label="SMS notifications"
                    description="Record that you want SMS delivery for urgent alerts. No SMS gateway is configured in this deployment yet."
                  />
                </div>
                <InlineAlert tone="info" title="In-app inbox is always active">
                  The notification bell shows in-app alerts, task assignments and support updates. Push delivery is sent only to registered devices and only while push is enabled and the category/severity/quiet-hour rules allow it.
                </InlineAlert>
                <div className="form-actions">
                  <Button type="submit" variant="primary" loading={prefsBusy} icon={<Save size={15} />}>Save preferences</Button>
                </div>
              </form>
            )}
          </Card>

          <Card>
            <SectionHeader
              eyebrow="Web Push, FCM & APNs"
              title="Registered devices & browser push"
              subtitle="Device tokens are stored server-side, never returned by APIs and revoked immediately on sign-out or invalid-token responses."
            />
            {!pushSupport.supported ? (
              <InlineAlert tone="warning" title="Web Push unavailable in this browser">{pushSupport.reason || "This browser does not support Web Push."} Native iOS/Android devices can still register through the platform APIs once FCM/APNs credentials are configured.</InlineAlert>
            ) : pushCfgRes.data && !pushCfgRes.data.web_push.enabled ? (
              <InlineAlert tone="warning" title="Server push credentials not configured">
                The push worker and device registry are running, but no VAPID key pair (web), FCM service account (Android) or APNs key (iOS) is configured in this deployment, so external push delivery is disabled. In-app notifications continue to work.
              </InlineAlert>
            ) : null}
            {pushError && <InlineAlert tone="danger" title="Push action failed">{pushError}</InlineAlert>}
            <div className="form-actions" style={{ justifyContent: "flex-start", marginTop: 12 }}>
              <Button
                variant="secondary"
                icon={<Bell size={15} />}
                loading={pushBusy}
                disabled={!pushSupport.supported || !pushCfgRes.data?.web_push?.enabled}
                onClick={() => void enableBrowserPush()}
              >
                Register this browser
              </Button>
              <Button variant="ghost" icon={<Trash2 size={15} />} onClick={() => void disableBrowserPush()} disabled={!pushSupport.supported || pushBusy}>
                Disable this browser
              </Button>
            </div>
            {devicesRes.loading && !devicesRes.data ? (
              <LoadingBlock label="Loading registered devices" rows={2} />
            ) : devicesRes.error && !devicesRes.data ? (
              <ErrorState message={devicesRes.error} onRetry={() => void devicesRes.reload()} />
            ) : (
              <div className="stack-gap" style={{ marginTop: 14 }}>
                {(devicesRes.data?.items || []).filter((d) => !d.revoked).length === 0 ? (
                  <p className="muted small">No active push devices are registered for your account yet. Once credentials are configured, enable browser push here or register a native FCM/APNs token from the mobile app.</p>
                ) : (
                  (devicesRes.data?.items || []).filter((d) => !d.revoked).map((device) => (
                    <div key={device.id} className="identity-row" style={{ alignItems: "center", justifyContent: "space-between" }}>
                      <div className="identity-copy">
                        <strong>{device.device_name || `${device.platform} device`}</strong>
                        <span className="muted small">
                          {device.platform.toUpperCase()} · {device.enabled ? "active" : "disabled"} · last seen {device.last_seen_at ? fmtDateTime(device.last_seen_at) : "—"}
                        </span>
                      </div>
                      <Button variant="ghost" size="sm" icon={<Trash2 size={14} />} onClick={() => void revokeDevice(device)}>Revoke</Button>
                    </div>
                  ))
                )}
                <p className="field-hint">
                  Registered push providers: {pushCfgRes.data ? Object.entries(pushCfgRes.data.platforms).map(([platform, info]) => `${platform}: ${info.configured ? "configured" : "not configured"}`).join(" · ") : "loading…"}. Worker: {pushCfgRes.data?.worker_running ? "running" : "not running"}.
                </p>
              </div>
            )}
          </Card>
        </>
      )}

      {/* ------------------------------ Organisation ------------------------------ */}
      {activeTab === "organisation" && isCustomer && (
        <>
          {orgRes.error && !org ? (
            <ErrorState message={orgRes.error} onRetry={() => void orgRes.reload()} />
          ) : orgRes.loading && !org ? (
            <LoadingBlock label="Loading organisation" rows={5} />
          ) : org ? (
            <>
              <Card>
                <SectionHeader
                  eyebrow="Organisation"
                  title={org.name}
                  subtitle={`Workspace for your farms, people, devices and data. Organisation ID #${org.id}.`}
                  actions={<StatusBadge status={org.status} />}
                />
                {orgError && <InlineAlert tone="danger" title="Could not save organisation settings">{orgError}</InlineAlert>}
                {canOrg && !isGrantContext ? (
                  <form className="form-grid" onSubmit={saveOrg}>
                    <Field label="Organisation name" htmlFor="org-name" required className="span-2">
                      <Input id="org-name" value={orgForm.name} onChange={(e) => setOrgForm({ ...orgForm, name: e.target.value })} maxLength={160} />
                    </Field>
                    <Field label="Timezone" htmlFor="org-tz" required hint="Used for display and scheduling context.">
                      <>
                        <Input id="org-tz" list="tz-list" value={orgForm.timezone} onChange={(e) => setOrgForm({ ...orgForm, timezone: e.target.value })} placeholder="Asia/Colombo" maxLength={64} />
                        <datalist id="tz-list">
                          {COMMON_TIMEZONES.map((tz) => <option key={tz} value={tz} />)}
                        </datalist>
                      </>
                    </Field>
                    <Field label="Country code" htmlFor="org-country" hint="Two-letter ISO code, e.g. LK.">
                      <Input id="org-country" value={orgForm.country} onChange={(e) => setOrgForm({ ...orgForm, country: e.target.value.toUpperCase().slice(0, 2) })} placeholder="LK" maxLength={2} />
                    </Field>
                    <div className="form-actions span-2">
                      <Button type="submit" variant="primary" loading={orgBusy} icon={<Save size={15} />}>Save organisation</Button>
                    </div>
                  </form>
                ) : (
                  <div className="meta-grid meta-grid-2">
                    <div className="kv"><span className="kv-label">Name</span><span className="kv-value">{org.name}</span></div>
                    <div className="kv"><span className="kv-label">Timezone</span><span className="kv-value">{org.timezone}</span></div>
                    <div className="kv"><span className="kv-label">Country</span><span className="kv-value">{org.country || "Not set"}</span></div>
                    <div className="kv"><span className="kv-label">AGRO</span><span className="kv-value">{org.assistant_enabled ? "Enabled by platform gate" : "Disabled (default)"}</span></div>
                  </div>
                )}
                {!canOrg && <p className="muted small">Only owners and administrators with the org.manage permission can change organisation details.</p>}
              </Card>

              <div className="report-grid">
                <Card>
                  <SectionHeader eyebrow="Subscription" title="Plan & entitlements" subtitle="Commercial plan assignment is managed by the platform team. Entitlements are enforced server-side." />
                  {org.subscription ? (
                    <>
                      <div className="meta-grid meta-grid-2">
                        <div className="kv"><span className="kv-label">Plan</span><span className="kv-value"><Badge tone="violet">{org.subscription.plan_code}</Badge></span></div>
                        <div className="kv"><span className="kv-label">Status</span><span className="kv-value"><StatusBadge status={org.subscription.status} /></span></div>
                        <div className="kv"><span className="kv-label">Payment status</span><span className="kv-value">{humanize(org.subscription.payment_status)}</span></div>
                        <div className="kv"><span className="kv-label">Ends</span><span className="kv-value">{org.subscription.ends_at ? fmtDateTime(org.subscription.ends_at) : "No end date set"}</span></div>
                      </div>
                      <div className="chip-wrap entitlement-chips">
                        {entitlementEntries.length === 0 && <span className="muted small">No entitlements recorded.</span>}
                        {entitlementEntries.map(([k, v]) => (
                          <Badge key={k} tone={typeof v === "boolean" ? (v ? "green" : "neutral") : "outline"}>
                            {humanize(k)}: {typeof v === "boolean" ? (v ? "Yes" : "No") : String(v)}
                          </Badge>
                        ))}
                      </div>
                    </>
                  ) : (
                    <p className="muted">No subscription record is attached to this organisation yet. Contact the platform team to assign a plan.</p>
                  )}
                </Card>
                <Card>
                  <SectionHeader eyebrow="Usage" title="Current usage" subtitle="Counts from live organisation data." />
                  <div className="usage-grid">
                    {[
                      ["Farms", org.usage?.farms],
                      ["Zones", org.usage?.zones],
                      ["Active members", org.usage?.members],
                      ["Devices", org.usage?.devices],
                    ].map(([label, value]) => (
                      <div key={String(label)} className="usage-stat">
                        <strong>{value ?? "—"}</strong>
                        <span>{label}</span>
                      </div>
                    ))}
                  </div>
                  <p className="muted small">Commercial limits, pricing and overage policy are subject to owner decisions. Limits currently enforced by the service are shown with the plan entitlements.</p>
                </Card>
              </div>
            </>
          ) : null}
        </>
      )}

      {/* ------------------------------ Data & closure ------------------------------ */}
      {activeTab === "data" && isCustomer && (
        <>
          <Card>
            <SectionHeader eyebrow="Your data" title="Access, portability & retention" subtitle="You stay in control of your farm data." />
            <div className="meta-grid meta-grid-3">
              <div className="kv"><span className="kv-label">Export your data</span><span className="kv-value">Owners, administrators, farm managers and viewers with report access can generate audited exports from <strong>Reports &amp; exports</strong>.</span></div>
              <div className="kv"><span className="kv-label">Retention</span><span className="kv-value">Operational records, telemetry history and audit logs are retained for accountability. Formal retention periods and deletion policy await owner decision; nothing is silently deleted.</span></div>
              <div className="kv"><span className="kv-label">Device credentials</span><span className="kv-value">Revoking or closing the organisation retires device credentials so no new telemetry is accepted.</span></div>
            </div>
          </Card>

          {orgRes.error && !org ? (
            <ErrorState message={orgRes.error} onRetry={() => void orgRes.reload()} />
          ) : orgRes.loading && !org ? (
            <LoadingBlock label="Loading closure settings" rows={3} />
          ) : org ? (
            <Card className="danger-zone">
              <SectionHeader
                eyebrow="Danger zone"
                title="Organisation closure"
                subtitle="A request starts a 7-day cooling-off period and can be cancelled at any time before it takes effect."
                actions={closureRequestedAt ? <Badge tone="amber" icon={<Clock size={12} />}>Closure pending</Badge> : undefined}
              />

              {closureRequestedAt ? (
                <div className="stack-gap">
                  <InlineAlert tone="warning" title="Closure is pending">
                    Requested {fmtDateTime(closureRequestedAt)}. The organisation is in <strong>closing</strong> status.
                    {closureEffectiveAt && <> Earliest completion: <strong>{fmtDateTime(closureEffectiveAt)}</strong> ({timeUntil(closureEffectiveAt)}).</>}
                    {savedClosureReason && <><br />Reason recorded: “{savedClosureReason}”.</>}
                  </InlineAlert>
                  <p className="muted small">Before completion: keep working or cancel the request. After the cooling-off period, the platform team can complete closure, which retires device credentials, revokes sessions and retains operational and audit history. Data anonymisation policy is pending owner decisions — no irreversible deletion happens automatically.</p>
                  {canClose && !isGrantContext ? (
                    <div>
                      <Button variant="secondary" icon={<RefreshCw size={15} />} onClick={() => setCancelClosureOpen(true)}>Cancel closure request</Button>
                    </div>
                  ) : (
                    <p className="muted small">Only a customer owner can cancel a closure request.</p>
                  )}
                </div>
              ) : (
                <div className="stack-gap">
                  <div className="meta-grid meta-grid-2">
                    <div className="kv"><span className="kv-label">Export first</span><span className="kv-value">Generate and download any exports you need from Reports &amp; exports before requesting closure.</span></div>
                    <div className="kv"><span className="kv-label">Reversible for 7 days</span><span className="kv-value">Closure is requested, not immediate. You can cancel it before the effective time.</span></div>
                  </div>
                  {canClose && !isGrantContext ? (
                    <div>
                      <Button variant="danger" icon={<Trash2 size={15} />} onClick={() => { setClosureConfirm(""); setClosureReason(""); setClosureError(null); setClosureOpen(true); }}>Request organisation closure</Button>
                    </div>
                  ) : (
                    <p className="muted small">Only a customer owner can request organisation closure.</p>
                  )}
                </div>
              )}
            </Card>
          ) : null}
        </>
      )}

      {/* Disable MFA modal */}
      <Modal
        open={disableOpen}
        onClose={() => { if (!disableBusy) setDisableOpen(false); }}
        title="Disable multi-factor authentication?"
        description="This lowers the security of your account. Confirm your password and a current authenticator or recovery code."
        size="md"
        footer={(
          <>
            <Button variant="ghost" disabled={disableBusy} onClick={() => setDisableOpen(false)}>Cancel</Button>
            <Button variant="danger" loading={disableBusy} icon={<UserX size={15} />} onClick={(e) => void doDisable(e as unknown as FormEvent)}>Disable MFA</Button>
          </>
        )}
      >
        {disableError && <InlineAlert tone="danger" title="Could not disable MFA">{disableError}</InlineAlert>}
        <form className="form-grid" onSubmit={doDisable}>
          <Field label="Account password" htmlFor="dm-pass" required className="span-2">
            <Input id="dm-pass" data-autofocus type="password" value={disableForm.password} onChange={(e) => setDisableForm({ ...disableForm, password: e.target.value })} autoComplete="current-password" />
          </Field>
          <Field label="Authenticator or recovery code" htmlFor="dm-code" required className="span-2" hint="6-digit authenticator code, or one 8-character recovery code.">
            <Input id="dm-code" value={disableForm.code} onChange={(e) => setDisableForm({ ...disableForm, code: e.target.value })} autoComplete="one-time-code" maxLength={12} />
          </Field>
          <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
        </form>
      </Modal>

      {/* Closure request modal */}
      <Modal
        open={closureOpen}
        onClose={() => { if (!closureBusy) setClosureOpen(false); }}
        title="Request organisation closure"
        description="This is a significant action. Once requested, the organisation is marked closing for a 7-day cooling-off period."
        size="md"
        footer={(
          <>
            <Button variant="ghost" disabled={closureBusy} onClick={() => setClosureOpen(false)}>Keep organisation active</Button>
            <Button variant="danger" loading={closureBusy} icon={<AlertTriangle size={15} />} onClick={(e) => void submitClosure(e as unknown as FormEvent)}>Request closure</Button>
          </>
        )}
      >
        {closureError && <InlineAlert tone="danger" title="Could not request closure">{closureError}</InlineAlert>}
        <div className="stack-gap">
          <InlineAlert tone="warning" title="What happens next">
            The organisation status changes to <strong>closing</strong> and the platform team is notified. You can cancel the request during the 7-day cooling-off period. When the period elapses, the platform team can complete closure: sessions are revoked, device credentials are retired and operational/audit history is retained. Export your data first.
          </InlineAlert>
          <form className="form-grid" onSubmit={submitClosure}>
            <Field label={`Type “${org?.name || ""}” to confirm`} htmlFor="cl-confirm" required className="span-2" hint="Must match the organisation name exactly.">
              <Input id="cl-confirm" data-autofocus value={closureConfirm} onChange={(e) => setClosureConfirm(e.target.value)} placeholder={org?.name || ""} autoComplete="off" />
            </Field>
            <Field label="Reason for closure" htmlFor="cl-reason" required className="span-2" hint="At least 5 characters. Recorded in the audit trail.">
              <Textarea id="cl-reason" rows={3} value={closureReason} onChange={(e) => setClosureReason(e.target.value)} placeholder="e.g. Project completed — migrating to another platform" maxLength={500} />
            </Field>
            <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
          </form>
        </div>
      </Modal>

      <ConfirmDialog
        open={cancelClosureOpen}
        onClose={() => { if (!cancelClosureBusy) setCancelClosureOpen(false); }}
        onConfirm={() => void doCancelClosure()}
        busy={cancelClosureBusy}
        title="Cancel closure request?"
        confirmLabel="Keep organisation active"
        tone="primary"
      >
        <p>The pending closure request for <strong>{org?.name}</strong> will be withdrawn and the organisation returns to <strong>active</strong> status. Nothing else is changed.</p>
      </ConfirmDialog>
    </div>
  );
}
