import http from "k6/http";
import { check, sleep } from "k6";

// Synthetic read-path load profile for TrustFarm (PERF-01 evidence; budgets await D33).
// Env: BASE_URL, API_TOKEN (synthetic QA tenant), FARM_ID, ZONE_ID.
const BASE = __ENV.BASE_URL || "http://localhost:8000";
const TOKEN = __ENV.API_TOKEN;
const FARM_ID = __ENV.FARM_ID;
const ZONE_ID = __ENV.ZONE_ID;
const AUTH = { Authorization: `Bearer ${TOKEN}` };

export const options = {
  scenarios: {
    api_read_load: {
      executor: "ramping-vus",
      startVUs: 1,
      stages: [
        { duration: "10s", target: 20 },
        { duration: "40s", target: 20 },
        { duration: "10s", target: 0 },
      ],
      gracefulRampDown: "5s",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    checks: ["rate>0.99"],
    "http_req_duration{endpoint:status}": ["p(95)<500"],
    "http_req_duration{endpoint:readings}": ["p(95)<1000"],
    "http_req_duration{endpoint:farms}": ["p(95)<500"],
    http_req_duration: ["p(95)<2500"],
  },
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max"],
};

export default function () {
  const calls = [
    { name: "health", url: `${BASE}/health`, headers: {} },
    { name: "me", url: `${BASE}/me`, headers: AUTH },
    { name: "farms", url: `${BASE}/farms`, headers: AUTH },
    { name: "zones", url: `${BASE}/farms/${FARM_ID}/zones`, headers: AUTH },
    { name: "status", url: `${BASE}/zones/${ZONE_ID}/status`, headers: AUTH },
    { name: "readings", url: `${BASE}/zones/${ZONE_ID}/readings?hours=24`, headers: AUTH },
    { name: "alerts", url: `${BASE}/alerts`, headers: AUTH },
  ];
  for (const c of calls) {
    const res = http.get(c.url, { headers: c.headers, tags: { endpoint: c.name } });
    check(res, { "status 200": (r) => r.status === 200 });
  }
  sleep(0.2);
}
