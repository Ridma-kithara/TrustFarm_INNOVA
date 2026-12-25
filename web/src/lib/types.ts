export type Role =
  | "platform_owner" | "platform_admin" | "support_agent" | "technician"
  | "owner" | "admin" | "farm_manager" | "field_employee" | "viewer" | "guest_consultant"
  | string;

export type MembershipSummary = {
  org_id: number;
  org_name: string;
  org_slug: string;
  org_type: "platform" | "customer" | string;
  org_status: string;
  role: Role;
  membership_id: number;
};

export type Me = {
  id: number;
  email: string;
  name: string | null;
  role: string;
  farm_id: number | null;
  status: string;
  locale: string;
  mfa_enabled: boolean;
  phone?: string | null;
  active_org: { id: number; name: string; slug: string; type: "platform" | "customer" | string };
  membership_role: Role;
  permissions: string[];
  farm_ids: number[] | null;
  data_access: boolean;
  assistant_enabled: boolean;
  unread_notifications: number;
  memberships: MembershipSummary[];
};

export type TrustLevel = "Green" | "Amber" | "Red" | string;
export type TrustFlag = { code: string; message: string };
export type TrustInfo = { id?: number; ts?: string; level: TrustLevel; score: number; flags: TrustFlag[]; engine_version?: string };

export type ZoneReading = {
  id?: number;
  ts: string;
  received_at?: string;
  device_id?: number | null;
  soil1: number | null;
  soil2: number | null;
  temp: number | null;
  hum: number | null;
  rain?: number | null;
  flow?: number | null;
  batt_v?: number | null;
  batt_soc: number | null;
  gen_w: number | null;
  load_w: number | null;
};

export type Recommendation = {
  id?: number;
  ts?: string;
  need?: string;
  forecast_soil?: number | null;
  irrigate: boolean;
  advice: string;
  reason: string;
  model_version?: string;
};

export type EnergyDecision = {
  ts?: string;
  mode: string;
  irrigation_ok: boolean;
  message: string;
  surplus_w?: number;
  gen_w?: number;
  load_w?: number;
  batt_soc?: number;
};

export type ZoneStatus = {
  zone: { id: number; name: string; farm_id: number; farm: string; crop: string | null };
  reading: ZoneReading | null;
  trust: TrustInfo | null;
  recommendation: Recommendation | null;
  energy: EnergyDecision | null;
  device: { id: number; serial_uid: string; status: string; last_seen_at: string | null } | null;
  advisory_only: boolean;
};

export type Farm = {
  id: number;
  org_id?: number;
  name: string;
  location: string | null;
  crop: string | null;
  district: string | null;
  address?: string | null;
  latitude: number | null;
  longitude: number | null;
  timezone: string;
  status: string;
  created_at?: string;
  updated_at?: string;
  zone_count?: number;
  zones?: Zone[];
};

export type Zone = {
  id: number;
  org_id?: number;
  farm_id: number;
  name: string;
  area_ha: number | null;
  soil_type: string | null;
  status: string;
  farm?: string | null;
  crop?: string | null;
  location?: string | null;
  created_at?: string;
  profile?: ZoneProfile | null;
};

export type ZoneProfile = {
  id: number;
  zone_id?: number;
  version: number;
  soil_thresholds: { high_below?: number; medium_below?: number; wilting?: number };
  irrigation_rules: Record<string, unknown>;
  sensor_calibration: Record<string, unknown>;
  model_profile: string;
  advisory_only: boolean;
  created_at?: string;
};

export type OfficerZone = {
  zone_id: number;
  zone: string;
  farm_id: number;
  last_seen: string | null;
  trust: TrustLevel | null;
  score: number | null;
  flags: TrustFlag[];
  batt_soc: number | null;
  advice: string | null;
};

export type Alert = {
  id: number;
  org_id: number;
  zone_id: number | null;
  device_id: number | null;
  ts: string;
  severity: "info" | "warning" | "critical" | string;
  code: string;
  message: string;
  status: "open" | "acknowledged" | "resolved" | string;
  acknowledged: boolean;
  acknowledged_by: number | null;
  acknowledged_at: string | null;
  resolved_by: number | null;
  resolved_at: string | null;
  assigned_to: number | null;
  last_seen_at: string | null;
};

export type NotificationItem = {
  id: number;
  type: string;
  severity?: string;
  title: string;
  body: string | null;
  resource_type: string | null;
  resource_id: string | null;
  read_at: string | null;
  created_at: string;
};

export type NotificationPrefs = {
  alert_severity_min: string;
  quiet_hours: Record<string, unknown>;
  categories?: Record<string, boolean>;
  timezone?: string;
  email_enabled: boolean;
  push_enabled: boolean;
  sms_enabled: boolean;
};

export type PushDevice = {
  id: number;
  platform: "web" | "android" | "ios" | string;
  device_name: string | null;
  enabled: boolean;
  revoked: boolean;
  revoked_at: string | null;
  locale: string | null;
  timezone: string | null;
  failure_count: number;
  last_seen_at: string | null;
  last_success_at: string | null;
  last_failure_at: string | null;
  created_at: string | null;
};

export type PushConfig = {
  web_push: { enabled: boolean; vapid_public_key: string | null };
  platforms: Record<string, { provider: string; configured: boolean }>;
  push_enabled: boolean;
  categories: string[];
  worker_running: boolean;
};

export type Task = {
  id: number;
  org_id: number;
  farm_id: number;
  farm_name: string | null;
  zone_id: number | null;
  zone_name: string | null;
  title: string;
  description: string | null;
  assignee_membership_id: number | null;
  assignee_name: string | null;
  assignee_email: string | null;
  created_by: number;
  due_at: string | null;
  priority: "low" | "normal" | "high" | "urgent" | string;
  status: "open" | "in_progress" | "done" | "cancelled" | string;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
};

export type TaskUpdate = { id: number; body: string; author_name: string | null; author_user_id: number | null; created_at: string };

export type WorkOrder = {
  id: number;
  org_id: number;
  farm_id: number;
  farm_name: string | null;
  type: string;
  status: string;
  assignee_user_id: number | null;
  assignee_name: string | null;
  scheduled_for: string | null;
  completed_at: string | null;
  notes: string | null;
  checklist: unknown[];
  created_by: number;
  created_at: string;
};

export type Device = {
  id: number;
  org_id: number | null;
  serial_uid: string;
  model: string;
  hardware_revision: string | null;
  firmware_version: string | null;
  status: string;
  health: string;
  blocklisted: boolean;
  blocklist_reason: string | null;
  last_seen_at: string | null;
  minutes_since_seen: number | null;
  warranty_start: string | null;
  warranty_end: string | null;
  calibration: Record<string, unknown>;
  assignment: {
    id: number;
    zone_id: number;
    farm_id: number | null;
    zone_name: string | null;
    farm_name: string | null;
    installed_at: string | null;
  } | null;
  created_at: string;
  latest_reading?: { ts: string; soil1: number | null; soil2: number | null; temp: number | null; hum: number | null; batt_soc: number | null } | null;
  last_reading_at?: string | null;
  health_note?: string;
};

export type DeviceHistoryItem = {
  id: number;
  zone_id: number;
  zone_name: string | null;
  installed_at: string | null;
  removed_at: string | null;
  reason: string | null;
};

export type ClaimResponse = {
  device: Device;
  mqtt: { username: string; password: string; client_id: string; telemetry_topic: string; host?: string; port?: number };
  note?: string;
};

export type Member = {
  id: number;
  org_id: number;
  user_id: number;
  email: string | null;
  name: string | null;
  user_status: string | null;
  mfa_enabled: boolean;
  role: Role;
  role_label: string;
  status: string;
  joined_at: string | null;
  created_at: string | null;
  farm_ids: number[];
};

export type Invitation = {
  id: number;
  email: string;
  role: Role;
  farm_ids: number[];
  expires_at: string | null;
  accepted_at: string | null;
  created_at?: string;
  invite_token?: string;
  note?: string;
};

export type Organization = {
  id: number;
  name: string;
  slug: string;
  type: "platform" | "customer" | string;
  status: string;
  timezone: string;
  country: string | null;
  assistant_enabled: boolean;
  settings: Record<string, any>;
  created_at: string;
  archived_at: string | null;
  subscription?: {
    plan_code: string;
    status: string;
    payment_status: string;
    started_at: string | null;
    ends_at: string | null;
    entitlements: Record<string, any>;
  } | null;
  entitlements?: Record<string, any>;
  usage?: { farms: number; zones: number; members: number; devices: number };
  owner_invite_token?: string;
  member_count?: number;
  open_alerts?: number;
  device_count?: number;
  active_grants?: number;
};

export type AuditEvent = {
  id: number;
  org_id: number | null;
  actor_user_id: number | null;
  actor_type: string;
  action: string;
  resource_type: string | null;
  resource_id: string | null;
  metadata: Record<string, any>;
  created_at: string;
};

export type ReportOverview = {
  generated_at: string;
  farms: number;
  zones: number;
  devices: number;
  open_alerts: number;
  unresolved_critical: number;
  readings_24h: number;
  trust_distribution: { Green: number; Amber: number; Red: number };
  energy_modes: Record<string, number>;
  zone_summaries: Array<{
    zone_id: number;
    zone_name: string;
    farm_id: number;
    farm_name: string | null;
    last_reading_at: string | null;
    soil1: number | null;
    soil2: number | null;
    batt_soc: number | null;
    trust_level: TrustLevel | null;
    trust_score: number | null;
    advice: string | null;
  }>;
  tasks_open: number;
  note?: string;
};

export type ExportJob = {
  id: number;
  status: string;
  format: string;
  row_count: number;
  checksum: string;
  expires_at: string | null;
  created_at?: string;
  requested_by?: number;
  scope?: Record<string, unknown>;
  download_url?: string;
};

export type CropCycle = {
  id: number;
  farm_id: number;
  zone_id: number | null;
  zone_name: string | null;
  crop_name: string;
  variety: string | null;
  planting_date: string | null;
  expected_harvest: string | null;
  status: string;
  notes: string | null;
  created_at: string;
};

export type Harvest = {
  id: number;
  farm_id: number;
  zone_id: number | null;
  crop_name: string;
  quantity_kg: number;
  grade: string | null;
  harvested_at: string;
  notes: string | null;
  created_at: string;
};

export type ResourceLog = {
  id: number;
  farm_id: number;
  zone_id: number | null;
  resource_type: string;
  quantity: number;
  unit: string;
  product_name: string | null;
  applied_at: string;
  notes: string | null;
};

export type Equipment = {
  id: number;
  farm_id: number | null;
  name: string;
  category: string;
  serial: string | null;
  quantity: number;
  status: string;
  purchase_ref: string | null;
  created_at: string;
};

export type ChatParticipant = {
  user_id: number;
  name: string;
  role: string;
  online: boolean;
  joined_at?: string | null;
  can_remove?: boolean;
};

export type Conversation = {
  id: number;
  farm_id: number | null;
  farm_name?: string | null;
  type: string;
  name: string | null;
  title: string;
  description: string | null;
  avatar_color: string | null;
  created_by: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  last_message: {
    id: number; body: string; kind: string; created_at: string;
    sender_user_id: number | null; sender_name: string; deleted: boolean;
  } | null;
  unread: number;
  muted: boolean;
  pinned: boolean;
  pinned_at: string | null;
  archived: boolean;
  is_owner: boolean;
  participants: ChatParticipant[];
  member_count: number;
  can_manage: boolean;
};

export type ChatAttachment = {
  id: number;
  filename: string;
  mime: string;
  size_bytes: number;
  kind: "image" | "file" | "voice" | "video" | string;
  duration_ms: number | null;
  scan_status: string;
  checksum: string;
};

export type ChatReaction = { emoji: string; count: number; mine: boolean; user_ids: number[] };

export type ChatReadReceipt = { user_id: number; name: string; at: string | null };

export type ChatMessage = {
  id: number;
  conversation_id: number;
  sender_user_id: number | null;
  sender_name: string;
  body: string;
  kind: string;
  reply_to_id: number | null;
  reply_to?: { id: number; sender_user_id: number | null; sender_name: string; body: string; kind: string; deleted: boolean } | null;
  created_at: string;
  edited_at?: string | null;
  deleted_at?: string | null;
  deleted?: boolean;
  client_msg_id?: string | null;
  forwarded_from_id?: number | null;
  starred?: boolean;
  pinned?: boolean;
  reactions?: ChatReaction[];
  attachments?: ChatAttachment[];
  read_by?: ChatReadReceipt[];
  meta?: Record<string, unknown>;
};

export type ChatContact = {
  user_id: number;
  membership_id: number;
  name: string;
  role: string;
  role_label: string;
  platform_staff: boolean;
  online: boolean;
};

export type ChatSearchHit = {
  conversation_id: number;
  conversation_title: string;
  conversation_type: string;
  message: ChatMessage;
};

export type CallParticipant = {
  user_id: number;
  name: string;
  status: string;
  joined_at: string | null;
  left_at: string | null;
  online: boolean;
};

export type CallSession = {
  id: number;
  conversation_id: number;
  conversation_title: string | null;
  kind: string;
  status: string;
  initiator_id: number;
  initiator_name: string;
  created_at: string;
  accepted_at: string | null;
  started_at: string | null;
  ended_at: string | null;
  ended_by: number | null;
  my_status: string | null;
  participants: CallParticipant[];
};

export type IceConfig = {
  ice_servers: RTCIceServer[];
  stun_configured: boolean;
  turn_configured: boolean;
  note: string;
};

export type SupportTicket = {
  id: number;
  org_id: number;
  created_by: number;
  subject: string;
  description: string;
  category: string;
  priority: string;
  status: string;
  assigned_to: number | null;
  first_response_due_at: string | null;
  resolution_due_at: string | null;
  first_responded_at: string | null;
  breached_at: string | null;
  pause_reason: string | null;
  complaint_flag: boolean;
  complaint_outcome: string | null;
  root_cause_code: string | null;
  created_at: string;
  resolved_at: string | null;
};

export type ServiceGrant = {
  id: number;
  org_id: number;
  user_id: number;
  user_email: string | null;
  farm_id: number | null;
  scope: string;
  reason: string;
  status: string;
  starts_at: string;
  ends_at: string;
  revoked_at: string | null;
  approved_by: number;
  created_by: number;
  work_order_id: number | null;
  active: boolean;
};

export type PlatformStaff = {
  user_id: number;
  email: string | null;
  name: string | null;
  role: string;
  role_label: string;
};

export type PlatformFarmRef = {
  id: number;
  name: string;
  location: string | null;
  status: string;
  zone_count: number;
};

export type DeadLetter = {
  id: number;
  org_id: number | null;
  device_uid: string | null;
  topic: string | null;
  error: string | null;
  payload_excerpt: string | null;
  received_at: string;
  replayed_at: string | null;
};

export type FleetHealth = {
  generated_at: string;
  customers_total: number;
  customers_active: number;
  customers_suspended: number;
  devices_total: number;
  devices_active: number;
  devices_seen_24h: number;
  devices_offline_est: number;
  open_alerts_total: number;
  open_work_orders: number;
  open_tickets: number;
  customers: Array<{ id: number; name: string; slug: string; status: string; assistant_enabled: boolean }>;
  note: string;
};

export type AssistantStatus = {
  org_enabled: boolean;
  org_status: string;
  subscription: { plan_code: string; status: string; assistant_enabled: boolean } | null;
  provider: { configured: boolean; provider: string; model?: string | null; detail?: string; key_source?: string | null };
  usage: AssistantUsage;
  /** Null for roles without `assistant.use` — org-wide usage is hidden from limited roles. */
  org_usage_today: AssistantUsage | null;
  limits: { daily_requests_per_user: number; daily_tokens_per_org: number; max_message_chars: number; timeout_seconds: number };
  advisory_only: boolean;
  safety_notice: string;
  note: string;
};

export type AssistantUsage = {
  period: string;
  requests: number;
  tokens_in: number;
  tokens_out: number;
  estimated_cost_cents: number;
  limit_state: string;
};

export type AssistantThread = {
  id: number;
  title: string;
  scope: { farm_ids?: number[]; zone_ids?: number[] };
  created_at: string;
  archived_at: string | null;
  last_message?: { role: string; content: string; created_at: string } | null;
  message_count?: number;
};

export type AssistantCitation = {
  type: string;
  zone_id?: number;
  zone_name?: string;
  farm_id?: number;
  ts?: string | null;
  trust_level?: string | null;
  freshness?: string;
};

export type AssistantMessage = {
  id: number;
  role: "user" | "assistant";
  content: string;
  citations?: AssistantCitation[];
  provider_meta?: {
    provider?: string;
    model?: string | null;
    degraded?: boolean;
    reason?: string;
    attempts?: number;
    partial?: boolean;
  };
  tokens_in?: number;
  tokens_out?: number;
  feedback?: string | null;
  feedback_note?: string | null;
  created_at: string;
};

export type AssistantThreadDetail = AssistantThread & { messages: AssistantMessage[]; org_enabled: boolean };
