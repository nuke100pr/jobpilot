// Load test for the read paths people hit most: the board, search, "today"
// and the extension's lookup. Run against a database seeded with
// `pnpm db:seed --load 500` (100k applications) and DEV_LOGIN=true.
//
//   k6 run scripts/k6/api-load.js
//   k6 run -e API=https://api.example.com -e VUS=50 scripts/k6/api-load.js
import http from "k6/http";
import { check } from "k6";

const API = __ENV.API || "http://localhost:4000";

export const options = {
  scenarios: {
    board: { executor: "constant-vus", vus: Number(__ENV.VUS || 20), duration: __ENV.DURATION || "30s" },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{name:board}": ["p(95)<150"],
    "http_req_duration{name:search}": ["p(95)<150"],
    "http_req_duration{name:pending}": ["p(95)<150"],
    "http_req_duration{name:lookup}": ["p(95)<100"],
  },
};

// One session per synthetic user from the load seed.
export function setup() {
  const tokens = [];
  for (let i = 1; i <= 50; i++) {
    const res = http.post(`${API}/auth/dev-login`, JSON.stringify({ email: `load${i}@jobpilot.dev` }), { headers: { "content-type": "application/json" } });
    tokens.push(res.json("token"));
  }
  return { tokens };
}

export default function (data) {
  const token = data.tokens[(__VU - 1) % data.tokens.length];
  const params = (name) => ({ headers: { authorization: `Bearer ${token}` }, tags: { name } });
  const r1 = http.get(`${API}/applications?status=applied&limit=50`, params("board"));
  const r2 = http.get(`${API}/applications?q=razorpay%20sde&limit=20`, params("search"));
  const r3 = http.get(`${API}/pending?days=7`, params("pending"));
  const r4 = http.get(`${API}/jobs/lookup?url=${encodeURIComponent("https://www.linkedin.com/jobs/view/1234567890/")}`, params("lookup"));
  check(r1, { "board 200": (r) => r.status === 200 });
  check(r2, { "search 200": (r) => r.status === 200 });
  check(r3, { "pending 200": (r) => r.status === 200 });
  check(r4, { "lookup 200": (r) => r.status === 200 });
}
