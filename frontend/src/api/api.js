import axios from "axios";
import {
  cachedFetch,
  invalidateResourceCache,
  CACHE_KEYS,
} from "./resourceCache";

// ── Base URL logic ────────────────────────────────────────────────────────────
const BASE_URL = import.meta.env.VITE_API_URL
  ? `${import.meta.env.VITE_API_URL.replace(/\/+$/, "")}/api`
  : "/api";

const client = axios.create({
  baseURL: BASE_URL,
  headers: { "Content-Type": "application/json" },
});

// ── Request interceptor — always attach JWT if present ────────────────────────
client.interceptors.request.use(
  (cfg) => {
    const token = sessionStorage.getItem("sy_token");
    if (token) {
      cfg.headers = cfg.headers || {};
      cfg.headers["Authorization"] = `Bearer ${token}`;
    }
    return cfg;
  },
  (err) => Promise.reject(err),
);

// ── Response interceptor — unwrap data, handle 401 globally ──────────────────
client.interceptors.response.use(
  (res) => res.data,
  (err) => {
    const status = err.response?.status;
    const message = err.response?.data?.error || err.message;

    // Token expired or invalid → clear storage and reload to login
    // Public embed pages must not be bounced to /login.
    if (status === 401) {
      const onEmbed = window.location.pathname.includes("/embed/");
      if (!onEmbed) {
        sessionStorage.removeItem("sy_token");
        sessionStorage.removeItem("sy_user");
        try {
          localStorage.removeItem("sy_token");
          localStorage.removeItem("sy_user");
        } catch {
          /* ignore */
        }
        if (!window.location.pathname.includes("/login")) {
          window.location.href = "/login";
        }
      }
    }

    return Promise.reject(new Error(message));
  },
);

// ── Auth ──────────────────────────────────────────────────────────────────────
export const login = (username, password) =>
  client.post("/auth/login", { username, password });

// ── Helpers — list APIs may return a bare array (legacy) or
// { items, total, page, limit } when ?page=&limit= is passed.
export function unwrapList(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.items)) return data.items;
  return [];
}

export function listMeta(data, fallbackLen = 0) {
  if (data && typeof data === "object" && !Array.isArray(data) && Array.isArray(data.items)) {
    return {
      items: data.items,
      total: Number(data.total) || data.items.length,
      page: Number(data.page) || 1,
      limit: Number(data.limit) || data.items.length || 25,
    };
  }
  const items = Array.isArray(data) ? data : [];
  return {
    items,
    total: fallbackLen || items.length,
    page: 1,
    limit: items.length || 25,
  };
}

function withQuery(path, params = {}) {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v === undefined || v === null || v === "") return;
    qs.set(k, String(v));
  });
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}

// ── Master list ───────────────────────────────────────────────────────────────
export const getMaster = (params) => {
  const p = params || {};
  const hasFilters = Object.keys(p).some(
    (k) => p[k] !== undefined && p[k] !== null && p[k] !== "",
  );
  // Only cache the unfiltered full list used by most pages.
  if (hasFilters) return client.get(withQuery("/master", p));
  return cachedFetch(CACHE_KEYS.master, () => client.get("/master"), 120_000);
};
export const addMaterial = (data) =>
  client.post("/master", data).then((r) => {
    invalidateResourceCache(CACHE_KEYS.master);
    return r;
  });
export const updateMaterial = (id, data) =>
  client.put(`/master/${id}`, data).then((r) => {
    invalidateResourceCache(CACHE_KEYS.master);
    return r;
  });
export const setMaterialActive = (id, active) =>
  client.patch(`/master/${id}/active`, { active }).then((r) => {
    invalidateResourceCache(CACHE_KEYS.master);
    return r;
  });
export const bulkMaster = (materials) =>
  client.post("/master/bulk", { materials }).then((r) => {
    invalidateResourceCache(CACHE_KEYS.master);
    return r;
  });
/** Display-only Live Stock sub category — does not change type/category. */
export const assignSubCategory = (ids, subCategory) =>
  client.post("/master/assign-sub-category", { ids, subCategory }).then((r) => {
    invalidateResourceCache(CACHE_KEYS.master);
    return r;
  });
export const deleteMaterial = (id) =>
  client.delete(`/master/${id}`).then((r) => {
    invalidateResourceCache(CACHE_KEYS.master);
    return r;
  });

/** Past material names on inward+outward (for fixing renames done before sync). */
export const getStockMaterialNameValues = () =>
  client.get("/master/stock-name-values");

export const renameStockMaterialNames = (from, to) =>
  client.post("/master/rename-stock-names", { from, to });

// ── Inward ────────────────────────────────────────────────────────────────────
export const getInward = (params) => client.get(withQuery("/inward", params || {}));
export const getInwardNameValues = (field) =>
  client.get(withQuery("/inward/name-values", { field }));
export const renameInwardNames = (field, from, to) =>
  client.post("/inward/rename-names", { field, from, to });
function bustStockSummary(result) {
  invalidateResourceCache(CACHE_KEYS.stockSummary);
  return result;
}
export const addInward = (data) =>
  client.post("/inward", data).then(bustStockSummary);
export const bulkInward = (entries) =>
  client.post("/inward/bulk", { entries }).then(bustStockSummary);
export const updatePrice = (id, price) =>
  client.patch(`/inward/${id}`, { price }).then(bustStockSummary);
export const updateInward = (id, data) =>
  client.put(`/inward/${id}`, data).then(bustStockSummary);
export const deleteInward = (id) =>
  client.delete(`/inward/${id}`).then(bustStockSummary);

// ── Outward ───────────────────────────────────────────────────────────────────
export const getOutward = (params) => client.get(withQuery("/outward", params || {}));

export const getStockSummary = () =>
  cachedFetch(
    CACHE_KEYS.stockSummary,
    () => client.get("/stock/summary"),
    60_000,
  );
export const getReceivedByPo = () => client.get("/stock/received-by-po");

// Public Live Stock embed (optional key if EMBED_STOCK_TOKEN is set on server)
export const getEmbedStockSummary = (key) =>
  client.get(withQuery("/embed/stock-summary", key ? { key } : {}));
export const getEmbedMaster = (key) =>
  client.get(withQuery("/embed/master", key ? { key } : {}));

export const addOutward = (data) =>
  client.post("/outward", data).then(bustStockSummary);
export const bulkOutward = (entries) =>
  client.post("/outward/bulk", { entries }).then(bustStockSummary);
export const updateOutward = (id, data) =>
  client.put(`/outward/${id}`, data).then(bustStockSummary);
export const deleteOutward = (id) =>
  client.delete(`/outward/${id}`).then(bustStockSummary);

// ── Users ─────────────────────────────────────────────────────────────────────
export const getUsers = (params) => client.get(withQuery("/users", params || {}));
export const saveUser = (data) => client.post("/users", data);
export const updateUser = (username, data) => client.patch(`/users/${encodeURIComponent(username)}`, data);
export const deleteUser = (username) => client.delete(`/users/${username}`);
/** Admin sets a new hashed password (plaintext is never stored or returned). */
export const setUserPassword = (username, password) =>
  client.patch(`/users/${username}/password`, { password });

// ── Purchase requests ────────────────────────────────────────────────────────
export const getPurchaseRequests = (params) =>
  client.get(withQuery("/purchase-requests", params || {}));
export const createPurchaseRequest = (data) =>
  client.post("/purchase-requests", data);
export const updatePurchaseRequest = (id, data) =>
  client.put(`/purchase-requests/${id}`, data);
export const deletePurchaseRequest = (id) =>
  client.delete(`/purchase-requests/${id}`);
export const setPurchaseRequestStatus = (id, data) =>
  client.patch(`/purchase-requests/${id}/status`, data);
export const savePrItemPrices = (id, items) =>
  client.patch(`/purchase-requests/${id}/item-prices`, { items });

// ── Purchase orders ──────────────────────────────────────────────────────────
export const getPONextNumber = () => client.get("/purchase-orders/next-number");

export const getPurchaseOrders = (params) =>
  client.get(withQuery("/purchase-orders", params || {}));

export const getPurchaseOrdersByPR = (prId) =>
  client.get(withQuery("/purchase-orders", { prId }));

export const getPurchaseOrderByNumber = (poNumber) =>
  client.get(`/purchase-orders/by-number/${encodeURIComponent(poNumber)}`);

export const getPurchaseOrderById = (id) =>
  client.get(`/purchase-orders/${encodeURIComponent(id)}`);

export const getPendingInwardPOs = () => client.get("/purchase-orders/pending-inward");

export const getPoMatching = () => client.get("/purchase-orders/po-matching");

export const createPurchaseOrder = (data) => client.post("/purchase-orders", data);

export const resyncPrPoStatus = (prId) =>
  client.post(`/purchase-orders/resync-status/${prId}`);

export const healPendingCreatePOs = () =>
  client.post("/purchase-orders/heal-pending");

export const updatePurchaseOrder = (id, data) => client.patch(`/purchase-orders/${id}`, data);

export const deletePurchaseOrder = (id) => client.delete(`/purchase-orders/${id}`);

export const getPurchaseOrderActivity = (id) => client.get(`/purchase-orders/${id}/activity`);

// ── Job orders ───────────────────────────────────────────────────────────────
export const getJobOrders = (params) =>
  client.get(withQuery("/job-orders", params || {}));

export const getJobOrder = (id) => client.get(`/job-orders/${id}`);

export const getJobOrderNameValues = (field, params = {}) =>
  client.get(withQuery("/job-orders/name-values", { field, ...params }));

export const renameJobOrderNames = (field, from, to, params = {}) =>
  client.post("/job-orders/rename-names", { field, from, to, ...params });

export const updateJobOrderQcStage = (id, data) =>
  client.patch(`/job-orders/${id}/qc-stage`, data);

export const acknowledgeJobOrder = (id, data) =>
  client.patch(`/job-orders/${id}/vendor-ack`, data);

export const receiveJobOrder = (id, data) =>
  client.patch(`/job-orders/${id}/receive`, data);

// ── Job-order vendors (powder coating / fabrication master) ────────
export const getJobOrderVendors = (params) =>
  client.get(withQuery("/job-order-vendors", params || {}));

export const addJobOrderVendor = (data) =>
  client.post("/job-order-vendors", data);

export const updateJobOrderVendor = (id, data) =>
  client.put(`/job-order-vendors/${id}`, data);

export const deleteJobOrderVendor = (id, hard = false) =>
  client.delete(
    hard ? `/job-order-vendors/${id}?hard=1` : `/job-order-vendors/${id}`,
  );

// ── Inward vendors (supplier master for inward entry) ──────────────────
export const getInwardVendors = (params) =>
  client.get(withQuery("/inward-vendors", params || {}));

export const addInwardVendor = (data) => client.post("/inward-vendors", data);

export const updateInwardVendor = (id, data) =>
  client.put(`/inward-vendors/${id}`, data);

export const deleteInwardVendor = (id, hard = false) =>
  client.delete(
    hard ? `/inward-vendors/${id}?hard=1` : `/inward-vendors/${id}`,
  );