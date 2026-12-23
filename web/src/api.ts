const BASE = import.meta.env.VITE_API_URL ?? "/api";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export type User = {
  id: number;
  email: string;
  name: string | null;
  role: "farmer" | "officer" | "admin";
  farm_id: number | null;
};

export type Zone = {
  id: number;
  name: string;
  farm_id: number;
  farm: string;
  crop: string | null;
};

export type Flag = { code: string; message: string };

export type Trust = { ts?: string; level: "Green" | "Amber" | "Red"; score: number; flags: Flag[] };

export type Status = {
  reading: null | {
    ts: string;
    soil1: number;
    soil2: number;
    temp: number;
    hum: number;
    rain: number;
    flow: number;
    batt_v: number | null;
    batt_soc: number;
    gen_w: number;
    load_w: number;
  };
  trust: null | Trust;
  recommendation: null | {
    ts?: string;
    advice: string;
    reason: string;
    need: string | null;
    forecast_soil: number | null;
    irrigate: boolean;
  };
  energy: null | { mode: string; irrigation_ok: boolean; message: string; surplus_w: number };
};

export type Point = {
  ts: string;
  soil1: number;
  soil2: number;
  temp: number;
  hum: number;
  rain: number;
  flow: number;
  batt_soc: number;
  gen_w: number;
  load_w: number;
};

export type Alert = {
  id: number;
  zone_id: number | null;
  ts: string;
  severity: string;
  message: string;
  acknowledged?: boolean;
};

export type OfficerZone = {
  zone_id: number;
  zone: string;
  farm_id: number;
  last_seen: string | null;
  trust: "Green" | "Amber" | "Red" | null;
  score: number | null;
  flags: Flag[];
  batt_soc: number | null;
};

let token: string | null = localStorage.getItem("tf_token");
export const setToken = (t: string | null) => {
  token = t;
  if (t) localStorage.setItem("tf_token", t);
  else localStorage.removeItem("tf_token");
};
export const hasToken = () => !!token;

async function req<T>(path: string, opts: RequestInit = {}): Promise<T> {
  let r: Response;
  try {
    r = await fetch(BASE + path, {
      ...opts,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(opts.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError("Cannot reach the TrustFarm API. Check that the service is running.", 0);
  }
  if (r.status === 401) {
    setToken(null);
    window.dispatchEvent(new Event("tf:unauthorized"));
  }
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    const detail = typeof data?.detail === "string" ? data.detail : r.statusText;
    throw new ApiError(detail || "Request failed", r.status);
  }
  return r.json() as Promise<T>;
}

export const api = {
  login: (email: string, password: string) =>
    req<{ token: string; user: User }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  me: () => req<User>("/me"),
  zones: () => req<Zone[]>("/zones"),
  status: (id: number) => req<Status>(`/zones/${id}/status`),
  readings: (id: number, hours = 24) => req<Point[]>(`/zones/${id}/readings?hours=${hours}`),
  alerts: () => req<Alert[]>("/alerts"),
  officerZones: () => req<OfficerZone[]>("/officer/zones"),
  users: () => req<User[]>("/admin/users"),
  createUser: (u: { email: string; name: string; password: string; role: string; farm_id: number | null }) =>
    req<User>("/admin/users", { method: "POST", body: JSON.stringify(u) }),
};
