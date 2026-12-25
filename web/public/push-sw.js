/* TrustFarm Web Push service worker.
 * Displays sanitized payloads produced server-side (chat notifications never
 * include message content). Notification click opens only same-origin paths. */
self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (err) {
    payload = {};
  }
  const title = typeof payload.title === "string" && payload.title ? payload.title.slice(0, 120) : "TrustFarm";
  const body = typeof payload.body === "string" ? payload.body.slice(0, 240) : "";
  const rawUrl = typeof payload.url === "string" ? payload.url : "/app";
  const url = rawUrl.startsWith("/") && !rawUrl.startsWith("//") ? rawUrl : "/app";
  const notificationId = payload.notification_id;
  const options = {
    body,
    data: { url, category: String(payload.category || "system"), notificationId },
    tag: notificationId ? `trustfarm-notification-${notificationId}` : undefined,
    renotify: false,
    requireInteraction: payload.severity === "critical",
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const rawUrl = typeof data.url === "string" ? data.url : "/app";
  const url = rawUrl.startsWith("/") && !rawUrl.startsWith("//") ? rawUrl : "/app";
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of all) {
      if (client.url && new URL(client.url).origin === self.location.origin) {
        try {
          await client.focus();
          if ("navigate" in client) await client.navigate(url);
        } catch (err) {
          /* fall through to openWindow */
        }
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});

self.addEventListener("pushsubscriptionchange", (event) => {
  // Browsers may rotate subscriptions. Re-subscribing requires the current VAPID
  // public key and authenticated device re-registration; the next app open
  // refreshes the endpoint through the Settings -> Notifications panel.
  event.waitUntil(Promise.resolve());
});
