import type {
  Alert, ChatReaction, AssistantMessage, AssistantStatus, AssistantThread, AssistantThreadDetail, AssistantUsage,
  AuditEvent, CallSession, ChatContact, ChatMessage, ChatSearchHit, ClaimResponse, Conversation, CropCycle,
  DeadLetter, Device, DeviceHistoryItem, IceConfig,
  EnergyDecision, Equipment, ExportJob, Farm, FleetHealth, Harvest, Invitation, Me, Member, NotificationItem,
  NotificationPrefs, OfficerZone, Organization, PlatformFarmRef, PlatformStaff, ReportOverview, ResourceLog,
  ServiceGrant, SupportTicket, Task, TaskUpdate, TrustFlag, TrustInfo, WorkOrder, Zone, ZoneProfile,
  ZoneReading, ZoneStatus, PushConfig, PushDevice } from "./types";

export const API_BASE = (import.meta.env.VITE_API_URL ?? "/api").replace(/\/$/, "");
const V1 = `${API_BASE}/v1`;

const TOKEN_KEY = "tf.token";
const ORG_KEY = "tf.org";

export class ApiError extends Error {
  status: number;
  detail: string;
  requestId?: string;
  constructor(message: string, status: number, requestId?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.detail = message;
    this.requestId = requestId;
  }
}

type Json = Record<string, unknown>;

export function getToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
/* Refresh tokens live in an HttpOnly SameSite=Lax cookie (`tf_refresh`) set by the
   backend. They are intentionally never written to localStorage or included in
   frontend request bodies, so script injection cannot exfiltrate long-lived
   sessions. Access tokens stay short-lived and are sent as Bearer headers. */
export function getOrgHeader(): string | null {
  try { return localStorage.getItem(ORG_KEY); } catch { return null; }
}
export function setOrgHeader(orgId: number | string | null): void {
  try {
    if (orgId === null || orgId === "") localStorage.removeItem(ORG_KEY);
    else localStorage.setItem(ORG_KEY, String(orgId));
  } catch { /* storage unavailable */ }
}
function setToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token); else localStorage.removeItem(TOKEN_KEY);
  } catch { /* storage unavailable */ }
}
export function clearSession(): void {
  setToken(null);
  setOrgHeader(null);
}
export function hasToken(): boolean {
  return Boolean(getToken());
}

function formatDetail(payload: unknown, fallback: string): string {
  if (!payload) return fallback;
  if (typeof payload === "string") return payload;
  if (typeof payload === "object") {
    const p = payload as Json;
    if (typeof p.detail === "string") return p.detail;
    if (Array.isArray(p.detail)) {
      return p.detail.map((d) => {
        if (d && typeof d === "object") {
          const item = d as Json;
          const loc = Array.isArray(item.loc) ? item.loc.filter((x) => x !== "body").join(".") : "";
          return `${loc ? loc + ": " : ""}${String(item.msg ?? "invalid value")}`;
        }
        return String(d);
      }).join("; ");
    }
    if (typeof p.message === "string") return p.message;
  }
  return fallback;
}

async function parseError(res: Response): Promise<ApiError> {
  let payload: unknown = null;
  const text = await res.text().catch(() => "");
  try { payload = text ? JSON.parse(text) : null; } catch { payload = text; }
  const requestId = res.headers.get("X-Request-ID") || (payload && typeof payload === "object" ? String((payload as Json).request_id ?? "") : "");
  const fallback = res.status === 429 ? "Too many requests. Please try again shortly." : res.statusText || "Request failed";
  return new ApiError(formatDetail(payload, fallback), res.status, requestId || undefined);
}

let refreshing: Promise<boolean> | null = null;

async function tryRefresh(): Promise<boolean> {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const res = await fetch(`${V1}/auth/refresh`, {
        method: "POST",
        credentials: "include",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { token?: string; active_org_id?: number };
      if (!data.token) return false;
      setToken(data.token);
      if (data.active_org_id) setOrgHeader(data.active_org_id);
      return true;
    } catch {
      return false;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

function authHeaders(extra?: HeadersInit, includeOrg = true): HeadersInit {
  const headers: Record<string, string> = { Accept: "application/json" };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (includeOrg) {
    const org = getOrgHeader();
    if (org) headers["X-Org-Id"] = org;
  }
  if (extra && typeof extra === "object" && !Array.isArray(extra)) {
    Object.assign(headers, extra as Record<string, string>);
  }
  return headers;
}

type RequestOptions = {
  method?: string;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  skipRefresh?: boolean;
  responseType?: "json" | "text" | "blob";
};

function buildQuery(query?: RequestOptions["query"]): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : "";
}

async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const method = opts.method ?? "GET";
  const headers = authHeaders({
    ...(opts.body !== undefined && !(opts.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
  });
  const init: RequestInit = {
    method,
    headers,
    credentials: "include",
    body: opts.body === undefined ? undefined : (opts.body instanceof FormData ? opts.body : JSON.stringify(opts.body)),
  };
  let res = await fetch(`${V1}${path}${buildQuery(opts.query)}`, init);
  if (res.status === 401 && !opts.skipRefresh && !path.startsWith("/auth/login") && !path.startsWith("/auth/refresh")) {
    const ok = await tryRefresh();
    if (ok) {
      res = await fetch(`${V1}${path}${buildQuery(opts.query)}`, {
        ...init,
        credentials: "include",
        headers: authHeaders({
          ...(opts.body !== undefined && !(opts.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
        }),
      });
    }
  }
  if (res.status === 401 && !path.startsWith("/auth/login") && !path.startsWith("/auth/refresh")) {
    window.dispatchEvent(new CustomEvent("tf:unauthorized"));
  }
  if (!res.ok) throw await parseError(res);
  if (res.status === 204) return undefined as T;
  if (opts.responseType === "blob") return (await res.blob()) as unknown as T;
  if (opts.responseType === "text") return (await res.text()) as unknown as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const get = <T>(path: string, query?: RequestOptions["query"]) => request<T>(path, { query });
const post = <T>(path: string, body?: unknown, opts?: Partial<RequestOptions>) => request<T>(path, { method: "POST", body, ...opts });
const patch = <T>(path: string, body?: unknown) => request<T>(path, { method: "PATCH", body });
const put = <T>(path: string, body?: unknown) => request<T>(path, { method: "PUT", body });
const del = <T>(path: string) => request<T>(path, { method: "DELETE" });

export type LoginResult = {
  token: string;
  access_token: string;
  refresh_token: string;
  expires_in: number;
  active_org_id: number;
  user: Me;
};

function persistLogin(result: LoginResult): void {
  setToken(result.token);
  if (result.active_org_id) setOrgHeader(result.active_org_id);
}

export const authApi = {
  async login(email: string, password: string, mfa_code?: string, org_id?: number): Promise<LoginResult> {
    const res = await request<LoginResult>("/auth/login", {
      method: "POST",
      body: { email, password, ...(mfa_code ? { mfa_code } : {}), ...(org_id ? { org_id } : {}) },
      skipRefresh: true,
    });
    persistLogin(res);
    return res;
  },
  async logout(allSessions = false): Promise<void> {
    try {
      // The refresh cookie is revoked server-side (logout reads the HttpOnly cookie).
      await post("/auth/logout", { all_sessions: allSessions }, { skipRefresh: true });
    } catch { /* logout is best-effort locally; cookie is cleared by the response when reachable */ }
    clearSession();
  },
  async refresh(): Promise<boolean> { return tryRefresh(); },
};

export const api = {
  me: () => get<Me>("/me"),
  updateMe: (body: { name?: string; phone?: string | null; locale?: string }) => patch<Me>("/me", body),
  mfaEnroll: () => post<{ secret: string; otpauth_uri: string; next: string }>("/auth/mfa/enroll"),
  mfaVerify: (code: string) => post<{ enabled: boolean; recovery_codes: string[]; note: string }>("/auth/mfa/verify", { code }),
  mfaDisable: (password: string, code: string) => post<{ enabled: boolean }>("/auth/mfa/disable", { password, code }),
  passwordResetRequest: (email: string) => post<{ ok: boolean; message: string }>("/auth/password-reset/request", { email }),
  passwordResetConfirm: (token: string, new_password: string) => post<{ ok: boolean }>("/auth/password-reset/confirm", { token, new_password }),
  acceptInvitation: (body: { token: string; password: string; name?: string }) =>
    post<{
      ok: boolean; email?: string; org?: { id: number; name: string; slug: string };
      org_id?: number; role?: string; memberships?: unknown[];
    }>("/auth/invitations/accept", body),

  orgCurrent: () => get<Organization>("/orgs/current"),
  patchOrg: (body: { name?: string; timezone?: string; country?: string }) => patch<Organization>("/orgs/current", body),
  farms: () => get<Farm[]>("/farms"),
  farm: (id: number) => get<Farm>(`/farms/${id}`),
  createFarm: (body: Record<string, unknown>) => post<Farm>("/farms", body),
  updateFarm: (id: number, body: Record<string, unknown>) => patch<Farm>(`/farms/${id}`, body),
  archiveFarm: (id: number) => del<{ ok: boolean }>(`/farms/${id}`),
  farmZones: (farmId: number) => get<Zone[]>(`/farms/${farmId}/zones`),
  zone: (id: number) => get<Zone>(`/zones/${id}`),
  createZone: (farmId: number, body: Record<string, unknown>) => post<Zone>(`/farms/${farmId}/zones`, body),
  updateZone: (id: number, body: Record<string, unknown>) => patch<Zone>(`/zones/${id}`, body),
  archiveZone: (id: number) => del<{ ok: boolean }>(`/zones/${id}`),
  allZones: () => get<Zone[]>("/zones"),
  officerZones: () => get<OfficerZone[]>("/officer/zones"),

  members: () => get<Member[]>("/members"),
  invitations: () => get<Invitation[]>("/invitations"),
  createInvitation: (body: { email: string; role: string; farm_ids: number[]; expires_hours?: number }) =>
    post<Invitation>("/invitations", body),
  cancelInvitation: (id: number) => del<{ ok: boolean }>(`/invitations/${id}`),
  updateMember: (id: number, body: { role?: string; status?: string; farm_ids?: number[] }) => patch<Member>(`/members/${id}`, body),
  revokeMember: (id: number) => post<{ ok: boolean }>(`/members/${id}/revoke`),

  platformStaff: () => get<PlatformStaff[]>("/platform/staff"),
  platformCustomerFarms: (id: number) => get<PlatformFarmRef[]>(`/platform/customers/${id}/farms`),
  platformCustomers: () => get<Organization[]>("/platform/customers"),
  platformCustomer: (id: number) => get<Organization>(`/platform/customers/${id}`),
  createCustomer: (body: Record<string, unknown>) => post<Organization>("/platform/customers", body),
  platformCustomerStatus: (id: number, status: string, reason?: string) =>
    post<Organization>(`/platform/customers/${id}/status`, { status, reason }),
  platformPlan: (id: number, body: Record<string, unknown>) => post<Organization>(`/platform/customers/${id}/plan`, body),
  platformAssistant: (id: number, enabled: boolean, reason: string) =>
    post<Organization>(`/platform/customers/${id}/assistant`, { enabled, reason }),
  platformCompleteClosure: (id: number) => post<{ status: string; data_policy: string }>(`/platform/customers/${id}/closure/complete`),
  fleetHealth: () => get<FleetHealth>("/platform/fleet-health"),
  deadLetters: () => get<DeadLetter[]>("/platform/dead-letters"),
  replayDeadLetter: (id: number, reason: string) =>
    post<{ ok: boolean; replayed: boolean; dead_letter_id: number; result: Record<string, unknown> }>(`/platform/dead-letters/${id}/replay`, { reason }),
  serviceGrants: () => get<ServiceGrant[]>("/service-grants"),
  createGrant: (body: { org_id: number; user_id?: number; farm_id?: number; scope: string; reason: string; hours: number }) =>
    post<ServiceGrant>("/service-grants", body),
  revokeGrant: (id: number) => post<{ ok: boolean }>(`/service-grants/${id}/revoke`),

  auditEvents: (params?: { action?: string; limit?: number; cursor?: number }) =>
    get<{ items: AuditEvent[]; next_cursor: number | null }>("/audit-events", params),
  reportOverview: () => get<ReportOverview>("/reports/overview"),
  exports: () => get<ExportJob[]>("/exports"),
  createExport: (body: { type: string; format: string; farm_ids?: number[]; zone_ids?: number[]; hours?: number; include_audit?: boolean }) =>
    post<ExportJob>("/exports", body),
  async downloadExport(job: ExportJob): Promise<void> {
    const filename = `trustfarm-${job.scope && typeof job.scope.type === "string" ? job.scope.type : "export"}-${job.id}.${job.format}`;
    const res = await fetch(`${V1}/exports/${job.id}/download`, { headers: authHeaders(), credentials: "include" });
    if (!res.ok) throw await parseError(res);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  },
  requestClosure: (confirmation: string, reason: string) => post<{ status: string; closure_effective_at: string; note: string }>("/orgs/current/closure/request", { confirmation, reason }),
  cancelClosure: () => post<{ status: string }>("/orgs/current/closure/cancel"),

  supportTickets: () => get<SupportTicket[]>("/support/tickets"),
  createTicket: (body: { subject: string; description: string; category?: string; priority?: string }) =>
    post<SupportTicket>("/support/tickets", body),
  updateTicket: (id: number, body: Record<string, unknown>) => patch<SupportTicket>(`/support/tickets/${id}`, body),

  platformDevices: () => get<Device[]>("/platform/devices"),
  registerDevice: (body: { serial_uid: string; model?: string; hardware_revision?: string; firmware_version?: string; warranty_start?: string; warranty_end?: string }) =>
    post<Device>("/platform/devices", body),
  provisioningToken: (body: { farm_id: number; zone_id?: number; device_id?: number; work_order_id?: number; expires_minutes?: number }) =>
    post<{ id: number; token: string; expires_at: string; farm_id: number; zone_id: number | null; note: string }>("/provisioning/tokens", body),
  provisioningClaim: (body: { token: string; serial_uid: string; firmware_version?: string; hardware_revision?: string }) =>
    post<ClaimResponse>("/provisioning/claim", body),
  devices: () => get<Device[]>("/devices"),
  device: (id: number) => get<Device>(`/devices/${id}`),
  deviceHealth: (id: number) => get<Device & { last_reading_at: string | null; health_note: string }>(`/devices/${id}/health`),
  deviceHistory: (id: number) => get<DeviceHistoryItem[]>(`/devices/${id}/history`),
  rotateCredential: (id: number) =>
    post<{ device_id: number; username: string; password: string; client_id: string; note: string }>(`/devices/${id}/rotate-credential`, {}),
  revokeDevice: (id: number, reason: string, status: string) => post<Device>(`/devices/${id}/revoke`, { reason, status }),
  assignDevice: (id: number, zone_id: number, reason?: string) => post<Device>(`/devices/${id}/assign`, { zone_id, reason }),

  zoneStatus: (id: number) => get<ZoneStatus>(`/zones/${id}/status`),
  zoneReadings: (id: number, hours = 24) => get<ZoneReading[]>(`/zones/${id}/readings`, { hours }),
  zoneTrustHistory: (id: number, hours = 24) =>
    get<Array<{ ts: string; level: string; score: number; flags: TrustFlag[] }>>(`/zones/${id}/trust-history`, { hours }),
  zoneRecommendations: (id: number, limit = 50) =>
    get<Array<{ id: number; ts: string; need: string; forecast_soil: number | null; irrigate: boolean; advice: string; reason: string; model_version: string }>>(
      `/zones/${id}/recommendations`, { limit },
    ),
  postZoneTelemetry: (id: number, body: Record<string, unknown>) => post<{ ok: boolean; reading_id?: number; duplicate?: boolean }>(`/zones/${id}/telemetry`, body),
  zoneProfile: (id: number) => get<ZoneProfile>(`/zones/${id}/profile`),
  putZoneProfile: (id: number, body: Record<string, unknown>) => put<ZoneProfile>(`/zones/${id}/profile`, body),
  zoneWeather: (farmId: number, refresh = false) =>
    get<{ farm_id: number; source: string; ts: string; cached: boolean; stale?: boolean; note?: string; payload: any }>(`/farms/${farmId}/weather`, { refresh: refresh || undefined }),

  alerts: (params?: { status?: string; severity?: string; limit?: number }) => get<Alert[]>("/alerts", params),
  ackAlert: (id: number) => post<Alert>(`/alerts/${id}/acknowledge`, {}),
  resolveAlert: (id: number, resolution_note?: string) => post<Alert>(`/alerts/${id}/resolve`, { resolution_note }),
  assignAlert: (id: number, user_id: number | null) => post<Alert>(`/alerts/${id}/assign`, { user_id }),

  notifications: (params?: { unread_only?: boolean; limit?: number }) =>
    get<{ items: NotificationItem[]; unread: number }>("/notifications", params),
  readNotification: (id: number) => post<{ ok: boolean }>(`/notifications/${id}/read`, {}),
  readAllNotifications: () => post<{ ok: boolean }>("/notifications/read-all", {}),
  notificationPrefs: () => get<NotificationPrefs>("/notifications/preferences"),
  putNotificationPrefs: (body: NotificationPrefs) => put<NotificationPrefs>("/notifications/preferences", body),
  pushConfig: () => get<PushConfig>("/push/config"),
  pushDevices: () => get<{ items: PushDevice[]; active: number; max_devices: number }>("/push/devices"),
  registerPushDevice: (body: Record<string, unknown>) => post<PushDevice>("/push/devices", body),
  revokePushDevice: (id: number) => del<{ ok: boolean }>(`/push/devices/${id}`),

  tasks: (status?: string) => get<Task[]>("/tasks", status ? { status } : undefined),
  createTask: (body: Record<string, unknown>) => post<Task>("/tasks", body),
  updateTask: (id: number, body: Record<string, unknown>) => patch<Task>(`/tasks/${id}`, body),
  taskUpdates: (id: number) => get<TaskUpdate[]>(`/tasks/${id}/updates`),
  addTaskUpdate: (id: number, body: string) => post<TaskUpdate>(`/tasks/${id}/updates`, { body }),

  workOrders: () => get<WorkOrder[]>("/work-orders"),
  createWorkOrder: (body: Record<string, unknown>) => post<WorkOrder>("/work-orders", body),
  updateWorkOrder: (id: number, body: Record<string, unknown>) => patch<WorkOrder>(`/work-orders/${id}`, body),

  equipment: () => get<Equipment[]>("/equipment"),
  createEquipment: (body: Record<string, unknown>) => post<Equipment>("/equipment", body),
  updateEquipment: (id: number, body: Record<string, unknown>) => patch<Equipment>(`/equipment/${id}`, body),

  cropCycles: () => get<CropCycle[]>("/crop-cycles"),
  createCropCycle: (body: Record<string, unknown>) => post<CropCycle>("/crop-cycles", body),
  harvests: () => get<Harvest[]>("/harvests"),
  createHarvest: (body: Record<string, unknown>) => post<Harvest>("/harvests", body),
  resourceLogs: () => get<ResourceLog[]>("/resource-logs"),
  createResourceLog: (body: Record<string, unknown>) => post<ResourceLog>("/resource-logs", body),

  conversations: (params?: { archived?: boolean; q?: string }) => get<Conversation[]>("/conversations", params),
  conversation: (id: number) => get<Conversation>(`/conversations/${id}`),
  createConversation: (body: { type: string; name?: string; description?: string; farm_id?: number; participant_user_ids: number[] }) =>
    post<Conversation>("/conversations", body),
  updateConversation: (id: number, body: { name?: string; description?: string; avatar_color?: string }) =>
    patch<Conversation>(`/conversations/${id}`, body),
  addParticipant: (id: number, userId: number) => post<Conversation>(`/conversations/${id}/participants`, { user_id: userId }),
  removeParticipant: (id: number, userId: number) => del<{ ok: boolean }>(`/conversations/${id}/participants/${userId}`),
  setConversationState: (id: number, body: { muted?: boolean; pinned?: boolean; archived?: boolean }) =>
    put<Conversation>(`/conversations/${id}/state`, body),
  chatContacts: () => get<ChatContact[]>("/chat/contacts"),
  messages: (id: number, params?: { limit?: number; before_id?: number; after_id?: number; q?: string }) =>
    get<ChatMessage[]>(`/conversations/${id}/messages`, params),
  sendMessage: (id: number, body: { body: string; reply_to_id?: number; client_msg_id?: string }) =>
    post<ChatMessage>(`/conversations/${id}/messages`, body),
  editMessage: (conversationId: number, messageId: number, body: string) =>
    patch<ChatMessage>(`/conversations/${conversationId}/messages/${messageId}`, { body }),
  markConversationRead: (id: number, lastMessageId?: number) =>
    post<{ ok: boolean; last_read_message_id: number }>(`/conversations/${id}/read`,
      lastMessageId !== undefined ? { last_message_id: lastMessageId } : {}),
  deleteMessage: (conversationId: number, messageId: number) =>
    del<{ ok: boolean; message: ChatMessage }>(`/conversations/${conversationId}/messages/${messageId}`),
  toggleReaction: (conversationId: number, messageId: number, emoji: string) =>
    post<{ message_id: number; added: boolean; reactions: ChatReaction[] }>(
      `/conversations/${conversationId}/messages/${messageId}/reactions`, { emoji }),
  toggleStar: (conversationId: number, messageId: number) =>
    post<{ message_id: number; starred: boolean }>(`/conversations/${conversationId}/messages/${messageId}/star`, {}),
  togglePin: (conversationId: number, messageId: number) =>
    post<{ message_id: number; pinned: boolean }>(`/conversations/${conversationId}/messages/${messageId}/pin`, {}),
  conversationPins: (conversationId: number) => get<ChatMessage[]>(`/conversations/${conversationId}/pins`),
  forwardMessage: (conversationId: number, messageId: number, conversationIds: number[]) =>
    post<{ ok: boolean; created: Array<{ conversation_id: number; message: ChatMessage }> }>(
      `/conversations/${conversationId}/messages/${messageId}/forward`, { conversation_ids: conversationIds }),
  searchMessages: (q: string, limit = 30) => get<ChatSearchHit[]>("/chat/search", { q, limit }),
  starredMessages: () => get<ChatSearchHit[]>("/chat/starred"),
  async uploadAttachment(
    conversationId: number,
    file: Blob,
    opts: { filename: string; kind: "image" | "file" | "voice" | "video"; caption?: string; durationMs?: number;
            replyToId?: number; clientMsgId?: string; contentType?: string },
  ): Promise<ChatMessage> {
    // Raw binary upload with metadata in the query string: avoids multipart parsing and
    // keeps bytes under our own fetch/refresh path.
    const qs = buildQuery({
      filename: opts.filename, kind: opts.kind, caption: opts.caption || undefined,
      duration_ms: opts.durationMs, reply_to_id: opts.replyToId, client_msg_id: opts.clientMsgId,
    });
    const send = async () => fetch(`${V1}/conversations/${conversationId}/attachments${qs}`, {
      method: "POST",
      credentials: "include",
      headers: authHeaders({ "Content-Type": opts.contentType || file.type || "application/octet-stream" }),
      body: file,
    });
    let res = await send();
    if (res.status === 401 && await tryRefresh()) res = await send();
    if (!res.ok) throw await parseError(res);
    return (await res.json()) as ChatMessage;
  },
  async fetchAttachmentBlob(attachmentId: number): Promise<Blob> {
    const send = async () => fetch(`${V1}/attachments/${attachmentId}`, {
      credentials: "include", headers: authHeaders({ Accept: "*/*" }),
    });
    let res = await send();
    if (res.status === 401 && await tryRefresh()) res = await send();
    if (!res.ok) throw await parseError(res);
    return res.blob();
  },
  iceConfig: () => get<IceConfig>("/chat/ice-config"),
  startCall: (conversationId: number, kind: "audio" | "video") =>
    post<CallSession>(`/conversations/${conversationId}/calls`, { kind }),
  getCall: (callId: number) => get<CallSession>(`/calls/${callId}`),
  conversationCalls: (conversationId: number) => get<CallSession[]>(`/conversations/${conversationId}/calls`),
  acceptCall: (callId: number) => post<CallSession>(`/calls/${callId}/accept`, {}),
  declineCall: (callId: number) => post<CallSession>(`/calls/${callId}/decline`, {}),
  endCall: (callId: number) => post<CallSession>(`/calls/${callId}/end`, {}),

  assistantStatus: () => get<AssistantStatus>("/assistant/status"),
  assistantModels: () => get<{ provider: string; configured: boolean; configured_model: string | null; available_models: string[]; discovered: boolean; note: string }>("/assistant/models"),
  assistantUsage: () => get<{ user: AssistantUsage; org: AssistantUsage; limits: Record<string, number>; recent?: Array<Record<string, unknown>> }>("/assistant/usage"),
  assistantThreads: (q?: string) => get<AssistantThread[]>("/assistant/threads", q ? { q } : undefined),
  renameAssistantThread: (id: number, title: string) => patch<AssistantThread>(`/assistant/threads/${id}`, { title }),
  createAssistantThread: (body: { title?: string; farm_ids?: number[]; zone_ids?: number[] }) => post<AssistantThread>("/assistant/threads", body),
  assistantThread: (id: number) => get<AssistantThreadDetail>(`/assistant/threads/${id}`),
  assistantMessages: (id: number) => get<AssistantMessage[]>(`/assistant/threads/${id}/messages`),
  archiveAssistantThread: (id: number) => del<{ ok: boolean }>(`/assistant/threads/${id}`),
  postAssistantMessage: (id: number, content: string) =>
    post<{
      thread_id: number; user_message_id: number;
      assistant_message: AssistantMessage;
      mode: string; degraded: boolean; reason: string; advisory_only: boolean; disclaimer: string;
    }>(`/assistant/threads/${id}/messages`, { content }),
  assistantFeedback: (messageId: number, feedback: string, note?: string) =>
    post<{ ok: boolean; id: number; feedback: string }>(`/assistant/messages/${messageId}/feedback`, { feedback, note }),

  async streamAssistantMessage(
    threadId: number,
    content: string,
    handlers: {
      onStart?: (data: Record<string, unknown>) => void;
      onDelta?: (text: string) => void;
      onDone?: (data: Record<string, unknown>) => void;
      onError?: (message: string) => void;
    },
    signal?: AbortSignal,
  ): Promise<void> {
    let res = await fetch(`${V1}/assistant/threads/${threadId}/messages/stream`, {
      method: "POST",
      credentials: "include",
      headers: authHeaders({ "Content-Type": "application/json", Accept: "text/event-stream" }),
      body: JSON.stringify({ content }),
      signal,
    });
    if (res.status === 401) {
      const refreshed = await tryRefresh();
      if (refreshed) {
        res = await fetch(`${V1}/assistant/threads/${threadId}/messages/stream`, {
          method: "POST",
          credentials: "include",
          headers: authHeaders({ "Content-Type": "application/json", Accept: "text/event-stream" }),
          body: JSON.stringify({ content }),
          signal,
        });
      }
    }
    if (!res.ok) throw await parseError(res);
    if (!res.body) throw new ApiError("Streaming is not supported by this browser", 0);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const dispatch = (block: string) => {
      let event = "message";
      const dataLines: string[] = [];
      for (const rawLine of block.split("\n")) {
        const line = rawLine.replace(/\r$/, "");
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) return;
      let data: Record<string, unknown> = {};
      try { data = JSON.parse(dataLines.join("\n")) as Record<string, unknown>; } catch { return; }
      if (event === "start") handlers.onStart?.(data);
      else if (event === "delta") handlers.onDelta?.(String(data.text ?? ""));
      else if (event === "done") handlers.onDone?.(data);
      else if (event === "error") handlers.onError?.(String(data.message ?? "Assistant stream failed"));
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx = buffer.indexOf("\n\n");
      while (idx >= 0) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (block.trim()) dispatch(block);
        idx = buffer.indexOf("\n\n");
      }
    }
    if (buffer.trim()) dispatch(buffer);
  },
};

export type { Alert, ChatReaction, AssistantMessage, AssistantStatus, AssistantThread, AssistantThreadDetail, AssistantUsage, AuditEvent, ChatMessage, ClaimResponse, Conversation, CropCycle, DeadLetter, Device, DeviceHistoryItem, EnergyDecision, Equipment, ExportJob, Farm, FleetHealth, Harvest, Invitation, Me, Member, NotificationItem, NotificationPrefs, OfficerZone, Organization, ReportOverview, ResourceLog, ServiceGrant, SupportTicket, Task, TaskUpdate, TrustFlag, TrustInfo, WorkOrder, Zone, ZoneProfile, ZoneReading, ZoneStatus };
