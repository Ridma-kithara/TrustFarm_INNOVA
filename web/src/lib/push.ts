import { api } from "./api";

/** Web Push browser registration helpers. No provider secret is ever exposed here. */

export type BrowserPushSupport = {
  supported: boolean;
  permission: NotificationPermission | "unsupported";
  reason?: string;
};

const DEVICE_KEY = "tf.webPushDeviceId";

function urlBase64ToUint8Array(value: string) {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

export function browserPushSupport(): BrowserPushSupport {
  if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return { supported: false, permission: "unsupported", reason: "This browser does not expose Web Push support." };
  }
  return { supported: true, permission: Notification.permission };
}

export async function registerWebPush(): Promise<{ deviceId: number }> {
  const support = browserPushSupport();
  if (!support.supported) throw new Error(support.reason || "Web Push is not supported in this browser.");
  const cfg = await api.pushConfig();
  if (!cfg.web_push?.enabled || !cfg.web_push.vapid_public_key) {
    throw new Error("Web Push is not configured on this server yet (VAPID keys are missing).");
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error("Notification permission was not granted. Enable notifications for this site in browser settings and try again.");
  }
  const reg = await navigator.serviceWorker.register("/push-sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(cfg.web_push.vapid_public_key),
    });
  }
  const json = sub.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) throw new Error("The browser returned an incomplete push subscription.");
  const device = await api.registerPushDevice({
    platform: "web",
    token: json.endpoint,
    p256dh,
    auth,
    device_name: `${navigator.platform || "Browser"} · Web Push`.slice(0, 120),
    locale: document.documentElement.lang || navigator.language || "en",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  });
  try { localStorage.setItem(DEVICE_KEY, String(device.id)); } catch { /* storage may be blocked */ }
  return { deviceId: device.id };
}

export async function unregisterWebPush(): Promise<void> {
  try {
    const reg = await navigator.serviceWorker?.getRegistration("/");
    const sub = await reg?.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
  } catch { /* ignore browser unsubscribe failure; server revoke still runs */ }
  let deviceId: number | null = null;
  try {
    const raw = localStorage.getItem(DEVICE_KEY);
    if (raw && /^\d+$/.test(raw)) deviceId = Number(raw);
  } catch { /* ignore */ }
  if (deviceId) {
    try { await api.revokePushDevice(deviceId); } catch { /* already revoked on server */ }
    try { localStorage.removeItem(DEVICE_KEY); } catch { /* ignore */ }
  }
}

export async function refreshWebPushIfGranted(): Promise<void> {
  if (browserPushSupport().permission !== "granted") return;
  try {
    const cfg = await api.pushConfig();
    if (!cfg.web_push?.enabled) return;
    await registerWebPush();
  } catch { /* surfaced when the user opens notification settings */ }
}
