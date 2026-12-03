import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  getJobOrder,
  getJobOrders,
  receiveJobOrder,
  unwrapList,
} from "../api/api";
import { ThFilter } from "../components/ColFilter";
import { useAuth } from "../context/AuthContext";
import { JobOrderReceiveModal, JobOrderViewModal } from "./JobOrder";
import {
  VENDOR_MATERIAL_CATEGORIES,
  vendorMaterialCategory,
  vendorMaterialCategoryLabel,
} from "../utils/jobOrderVendors";
import { buildCascadingColOpts } from "../utils/cascadingFilters";

const RECEIVE_ROLES = ["admin", "store_manager", "store", "purchase", "viewer"];

const EMPTY_COL_FILTERS = {
  challan: [],
  sendFrom: [],
  sendTo: [],
  dcDate: [],
  expected: [],
  delivery: [],
  delay: [],
  orderQty: [],
  ready: [],
  dispatch: [],
  received: [],
  pipeline: [],
};

function filterNameKey(v) {
  return String(v || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function matchesColFilter(selected, value) {
  if (!selected?.length) return true;
  const key = filterNameKey(value);
  return selected.some((s) => filterNameKey(s) === key);
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function round3(n) {
  return Math.round(num(n) * 1000) / 1000;
}

function formatQty(n) {
  const v = round3(n);
  return Number.isFinite(v) ? String(v) : "—";
}

function formatDate(d) {
  if (!d) return "—";
  const [y, m, day] = String(d).slice(0, 10).split("-");
  if (!y || !m || !day) return String(d);
  return `${day}/${m}/${y}`;
}

function parseYmd(value) {
  const raw = String(value || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const [y, m, d] = raw.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function receiptReceivedDate(receipt) {
  if (receipt?.receivedDate) return String(receipt.receivedDate).slice(0, 10);
  if (receipt?.at) return String(receipt.at).slice(0, 10);
  return "";
}

/** Latest material receive date on this item line (yyyy-mm-dd). */
function itemDeliveryDate(item) {
  let best = "";
  for (const receipt of item?.receipts || []) {
    const day = receiptReceivedDate(receipt);
    if (day && (!best || day > best)) best = day;
  }
  return best;
}

/** Delivery − expected in whole days. Positive = late. */
function calcDelayDays(expectedDate, deliveryDate) {
  const expected = parseYmd(expectedDate);
  const delivery = parseYmd(deliveryDate);
  if (!expected || !delivery) return null;
  return Math.round((delivery - expected) / 86400000);
}

function delayDaysLabel(days) {
  if (days == null || !Number.isFinite(days)) return "—";
  if (days === 0) return "On time";
  if (days > 0) return `${days}d late`;
  return `${Math.abs(days)}d early`;
}

function jobTypeLabel(type) {
  return type === "fabrication" ? "Fabrication" : "Powder Coating";
}

function jobTypeShort(type) {
  return type === "fabrication" ? "Fab" : "PC";
}

/** Case/whitespace key so "Fusion Metal" and "FUSION METAL" collapse in filters. */
function vendorKey(name) {
  return String(name || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function dedupeVendorNames(names) {
  const map = new Map();
  for (const raw of names || []) {
    const display = String(raw || "").trim().replace(/\s+/g, " ");
    if (!display || display === "—") continue;
    const key = display.toLowerCase();
    if (!map.has(key)) map.set(key, display);
  }
  return [...map.values()];
}

function isVendorAcknowledged(order) {
  return !!String(order?.vendorExpectedDate || "").trim();
}

function submittedReadyQty(item) {
  const total = (item?.qcRounds || []).reduce((sum, round) => {
    if (round.origin === "rework") return sum;
    return sum + num(round.readyQty);
  }, 0);
  return round3(total);
}

function pendingQcQty(item) {
  const total = (item?.qcRounds || []).reduce((sum, round) => {
    if (round.status !== "pending") return sum;
    return sum + num(round.readyQty);
  }, 0);
  return round3(total);
}

function reworkQty(item) {
  const rejected = (item?.qcRounds || []).reduce((sum, round) => {
    if (round.status !== "inspected") return sum;
    return sum + num(round.rejectedQty);
  }, 0);
  const sentBack = (item?.qcRounds || []).reduce((sum, round) => {
    if (round.origin !== "rework") return sum;
    return sum + num(round.readyQty);
  }, 0);
  return Math.max(0, round3(rejected - sentBack));
}

function scrapQty(item) {
  const total = (item?.qcRounds || []).reduce((sum, round) => {
    if (round.status !== "inspected") return sum;
    return sum + num(round.scrapQty);
  }, 0);
  return round3(total);
}

function readyToDispatchQty(item) {
  const total = (item?.qcRounds || []).reduce((sum, round) => {
    if (round.status !== "inspected") return sum;
    return sum + num(round.dispatchQty);
  }, 0);
  return round3(total);
}

function receivableNow(item) {
  const dispatchLeft = Math.max(0, readyToDispatchQty(item) - num(item?.receivedQty));
  const orderLeft = Math.max(0, num(item?.qty) - num(item?.receivedQty));
  return round3(Math.min(dispatchLeft, orderLeft));
}

function itemPipelineStatus(item, order) {
  const orderQty = num(item?.qty);
  const ready = submittedReadyQty(item);
  const pending = pendingQcQty(item);
  const rework = reworkQty(item);
  const scrap = scrapQty(item);
  const dispatch = readyToDispatchQty(item);
  const received = num(item?.receivedQty);
  // Store already took full qty — don't keep "Awaiting vendor" on old challans.
  if (orderQty > 0 && received >= orderQty - 0.001) return "Fully received";
  if (order?.status === "received") return "Fully received";
  if (!isVendorAcknowledged(order)) return "Awaiting vendor receive";
  if (pending > 0.001) return "With QC";
  if (rework > 0.001) return "Rework open";
  if (scrap > 0.001 && pending <= 0.001 && rework <= 0.001 && receivableNow(item) <= 0.001) {
    return "Rejected (scrap)";
  }
  if (receivableNow(item) > 0.001) return "Ready to receive";
  if (dispatch > 0.001 && received < dispatch - 0.001) return "Ready to dispatch";
  if (orderQty > 0 && ready >= orderQty - 0.001) return "Inspection complete";
  if (ready > 0.001) return "In process";
  return "Waiting for vendor qty";
}

function receiveStatus(order) {
  const status = order?.status || "issued";
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function normalize(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function lineMetrics(order, item, itemIndex) {
  const orderQty = num(item?.qty);
  const ready = submittedReadyQty(item);
  const pending = pendingQcQty(item);
  const dispatch = readyToDispatchQty(item);
  const rework = reworkQty(item);
  const scrap = scrapQty(item);
  const received = num(item?.receivedQty);
  const receivable = receivableNow(item);
  const expectedDate = String(order.vendorExpectedDate || "").trim().slice(0, 10);
  const deliveryDate = itemDeliveryDate(item);
  const delayDays = calcDelayDays(expectedDate, deliveryDate);
  const categoryLabel = vendorMaterialCategoryLabel(order.vendorName) || "—";
  const sendFromName = String(order.sendFromName || "").trim() || "—";
  const vendorName = String(order.vendorName || "").trim() || "—";
  return {
    key: `${order._id}-${itemIndex}`,
    orderId: order._id,
    srNo: order.srNo,
    date: order.date,
    dcDateLabel: formatDate(order.date),
    jobType: order.jobType === "fabrication" ? "fabrication" : "powder_coating",
    sendFromName,
    vendorName,
    sendToName: vendorName,
    categoryLabel,
    vehicleNo: order.vehicleNo || "",
    expectedDate,
    expectedLabel: expectedDate ? formatDate(expectedDate) : "—",
    deliveryDate,
    deliveryLabel: deliveryDate ? formatDate(deliveryDate) : "—",
    delayDays,
    delayLabel: delayDaysLabel(delayDays),
    acknowledged: isVendorAcknowledged(order),
    receiveStatus: receiveStatus(order),
    orderStatus: order.status || "issued",
    description: String(item?.description || "").trim() || "—",
    process: item?.process || "",
    projectName: item?.projectName || "",
    unit: item?.unit || "NOS",
    orderQty,
    ready,
    pending,
    dispatch,
    rework,
    scrap,
    received,
    receivable,
    balance: Math.max(0, round3(orderQty - received)),
    pipeline: itemPipelineStatus(item, order),
  };
}

function isFullyDelivered(line) {
  return (
    line.orderStatus === "received"
    || (line.orderQty > 0 && line.received >= line.orderQty - 0.001)
  );
}

function isPartialDelivered(line) {
  if (isFullyDelivered(line)) return false;
  return (
    line.orderStatus === "partial"
    || (line.received > 0.001 && line.balance > 0.001)
  );
}

function lineMatchesKpi(line, kpiId) {
  if (kpiId === "total") return true;
  // Vendor has not confirmed / received the challan yet.
  if (kpiId === "waiting_vendor") {
    return !line.acknowledged && !isFullyDelivered(line);
  }
  // Vendor received it; work ongoing (nothing waiting at QC / ready to take / rework).
  if (kpiId === "in_process") {
    return (
      line.acknowledged
      && !isFullyDelivered(line)
      && line.received <= 0.001
      && line.pending <= 0.001
      && line.receivable <= 0.001
      && line.rework <= 0.001
    );
  }
  if (kpiId === "pending_qc") return line.pending > 0.001;
  // QC-approved qty ready for factory/site to receive.
  if (kpiId === "ready_dispatch") return line.receivable > 0.001;
  if (kpiId === "partial") return isPartialDelivered(line);
  if (kpiId === "completed") return isFullyDelivered(line);
  if (kpiId === "rework") return line.rework > 0.001;
  if (kpiId === "rejected") return line.scrap > 0.001;
  return true;
}

/** Aggregate pipeline for a challan from its (possibly filtered) line totals. */
function challanPipelineFromLines(lines, sample) {
  const orderQty = lines.reduce((s, l) => s + num(l.orderQty), 0);
  const ready = lines.reduce((s, l) => s + num(l.ready), 0);
  const pending = lines.reduce((s, l) => s + num(l.pending), 0);
  const rework = lines.reduce((s, l) => s + num(l.rework), 0);
  const scrap = lines.reduce((s, l) => s + num(l.scrap), 0);
  const dispatch = lines.reduce((s, l) => s + num(l.dispatch), 0);
  const received = lines.reduce((s, l) => s + num(l.received), 0);
  const receivable = lines.reduce((s, l) => s + num(l.receivable), 0);
  if (orderQty > 0 && received >= orderQty - 0.001) return "Fully received";
  if (sample?.orderStatus === "received") return "Fully received";
  if (!sample?.acknowledged) return "Awaiting vendor receive";
  if (pending > 0.001) return "With QC";
  if (rework > 0.001) return "Rework open";
  if (scrap > 0.001 && pending <= 0.001 && rework <= 0.001 && receivable <= 0.001) {
    return "Rejected (scrap)";
  }
  if (receivable > 0.001) return "Ready to receive";
  if (dispatch > 0.001 && received < dispatch - 0.001) return "Ready to dispatch";
  if (orderQty > 0 && ready >= orderQty - 0.001) return "Inspection complete";
  if (ready > 0.001) return "In process";
  return "Waiting for vendor qty";
}

function pipelinePillClass(pipeline) {
  if (
    pipeline.includes("Awaiting")
    || pipeline.includes("Rework")
    || pipeline.includes("Rejected")
  ) return "warn";
  if (pipeline.includes("QC") || pipeline.includes("Partial")) return "amber";
  if (pipeline.includes("receive") || pipeline.includes("dispatch")) return "teal";
  if (pipeline.includes("complete") || pipeline.includes("Fully")) return "ok";
  return "";
}

/** One parent row per challan; children are the item lines under that challan. */
function groupLinesByChallan(lines) {
  const map = new Map();
  for (const line of lines || []) {
    const key = String(line.orderId || line.srNo || line.key);
    if (!map.has(key)) {
      map.set(key, {
        key,
        orderId: line.orderId,
        srNo: line.srNo,
        date: line.date,
        dcDateLabel: line.dcDateLabel,
        jobType: line.jobType,
        sendFromName: line.sendFromName,
        sendToName: line.sendToName,
        vendorName: line.vendorName,
        expectedDate: line.expectedDate,
        expectedLabel: line.expectedLabel,
        orderStatus: line.orderStatus,
        acknowledged: line.acknowledged,
        lines: [],
      });
    }
    map.get(key).lines.push(line);
  }

  return [...map.values()]
    .map((g) => {
      const orderQty = round3(g.lines.reduce((s, l) => s + num(l.orderQty), 0));
      const ready = round3(g.lines.reduce((s, l) => s + num(l.ready), 0));
      const dispatch = round3(g.lines.reduce((s, l) => s + num(l.dispatch), 0));
      const received = round3(g.lines.reduce((s, l) => s + num(l.received), 0));
      const receivable = round3(g.lines.reduce((s, l) => s + num(l.receivable), 0));
      let deliveryDate = "";
      let delayDays = null;
      for (const l of g.lines) {
        if (l.deliveryDate && (!deliveryDate || l.deliveryDate > deliveryDate)) {
          deliveryDate = l.deliveryDate;
        }
        if (l.delayDays != null) {
          if (delayDays == null || l.delayDays > delayDays) delayDays = l.delayDays;
        }
      }
      return {
        ...g,
        lineCount: g.lines.length,
        orderQty,
        ready,
        dispatch,
        received,
        receivable,
        deliveryDate,
        deliveryLabel: deliveryDate ? formatDate(deliveryDate) : "—",
        delayDays,
        delayLabel: delayDaysLabel(delayDays),
        pipeline: challanPipelineFromLines(g.lines, g),
      };
    })
    .sort((a, b) => {
      const d = String(b.date || "").localeCompare(String(a.date || ""));
      if (d) return d;
      return String(a.srNo || "").localeCompare(String(b.srNo || ""), undefined, {
        sensitivity: "base",
      });
    });
}

// Card value: "challans" = distinct challans, "lines" = matching item rows (same as table).
const KPI_CARDS = [
  {
    id: "total",
    label: "Total Challan",
    tone: "ink",
    hint: "All job order challans",
    countBy: "challans",
  },
  {
    id: "waiting_vendor",
    label: "Waiting for Vendor Confirmation",
    tone: "rust",
    hint: "Pending vendor receive",
    countBy: "challans",
  },
  {
    id: "in_process",
    label: "In Process",
    tone: "amber",
    hint: "Vendor has received the job order",
    countBy: "challans",
  },
  {
    id: "pending_qc",
    label: "Pending QC",
    tone: "amber",
    hint: "Pending on QC",
    countBy: "lines",
  },
  {
    id: "ready_dispatch",
    label: "Ready to Dispatch",
    tone: "teal",
    hint: "Ready material available to receive",
    countBy: "lines",
  },
  {
    id: "partial",
    label: "Partial Delivered at Factory/Site",
    tone: "amber",
    hint: "Partially received material",
    countBy: "challans",
  },
  {
    id: "completed",
    label: "Fully Delivered at Factory/Site",
    tone: "ink",
    hint: "Fully received material",
    countBy: "challans",
  },
  {
    id: "rework",
    label: "Rework",
    tone: "rust",
    hint: "Items sent back for rework",
    countBy: "lines",
  },
  {
    id: "rejected",
    label: "Reject",
    tone: "rust",
    hint: "Permanently rejected qty",
    countBy: "lines",
  },
];

export default function JobOrderDashboard() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const canReceive = RECEIVE_ROLES.includes(user?.role);
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [jobType, setJobType] = useState("all");
  const [activeKpi, setActiveKpi] = useState("total");
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [vendorFilter, setVendorFilter] = useState("all");
  const [colFilters, setColFilters] = useState(EMPTY_COL_FILTERS);
  const [expandedChallans, setExpandedChallans] = useState(() => new Set());
  const [panelKey, setPanelKey] = useState(0);
  const [viewOrder, setViewOrder] = useState(null);
  const [receiveOrder, setReceiveOrder] = useState(null);
  const [receiveOpening, setReceiveOpening] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const params = jobType === "all" ? {} : { jobType };
      const list = unwrapList(await getJobOrders({ ...params, full: 1 }));
      setOrders(list);
    } catch (e) {
      setErr(e.message || "Could not load job orders");
      setOrders([]);
    } finally {
      setLoading(false);
    }
  }, [jobType]);

  useEffect(() => {
    load();
  }, [load]);

  const lines = useMemo(() => {
    const out = [];
    for (const order of orders) {
      (order.items || []).forEach((item, itemIndex) => {
        out.push(lineMetrics(order, item, itemIndex));
      });
    }
    return out;
  }, [orders]);

  const categoryScopedLines = useMemo(() => {
    if (categoryFilter === "all") return lines;
    return lines.filter(
      (l) => vendorMaterialCategory(l.vendorName) === categoryFilter,
    );
  }, [lines, categoryFilter]);

  const vendors = useMemo(() => {
    const names = categoryScopedLines.map((line) => line.vendorName).filter(Boolean);
    return dedupeVendorNames(names).sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: "base" }),
    );
  }, [categoryScopedLines]);

  // Drop vendor pick if it is outside the selected category.
  useEffect(() => {
    if (vendorFilter === "all") return;
    if (!vendors.some((name) => vendorKey(name) === vendorKey(vendorFilter))) {
      setVendorFilter("all");
    }
  }, [vendors, vendorFilter]);

  // Cards + table share this scope (job type from API load, then category + vendor).
  const scopedLines = useMemo(() => {
    if (vendorFilter === "all") return categoryScopedLines;
    const key = vendorKey(vendorFilter);
    return categoryScopedLines.filter((l) => vendorKey(l.vendorName) === key);
  }, [categoryScopedLines, vendorFilter]);

  const counts = useMemo(() => {
    const out = {};
    for (const card of KPI_CARDS) {
      const matching = scopedLines.filter((l) => lineMatchesKpi(l, card.id));
      if (card.countBy === "lines") {
        out[card.id] = matching.length;
      } else {
        out[card.id] = new Set(matching.map((l) => l.orderId)).size;
      }
    }
    return out;
  }, [scopedLines, categoryFilter, vendorFilter]);

  const filterScopeLabel = useMemo(() => {
    const parts = [];
    if (jobType !== "all") {
      parts.push(jobType === "fabrication" ? "Fabrication" : "Powder Coating");
    }
    if (categoryFilter !== "all") {
      const cat = VENDOR_MATERIAL_CATEGORIES.find((c) => c.id === categoryFilter);
      parts.push(cat?.label || categoryFilter);
    }
    if (vendorFilter !== "all") parts.push(vendorFilter);
    return parts.length ? parts.join(" · ") : "";
  }, [jobType, categoryFilter, vendorFilter]);

  const q = normalize(search);

  const filteredLines = useMemo(() => {
    let list = scopedLines;
    if (q) {
      list = list.filter((l) => {
        const hay = normalize(
          [
            l.description,
            l.projectName,
            l.process,
            l.srNo,
            l.sendFromName,
            l.sendToName,
            l.vendorName,
            l.categoryLabel,
            l.dcDateLabel,
            l.expectedLabel,
            l.deliveryLabel,
            l.delayLabel,
            l.vehicleNo,
            l.pipeline,
          ].join(" "),
        );
        return hay.includes(q);
      });
    }
    if (activeKpi !== "total") {
      list = list.filter((l) => lineMatchesKpi(l, activeKpi));
    }
    if (colFilters.challan.length) {
      list = list.filter((l) => matchesColFilter(colFilters.challan, l.srNo));
    }
    if (colFilters.sendFrom.length) {
      list = list.filter((l) => matchesColFilter(colFilters.sendFrom, l.sendFromName));
    }
    if (colFilters.sendTo.length) {
      list = list.filter((l) => matchesColFilter(colFilters.sendTo, l.sendToName));
    }
    if (colFilters.dcDate.length) {
      list = list.filter((l) => matchesColFilter(colFilters.dcDate, l.dcDateLabel));
    }
    if (colFilters.expected.length) {
      list = list.filter((l) => matchesColFilter(colFilters.expected, l.expectedLabel));
    }
    if (colFilters.delivery.length) {
      list = list.filter((l) => matchesColFilter(colFilters.delivery, l.deliveryLabel));
    }
    if (colFilters.delay.length) {
      list = list.filter((l) => matchesColFilter(colFilters.delay, l.delayLabel));
    }
    if (colFilters.orderQty.length) {
      list = list.filter((l) => matchesColFilter(colFilters.orderQty, formatQty(l.orderQty)));
    }
    if (colFilters.ready.length) {
      list = list.filter((l) => matchesColFilter(colFilters.ready, formatQty(l.ready)));
    }
    if (colFilters.dispatch.length) {
      list = list.filter((l) =>
        matchesColFilter(colFilters.dispatch, l.dispatch ? formatQty(l.dispatch) : "—"),
      );
    }
    if (colFilters.received.length) {
      list = list.filter((l) => matchesColFilter(colFilters.received, formatQty(l.received)));
    }
    if (colFilters.pipeline.length) {
      list = list.filter((l) => matchesColFilter(colFilters.pipeline, l.pipeline));
    }
    return list;
  }, [scopedLines, q, activeKpi, colFilters]);

  const colOpts = useMemo(() => {
    let base = scopedLines.filter((l) => {
      if (activeKpi !== "total" && !lineMatchesKpi(l, activeKpi)) return false;
      return true;
    });
    if (q) {
      base = base.filter((l) => {
        const hay = normalize(
          [
            l.description,
            l.projectName,
            l.process,
            l.srNo,
            l.sendFromName,
            l.sendToName,
            l.vendorName,
            l.categoryLabel,
            l.dcDateLabel,
            l.expectedLabel,
            l.deliveryLabel,
            l.delayLabel,
            l.vehicleNo,
            l.pipeline,
          ].join(" "),
        );
        return hay.includes(q);
      });
    }
    return buildCascadingColOpts(base, colFilters, {
      challan: (l) => l.srNo,
      sendFrom: (l) => l.sendFromName,
      sendTo: (l) => l.sendToName,
      dcDate: (l) => l.dcDateLabel,
      expected: (l) => l.expectedLabel,
      delivery: (l) => l.deliveryLabel,
      delay: (l) => l.delayLabel,
      orderQty: (l) => formatQty(l.orderQty),
      ready: (l) => formatQty(l.ready),
      dispatch: (l) => (l.dispatch ? formatQty(l.dispatch) : "—"),
      received: (l) => formatQty(l.received),
      pipeline: (l) => l.pipeline,
    });
  }, [scopedLines, activeKpi, q, colFilters]);

  const filteredChallanCount = useMemo(
    () => new Set(filteredLines.map((l) => l.orderId)).size,
    [filteredLines],
  );

  const challanGroups = useMemo(
    () => groupLinesByChallan(filteredLines),
    [filteredLines],
  );

  function toggleChallanExpand(orderId) {
    const key = String(orderId);
    setExpandedChallans((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const vendorSummary = useMemo(() => {
    if (!q) return [];
    const map = new Map();
    for (const line of filteredLines) {
      const key = `${line.vendorName}||${line.jobType}||${normalize(line.description)}`;
      if (!map.has(key)) {
        map.set(key, {
          key,
          vendorName: line.vendorName,
          jobType: line.jobType,
          description: line.description,
          unit: line.unit,
          challans: 0,
          orderQty: 0,
          ready: 0,
          pending: 0,
          dispatch: 0,
          rework: 0,
          scrap: 0,
          received: 0,
          receivable: 0,
          balance: 0,
          statuses: new Set(),
        });
      }
      const row = map.get(key);
      row.challans += 1;
      row.orderQty = round3(row.orderQty + line.orderQty);
      row.ready = round3(row.ready + line.ready);
      row.pending = round3(row.pending + line.pending);
      row.dispatch = round3(row.dispatch + line.dispatch);
      row.rework = round3(row.rework + line.rework);
      row.scrap = round3(row.scrap + line.scrap);
      row.received = round3(row.received + line.received);
      row.receivable = round3(row.receivable + line.receivable);
      row.balance = round3(row.balance + line.balance);
      row.statuses.add(line.pipeline);
    }
    return [...map.values()]
      .map((row) => ({
        ...row,
        statusText: [...row.statuses].join(" · "),
      }))
      .sort((a, b) => {
        const v = a.vendorName.localeCompare(b.vendorName, undefined, { sensitivity: "base" });
        if (v) return v;
        return a.description.localeCompare(b.description, undefined, { sensitivity: "base" });
      });
  }, [filteredLines, q]);

  const totals = useMemo(() => {
    return filteredLines.reduce(
      (acc, line) => ({
        orderQty: round3(acc.orderQty + line.orderQty),
        ready: round3(acc.ready + line.ready),
        pending: round3(acc.pending + line.pending),
        dispatch: round3(acc.dispatch + line.dispatch),
        rework: round3(acc.rework + line.rework),
        scrap: round3(acc.scrap + line.scrap),
        received: round3(acc.received + line.received),
        receivable: round3(acc.receivable + line.receivable),
        balance: round3(acc.balance + line.balance),
      }),
      {
        orderQty: 0,
        ready: 0,
        pending: 0,
        dispatch: 0,
        rework: 0,
        scrap: 0,
        received: 0,
        receivable: 0,
        balance: 0,
      },
    );
  }, [filteredLines]);

  function selectKpi(id) {
    // Second click on the same card clears the filter (back to all challans).
    const next = id === activeKpi ? "total" : id;
    if (next === activeKpi) return;
    setActiveKpi(next);
    setPanelKey((k) => k + 1);
  }

  function openOrder(line) {
    const found = orders.find((o) => String(o._id) === String(line.orderId));
    if (found) {
      setViewOrder(found);
      return;
    }
    setViewOrder({
      _id: line.orderId,
      srNo: line.srNo,
      date: line.date,
      jobType: line.jobType,
      vendorName: line.vendorName,
      vendorExpectedDate: line.expectedDate,
      status: line.orderStatus,
      items: [],
    });
  }

  async function openReceive(line) {
    if (!canReceive || receiveOpening) return;
    setReceiveOpening(true);
    setErr("");
    try {
      const found = orders.find((o) => String(o._id) === String(line.orderId));
      const full = await getJobOrder(line.orderId);
      setReceiveOrder(full || found);
    } catch (e) {
      const found = orders.find((o) => String(o._id) === String(line.orderId));
      if (found) {
        setReceiveOrder(found);
      } else {
        setErr(e.message || "Could not open receive dialog");
      }
    } finally {
      setReceiveOpening(false);
    }
  }

  async function handleReceive({
    items,
    receivedBy,
    challanNo,
    receivedDate,
    note,
  }) {
    const order = receiveOrder;
    if (!order?._id) {
      throw new Error(
        "No order selected — please close and reopen the receive dialog.",
      );
    }
    await receiveJobOrder(order._id, {
      items,
      receivedBy,
      challanNo,
      receivedDate,
      note,
    });
    setReceiveOrder(null);
    await load();
  }

  const activeLabel =
    KPI_CARDS.find((c) => c.id === activeKpi)?.label || "Total Challan";

  return (
    <div className="jod page-compact">
      <style>{`
        .jod {
          display: block;
          width: 100% !important;
          max-width: none !important;
          box-sizing: border-box;
          animation: jodIn 0.25s ease;
        }
        @keyframes jodIn {
          from { opacity: 0; transform: translateY(6px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .jod .pagehead {
          width: 100%;
          margin-bottom: 10px;
          align-items: center;
          gap: 8px;
        }
        .jod .pagehead h2 {
          margin: 0;
          font-size: 18px;
          font-weight: 700;
        }
        .jod-toolbar {
          display: grid;
          grid-template-columns: minmax(220px, 1.6fr) repeat(3, minmax(150px, 0.85fr));
          gap: 8px 10px;
          align-items: end;
          width: 100%;
          margin-bottom: 10px;
          padding: 10px 12px;
          box-sizing: border-box;
          background: #fff;
          border: 1px solid var(--line);
          border-radius: 8px;
          box-shadow: 0 1px 2px rgba(28, 26, 22, 0.03);
        }
        .jod-field {
          display: flex;
          flex-direction: column;
          gap: 3px;
          min-width: 0;
          width: 100%;
        }
        .jod-field.grow { min-width: 0; }
        .jod-field label {
          font-size: 10px;
          font-weight: 700;
          letter-spacing: 0.05em;
          text-transform: uppercase;
          color: #8a8270;
          line-height: 1.2;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .jod-field input,
        .jod-field select {
          font: inherit;
          font-size: 12.5px;
          border: 1px solid var(--line);
          border-radius: 6px;
          padding: 0 10px;
          background: #fff;
          color: var(--ink);
          height: 32px;
          min-height: 32px;
          width: 100%;
          box-sizing: border-box;
          appearance: none;
          -webkit-appearance: none;
          line-height: 1.2;
          transition: border-color 0.15s ease, box-shadow 0.15s ease;
        }
        .jod-field select {
          padding-right: 28px;
          background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath fill='%238a8270' d='M1 1l5 5 5-5'/%3E%3C/svg%3E");
          background-repeat: no-repeat;
          background-position: right 10px center;
          cursor: pointer;
        }
        .jod-field input::placeholder {
          color: #a39c8e;
        }
        .jod-field input:hover,
        .jod-field select:hover {
          border-color: #c9c1ad;
        }
        .jod-field input:focus,
        .jod-field select:focus {
          outline: none;
          border-color: var(--teal);
          box-shadow: 0 0 0 2px rgba(31, 92, 82, 0.12);
        }
        .jod-scope {
          margin: 0 0 8px;
          font-size: 12px;
          color: var(--text-2);
          line-height: 1.35;
        }
        .jod-scope strong {
          color: var(--ink);
          font-weight: 650;
        }
        .jod-grid {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
          gap: 8px;
          margin-bottom: 12px;
          width: 100%;
        }
        .jod-card {
          position: relative;
          text-align: left;
          border: 1px solid var(--line);
          border-radius: 8px;
          background: #fff;
          padding: 10px 10px 10px 12px;
          cursor: pointer;
          font-family: inherit;
          color: inherit;
          overflow: visible;
          min-height: 0;
          width: 100%;
          box-sizing: border-box;
          display: flex;
          flex-direction: column;
          gap: 4px;
          transition: border-color 0.16s ease, box-shadow 0.16s ease, background 0.16s ease;
        }
        .jod-card::before {
          content: "";
          position: absolute;
          left: 0; top: 0; bottom: 0;
          width: 3px;
          border-radius: 10px 0 0 10px;
          background: #cfc8b8;
        }
        .jod-card.tone-teal::before { background: var(--teal); }
        .jod-card.tone-rust::before { background: var(--rust); }
        .jod-card.tone-amber::before { background: #c8861b; }
        .jod-card.tone-ink::before { background: var(--ink); }
        .jod-card:hover {
          border-color: #c9c1ad;
          box-shadow: 0 4px 14px rgba(28, 26, 22, 0.05);
        }
        .jod-card.is-active {
          border-color: var(--teal);
          background: linear-gradient(180deg, #f3f8f7 0%, #fff 55%);
          box-shadow: 0 0 0 1px rgba(31, 92, 82, 0.18);
        }
        .jod-card.is-active::before { width: 4px; background: var(--teal); }
        .jod-head-actions {
          display: flex;
          gap: 6px;
          flex-wrap: wrap;
          align-items: center;
        }
        .jod-head-actions .btn {
          height: 30px !important;
          min-height: 30px !important;
          padding: 0 10px !important;
          font-size: 12px !important;
          box-shadow: none !important;
        }
        .jod-card .label {
          font-size: 9.5px;
          font-weight: 700;
          letter-spacing: 0.04em;
          text-transform: uppercase;
          color: #7d7666;
          line-height: 1.3;
          white-space: normal;
          overflow: visible;
          overflow-wrap: break-word;
          word-break: normal;
        }
        .jod-card .value {
          font-size: 20px;
          font-weight: 700;
          line-height: 1.1;
          font-variant-numeric: tabular-nums;
          color: var(--ink);
        }
        .jod-card.tone-teal .value { color: var(--teal-dark); }
        .jod-card.tone-rust .value { color: var(--rust); }
        .jod-card.tone-amber .value { color: #9a3412; }
        .jod-card .hint {
          margin-top: auto;
          font-size: 11px;
          color: var(--text-2);
          line-height: 1.3;
          white-space: normal;
        }
        .jod-panel {
          border: 1px solid var(--line);
          border-radius: 12px;
          background: #fff;
          overflow: visible;
          margin-bottom: 16px;
          width: 100%;
          box-sizing: border-box;
          box-shadow: 0 1px 2px rgba(28, 26, 22, 0.03);
        }
        .jod-panel-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          flex-wrap: wrap;
          padding: 14px 16px;
          border-bottom: 1px solid var(--line);
          background: linear-gradient(180deg, #f8f5ed 0%, #f3efe4 100%);
        }
        .jod-panel-head h3 {
          margin: 0;
          font-size: 15px;
          font-weight: 700;
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .jod-panel-body { animation: jodPanel 0.2s ease; }
        @keyframes jodPanel {
          from { opacity: 0; transform: translateY(5px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .jod-stats {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 10px;
          padding: 14px 16px;
          border-bottom: 1px solid var(--line);
          background: #faf8f2;
        }
        .jod-stat {
          border: 1px solid var(--line);
          border-radius: 8px;
          padding: 10px 12px;
          background: #fff;
        }
        .jod-stat span {
          display: block;
          font-size: 10px;
          font-weight: 700;
          letter-spacing: 0.04em;
          text-transform: uppercase;
          color: #8a8270;
          margin-bottom: 4px;
        }
        .jod-stat strong {
          font-size: 16px;
          font-variant-numeric: tabular-nums;
          color: var(--ink);
        }
        .jod-tablewrap {
          width: 100%;
          overflow-x: hidden;
          overflow-y: visible;
          border-top: 1px solid var(--line);
        }
        .jod-table {
          width: 100%;
          min-width: 0;
          border-collapse: separate;
          border-spacing: 0;
          table-layout: fixed;
          font-size: 12px;
        }
        .jod-table th {
          text-align: left;
          font-size: 9.5px;
          font-weight: 700;
          letter-spacing: 0.04em;
          text-transform: uppercase;
          color: #7a7466;
          padding: 8px 6px;
          border-bottom: 1px solid #e4dfd2;
          background: #f7f4ec;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          line-height: 1.25;
          position: sticky;
          top: 0;
          z-index: 2;
          vertical-align: middle;
        }
        .jod-table td {
          padding: 8px 6px;
          border-bottom: 1px solid #efeae0;
          vertical-align: middle;
          color: var(--ink);
          overflow: hidden;
        }
        .jod-table tr:last-child td { border-bottom: none; }
        .jod-table tbody tr { transition: background 0.12s ease; }
        .jod-table tbody tr:hover { background: #fbfaf6; }
        .jod-table .num {
          text-align: right;
          font-variant-numeric: tabular-nums;
          white-space: nowrap;
          font-weight: 600;
          color: var(--ink);
        }
        .jod-table .jod-date {
          font-variant-numeric: tabular-nums;
          font-size: 12px;
          color: #3f3a32;
          letter-spacing: 0.01em;
          white-space: nowrap;
        }
        .jod-table .jod-challan {
          font-weight: 700;
          font-variant-numeric: tabular-nums;
          letter-spacing: 0.02em;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .jod-challan-row {
          cursor: pointer;
        }
        .jod-challan-row:focus-visible {
          outline: 2px solid #9bbbb3;
          outline-offset: -2px;
        }
        .jod-expand-label {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          max-width: 100%;
          font-weight: 700;
          font-variant-numeric: tabular-nums;
          letter-spacing: 0.02em;
        }
        .jod-chevron {
          display: inline-flex;
          width: 12px;
          flex: 0 0 auto;
          color: #8a8270;
          font-size: 12px;
          line-height: 1;
          transition: transform 0.14s ease;
        }
        .jod-chevron.is-open { transform: rotate(90deg); }
        .jod-line-count {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-width: 18px;
          height: 18px;
          padding: 0 5px;
          border-radius: 999px;
          background: #efeae0;
          color: #5c5648;
          font-size: 10px;
          font-weight: 700;
          line-height: 1;
        }
        .jod-challan-row.is-open td {
          background: #f7f4ec;
          border-bottom-color: #e5dfd2;
        }
        .jod-line-row td {
          background: #fbfaf6;
          font-size: 12.5px;
        }
        .jod-line-row:hover td { background: #f5f2ea; }
        .jod-line-item {
          padding-left: 18px !important;
          white-space: normal;
          overflow: visible;
        }
        .jod-line-indent {
          display: inline-block;
          margin-right: 6px;
          color: #8a8270;
          font-weight: 600;
        }
        .jod-line-meta {
          display: block;
          margin-top: 2px;
          margin-left: 16px;
          font-size: 11px;
          font-weight: 500;
          color: #8a8270;
        }
        .jod-table .jod-vendor {
          font-weight: 600;
          white-space: normal;
          overflow: visible;
          text-overflow: unset;
          overflow-wrap: break-word;
          word-break: normal;
          min-width: 0;
          max-width: none;
          line-height: 1.35;
        }
        .jod-clip {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .jod-table td.jod-party.jod-clip {
          white-space: normal;
          overflow: visible;
          text-overflow: unset;
          overflow-wrap: break-word;
          word-break: normal;
        }
        .jod-m-label::before {
          display: none;
        }
        .jod-item {
          font-weight: 600;
          color: var(--ink);
        }
        .jod-empty {
          padding: 32px 16px;
          text-align: center;
          color: var(--text-2);
          font-size: 13.5px;
        }
        .jod-pill {
          display: inline-flex;
          align-items: center;
          max-width: 100%;
          overflow: visible;
          text-overflow: unset;
          font-size: 10px;
          font-weight: 700;
          letter-spacing: 0.01em;
          padding: 3px 8px;
          border-radius: 999px;
          border: 1px solid transparent;
          background: #f0eee8;
          color: #5c5648;
          white-space: nowrap;
          line-height: 1.3;
          text-align: left;
          overflow-wrap: break-word;
          word-break: normal;
        }
        .jod-pill.warn {
          background: #fff4ec;
          border-color: #f0d2bc;
          color: #9a3412;
        }
        .jod-pill.amber {
          background: #fff8e8;
          border-color: #edd9a8;
          color: #8a5a10;
        }
        .jod-pill.ok {
          background: #eef5f3;
          border-color: #c5ddd6;
          color: #16483f;
        }
        .jod-pill.teal {
          background: #eef6f5;
          border-color: #c3dcd7;
          color: #143e38;
        }
        .jod-table col.jod-c-challan { width: 8%; }
        .jod-table col.jod-c-party { width: 14%; }
        .jod-table col.jod-c-date { width: 7%; }
        .jod-table col.jod-c-delay { width: 7%; }
        .jod-table col.jod-c-qty { width: 4.5%; }
        .jod-table col.jod-c-status { width: 10%; }
        .jod-table col.jod-c-act { width: 140px; }
        .jod-table .jod-party {
          font-weight: 600;
          white-space: normal;
          overflow: visible;
          text-overflow: unset;
          overflow-wrap: break-word;
          word-break: normal;
          min-width: 0;
          max-width: none;
          line-height: 1.35;
        }
        .jod-table th .col-filter-btn,
        .jod-table th button {
          vertical-align: middle;
        }
        .jod-table td.jod-status {
          min-width: 0;
          max-width: none;
        }
        .jod-delay {
          display: inline-flex;
          align-items: center;
          font-size: 11px;
          font-weight: 700;
          font-variant-numeric: tabular-nums;
          padding: 3px 7px;
          border-radius: 6px;
          background: #f0eee8;
          color: #5c5648;
          white-space: nowrap;
        }
        .jod-delay-late {
          background: #fff1eb;
          color: var(--rust);
        }
        .jod-delay-early {
          background: #eef6f3;
          color: var(--teal-dark, var(--teal));
        }
        .jod-delay-ok {
          background: #eef5f3;
          color: #16483f;
        }
        .jod-table th.jod-act-head,
        .jod-table td.jod-act {
          text-align: left;
          padding: 8px 6px;
          width: 140px;
          min-width: 140px;
          max-width: 140px;
          white-space: nowrap;
          border-left: 1px solid #ebe6da;
        }
        .jod-table th.jod-act-head {
          background: #f7f4ec;
          letter-spacing: 0.04em;
        }
        .jod-act-btns {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 5px;
          width: 100%;
          align-items: center;
        }
        .jod-act-btn {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 100%;
          min-height: 28px;
          margin: 0;
          padding: 0 6px;
          border-radius: 7px;
          border: 1px solid transparent;
          font: inherit;
          font-size: 11px;
          font-weight: 650;
          letter-spacing: 0.01em;
          line-height: 1;
          cursor: pointer;
          transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
        }
        .jod-act-btn:disabled {
          opacity: 0.55;
          cursor: not-allowed;
        }
        .jod-act-btn--view {
          background: #fff;
          border-color: #d8d2c4;
          color: #2f4a43;
          box-shadow: 0 1px 0 rgba(28, 26, 22, 0.03);
        }
        .jod-act-btn--view:hover:not(:disabled) {
          background: #f4f8f6;
          border-color: #9bbbb3;
          color: var(--teal-dark, #16483f);
        }
        .jod-act-btn--receive {
          background: var(--teal, #1f5c52);
          border-color: var(--teal, #1f5c52);
          color: #fff;
          box-shadow: 0 1px 2px rgba(31, 92, 82, 0.22);
        }
        .jod-act-btn--receive:hover:not(:disabled) {
          background: var(--teal-dark, #16483f);
          border-color: var(--teal-dark, #16483f);
        }
        .jod-act-slot {
          display: block;
          min-height: 28px;
        }
        /* Laptop: hide Delivery / Delay so Action + Status stay on screen */
        @media (max-width: 1500px) {
          .jod-hide-laptop { display: none !important; }
          .jod-table col.jod-c-challan { width: 9%; }
          .jod-table col.jod-c-party { width: 16%; }
          .jod-table col.jod-c-date { width: 8%; }
          .jod-table col.jod-c-qty { width: 5%; }
          .jod-table col.jod-c-status { width: 12%; }
          .jod-table col.jod-c-act { width: 140px; }
        }
        @media (max-width: 1200px) {
          .jod-table col.jod-c-party { width: 15%; }
          .jod-table col.jod-c-status { width: 11%; }
          .jod-table th,
          .jod-table td { padding: 7px 4px; }
        }
        @media (max-width: 1100px) {
          .jod-toolbar {
            grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
          }
          .jod-field.grow { grid-column: 1 / -1; }
          .jod-grid { grid-template-columns: repeat(2, minmax(200px, 1fr)); }
          .jod-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        }
        @media (max-width: 640px) {
          .jod .pagehead {
            flex-direction: column;
            align-items: stretch;
            gap: 6px;
            margin-bottom: 8px;
          }
          .jod .pagehead h2 { font-size: 15px; }
          .jod-head-actions {
            width: 100%;
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 5px;
          }
          .jod-head-actions .btn {
            width: 100%;
            justify-content: center;
            height: 28px !important;
            min-height: 28px !important;
            padding: 0 6px !important;
            font-size: 11px !important;
          }
          .jod-toolbar {
            grid-template-columns: 1fr 1fr;
            padding: 8px 10px;
            gap: 6px;
            margin-bottom: 8px;
          }
          .jod-field.grow { grid-column: 1 / -1; }
          .jod-field input,
          .jod-field select {
            height: 30px;
            min-height: 30px;
            font-size: 12px;
          }
          .jod-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 6px;
            margin-bottom: 10px;
          }
          .jod-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .jod-card {
            min-height: 0;
            padding: 8px 8px 8px 10px;
            gap: 2px;
          }
          .jod-card .label { font-size: 9px; }
          .jod-card .value { font-size: 18px; }
          .jod-card .hint { font-size: 10.5px; }
          .jod-scope { font-size: 11.5px; margin-bottom: 6px; }
          .jod-panel-head { padding: 10px; }
          .jod-tablewrap {
            overflow-x: auto;
            overflow-y: visible;
            -webkit-overflow-scrolling: touch;
            border-top: 1px solid var(--line);
            background: #fff;
          }
          .jod-table {
            display: table;
            width: 100%;
            min-width: 760px;
            table-layout: fixed;
          }
          .jod-table colgroup,
          .jod-table thead {
            display: table-header-group;
          }
          .jod-table colgroup { display: table-column-group; }
          .jod-table thead { display: table-header-group; }
          .jod-table tbody { display: table-row-group; }
          .jod-table tbody tr.jod-challan-row,
          .jod-table tbody tr.jod-line-row {
            display: table-row;
          }
          .jod-table th,
          .jod-table td {
            padding: 6px 7px;
            font-size: 11.5px;
            vertical-align: middle;
          }
          .jod-table th {
            font-size: 9px;
            letter-spacing: 0.04em;
          }
          .jod-hide-laptop { display: none !important; }
          .jod-table col.jod-c-challan { width: 10%; }
          .jod-table col.jod-c-party { width: 16%; }
          .jod-table col.jod-c-date { width: 9%; }
          .jod-table col.jod-c-qty { width: 6%; }
          .jod-table col.jod-c-status { width: 12%; }
          .jod-table col.jod-c-act { width: 120px; }
          .jod-table th.jod-act-head,
          .jod-table td.jod-act {
            width: 120px;
            min-width: 120px;
            max-width: 120px;
            position: sticky;
            right: 0;
            z-index: 3;
            background: #fff;
            box-shadow: -6px 0 8px -6px rgba(0, 0, 0, 0.12);
          }
          .jod-table th.jod-act-head {
            background: #f7f4ec;
            z-index: 4;
          }
          .jod-challan-row.is-open td.jod-act,
          .jod-line-row td.jod-act {
            background: #f7f4ec;
          }
          .jod-act-btns {
            grid-template-columns: 1fr;
            gap: 5px;
          }
          .jod-act-btn {
            min-height: 28px;
            font-size: 10.5px;
          }
          .jod-act-slot { display: none; }
          .jod-pill {
            white-space: nowrap;
            max-width: 100%;
            overflow: hidden;
            text-overflow: ellipsis;
            border-radius: 999px;
          }
          .jod-table .jod-party,
          .jod-table .jod-vendor,
          .jod-table td.jod-party.jod-clip {
            overflow-wrap: break-word;
            word-break: normal;
            white-space: normal;
            line-height: 1.35;
          }
          .jod-table .jod-challan,
          .jod-table .jod-date {
            white-space: nowrap;
          }
          .jod-line-item {
            padding-left: 12px !important;
          }
          .jod-m-label::before {
            display: none !important;
          }
        }
      `}</style>

      <div className="pagehead">
        <div className="pagehead-text">
          <h2>Job Order Dashboard</h2>
        </div>
        <div className="jod-head-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={load} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => navigate("/job-orders")}
          >
            Powder Coating
          </button>
          <button
            type="button"
            className="btn btn-in btn-sm"
            onClick={() => navigate("/job-orders/fabrication")}
          >
            Fabrication
          </button>
        </div>
      </div>

      {err && <p className="msg err" style={{ marginBottom: 12 }}>{err}</p>}

      {viewOrder && (
        <JobOrderViewModal
          order={viewOrder}
          onClose={() => setViewOrder(null)}
        />
      )}
      {receiveOrder && (
        <JobOrderReceiveModal
          order={receiveOrder}
          onSave={handleReceive}
          onClose={() => setReceiveOrder(null)}
        />
      )}

      <div className="jod-toolbar">
        <div className="jod-field grow">
          <label htmlFor="jod-search">Search item / challan / vendor</label>
          <input
            id="jod-search"
            type="search"
            value={search}
            placeholder="e.g. Strap Clamp, project name, challan no…"
            onChange={(e) => {
              setSearch(e.target.value);
              setPanelKey((k) => k + 1);
            }}
          />
        </div>
        <div className="jod-field">
          <label htmlFor="jod-type">Job type</label>
          <select
            id="jod-type"
            value={jobType}
            onChange={(e) => {
              setJobType(e.target.value);
              setActiveKpi("total");
              setColFilters(EMPTY_COL_FILTERS);
              setPanelKey((k) => k + 1);
            }}
          >
            <option value="all">All types</option>
            <option value="powder_coating">Powder Coating</option>
            <option value="fabrication">Fabrication</option>
          </select>
        </div>
        <div className="jod-field">
          <label htmlFor="jod-category">Category</label>
          <select
            id="jod-category"
            value={categoryFilter}
            onChange={(e) => {
              setCategoryFilter(e.target.value);
              setVendorFilter("all");
              setActiveKpi("total");
              setColFilters(EMPTY_COL_FILTERS);
              setPanelKey((k) => k + 1);
            }}
          >
            <option value="all">All categories</option>
            {VENDOR_MATERIAL_CATEGORIES.map((cat) => (
              <option key={cat.id} value={cat.id}>{cat.label}</option>
            ))}
          </select>
        </div>
        <div className="jod-field">
          <label htmlFor="jod-vendor">Vendor</label>
          <select
            id="jod-vendor"
            value={vendorFilter}
            onChange={(e) => {
              setVendorFilter(e.target.value);
              setActiveKpi("total");
              setColFilters(EMPTY_COL_FILTERS);
              setPanelKey((k) => k + 1);
            }}
          >
            <option value="all">All vendors</option>
            {vendors.map((name) => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>
        </div>
      </div>

      {filterScopeLabel ? (
        <p className="jod-scope">
          Cards &amp; table filtered by <strong>{filterScopeLabel}</strong>
        </p>
      ) : null}

      <div className="jod-grid" key={`kpi-${categoryFilter}-${vendorFilter}-${jobType}`}>
        {KPI_CARDS.map((card) => (
          <button
            key={card.id}
            type="button"
            className={`jod-card tone-${card.tone}${activeKpi === card.id ? " is-active" : ""}`}
            onClick={() => selectKpi(card.id)}
          >
            <div className="label">{card.label}</div>
            <div className="value">{loading ? "—" : counts[card.id]}</div>
            <div className="hint">{card.hint}</div>
          </button>
        ))}
      </div>

      {q ? (
        <div className="jod-panel">
          <div className="jod-panel-head">
            <div>
              <h3>
                Item by vendor
                <span className="pill-count">{vendorSummary.length}</span>
              </h3>
            </div>
          </div>
          <div key={`vendor-${panelKey}`} className="jod-panel-body">
            {loading ? (
              <div className="jod-empty">Loading…</div>
            ) : vendorSummary.length === 0 ? (
              <div className="jod-empty">No matching items for this search.</div>
            ) : (
              <>
                <div className="jod-stats">
                  <div className="jod-stat">
                    <span>Order qty</span>
                    <strong>{formatQty(totals.orderQty)}</strong>
                  </div>
                  <div className="jod-stat">
                    <span>With vendors (ready)</span>
                    <strong>{formatQty(totals.ready)}</strong>
                  </div>
                  <div className="jod-stat">
                    <span>Ready to dispatch</span>
                    <strong>{formatQty(totals.dispatch)}</strong>
                  </div>
                  <div className="jod-stat">
                    <span>Received at store</span>
                    <strong>{formatQty(totals.received)}</strong>
                  </div>
                </div>
                <div className="jod-tablewrap">
                  <table className="jod-table">
                    <thead>
                      <tr>
                        <th>Item</th>
                        <th>Vendor</th>
                        <th>Category</th>
                        <th>Type</th>
                        <th className="num">Challans</th>
                        <th className="num">Order qty</th>
                        <th className="num">Ready</th>
                        <th className="num">Pending QC</th>
                        <th className="num">Dispatch</th>
                        <th className="num">Rework</th>
                        <th className="num">Rejected</th>
                        <th className="num">Received</th>
                        <th className="num">Balance</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {vendorSummary.map((row) => (
                        <tr key={row.key}>
                          <td className="jod-clip" title={`${row.description} (${row.unit})`}>
                            <span className="jod-item">{row.description}</span>
                          </td>
                          <td className="jod-clip" title={row.vendorName}>{row.vendorName}</td>
                          <td className="jod-clip">
                            {vendorMaterialCategoryLabel(row.vendorName) || "—"}
                          </td>
                          <td className="jod-clip" title={jobTypeLabel(row.jobType)}>
                            {jobTypeShort(row.jobType)}
                          </td>
                          <td className="num">{row.challans}</td>
                          <td className="num">{formatQty(row.orderQty)}</td>
                          <td className="num">{formatQty(row.ready)}</td>
                          <td className="num">{row.pending ? formatQty(row.pending) : "—"}</td>
                          <td className="num">{row.dispatch ? formatQty(row.dispatch) : "—"}</td>
                          <td className="num">{row.rework ? formatQty(row.rework) : "—"}</td>
                          <td className="num">{row.scrap ? formatQty(row.scrap) : "—"}</td>
                          <td className="num">{formatQty(row.received)}</td>
                          <td className="num">{formatQty(row.balance)}</td>
                          <td title={row.statusText}>
                            <span className="jod-pill">{row.statusText}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}

      <div className="jod-panel">
        <div className="jod-panel-head">
          <div>
            <h3>
              {q ? "Matching challans" : activeLabel}
              <span className="pill-count">
                {filteredChallanCount} challan{filteredChallanCount === 1 ? "" : "s"}
                {filteredLines.length > 0
                  ? ` · ${filteredLines.length} item${filteredLines.length === 1 ? "" : "s"}`
                  : ""}
              </span>
            </h3>
          </div>
        </div>
        <div key={`lines-${panelKey}`} className="jod-panel-body">
          {loading ? (
            <div className="jod-empty">Loading…</div>
          ) : challanGroups.length === 0 ? (
            <div className="jod-empty">No challans in this view.</div>
          ) : (
            <div className="jod-tablewrap">
              <table className="jod-table">
                <colgroup>
                  <col className="jod-c-challan" />
                  <col className="jod-c-party" />
                  <col className="jod-c-party" />
                  <col className="jod-c-date" />
                  <col className="jod-c-date" />
                  <col className="jod-c-date jod-hide-laptop" />
                  <col className="jod-c-delay jod-hide-laptop" />
                  <col className="jod-c-qty" />
                  <col className="jod-c-qty" />
                  <col className="jod-c-qty" />
                  <col className="jod-c-qty" />
                  <col className="jod-c-status" />
                  <col className="jod-c-act" />
                </colgroup>
                <thead>
                  <tr>
                    <ThFilter
                      label="Challan"
                      values={colOpts.challan}
                      selected={colFilters.challan}
                      onChange={(v) => setColFilters((f) => ({ ...f, challan: v }))}
                    />
                    <ThFilter
                      label="Send From"
                      values={colOpts.sendFrom}
                      selected={colFilters.sendFrom}
                      onChange={(v) => setColFilters((f) => ({ ...f, sendFrom: v }))}
                    />
                    <ThFilter
                      label="Send To"
                      values={colOpts.sendTo}
                      selected={colFilters.sendTo}
                      onChange={(v) => setColFilters((f) => ({ ...f, sendTo: v }))}
                    />
                    <ThFilter
                      label="Dc Date"
                      values={colOpts.dcDate}
                      selected={colFilters.dcDate}
                      onChange={(v) => setColFilters((f) => ({ ...f, dcDate: v }))}
                    />
                    <ThFilter
                      label="Expected Date"
                      values={colOpts.expected}
                      selected={colFilters.expected}
                      onChange={(v) => setColFilters((f) => ({ ...f, expected: v }))}
                    />
                    <ThFilter
                      className="jod-hide-laptop"
                      label="Delivery Date"
                      values={colOpts.delivery}
                      selected={colFilters.delivery}
                      onChange={(v) => setColFilters((f) => ({ ...f, delivery: v }))}
                    />
                    <ThFilter
                      className="jod-hide-laptop"
                      label="Delay Day"
                      values={colOpts.delay}
                      selected={colFilters.delay}
                      onChange={(v) => setColFilters((f) => ({ ...f, delay: v }))}
                    />
                    <ThFilter
                      label="Order"
                      className="num"
                      values={colOpts.orderQty}
                      selected={colFilters.orderQty}
                      onChange={(v) => setColFilters((f) => ({ ...f, orderQty: v }))}
                    />
                    <ThFilter
                      label="Ready"
                      className="num"
                      values={colOpts.ready}
                      selected={colFilters.ready}
                      onChange={(v) => setColFilters((f) => ({ ...f, ready: v }))}
                    />
                    <ThFilter
                      label="Disp"
                      className="num"
                      values={colOpts.dispatch}
                      selected={colFilters.dispatch}
                      onChange={(v) => setColFilters((f) => ({ ...f, dispatch: v }))}
                    />
                    <ThFilter
                      label="Recv"
                      className="num"
                      values={colOpts.received}
                      selected={colFilters.received}
                      onChange={(v) => setColFilters((f) => ({ ...f, received: v }))}
                    />
                    <ThFilter
                      label="Status"
                      values={colOpts.pipeline}
                      selected={colFilters.pipeline}
                      onChange={(v) => setColFilters((f) => ({ ...f, pipeline: v }))}
                    />
                    <th className="jod-act-head">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {challanGroups.map((group) => {
                    const expanded = expandedChallans.has(String(group.orderId));
                    const pill = pipelinePillClass(group.pipeline);
                    let delayClass = "jod-delay";
                    if (group.delayDays != null && group.delayDays > 0) delayClass += " jod-delay-late";
                    else if (group.delayDays != null && group.delayDays < 0) delayClass += " jod-delay-early";
                    else if (group.delayDays === 0) delayClass += " jod-delay-ok";
                    const parentTitle = [
                      group.srNo,
                      `${group.lineCount} item${group.lineCount === 1 ? "" : "s"}`,
                      jobTypeLabel(group.jobType),
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    return (
                      <React.Fragment key={group.key}>
                        <tr
                          className={`jod-challan-row${expanded ? " is-open" : ""}`}
                          title={parentTitle}
                          onClick={() => toggleChallanExpand(group.orderId)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              toggleChallanExpand(group.orderId);
                            }
                          }}
                          role="button"
                          tabIndex={0}
                          aria-expanded={expanded}
                          aria-label={
                            expanded
                              ? `Hide items for challan ${group.srNo}`
                              : `Show items for challan ${group.srNo}`
                          }
                        >
                          <td className="mono jod-challan">
                            <span className="jod-expand-label">
                              <span className={`jod-chevron${expanded ? " is-open" : ""}`} aria-hidden="true">
                                ▸
                              </span>
                              <span className="jod-clip">{group.srNo}</span>
                              <span className="jod-line-count">
                                {group.lineCount}
                              </span>
                            </span>
                          </td>
                          <td
                            className="jod-clip jod-party jod-m-from jod-m-label"
                            data-label="From"
                            title={group.sendFromName}
                          >
                            {group.sendFromName}
                          </td>
                          <td
                            className="jod-clip jod-party jod-m-to jod-m-label"
                            data-label="To"
                            title={group.sendToName}
                          >
                            {group.sendToName}
                          </td>
                          <td className="jod-clip jod-date jod-m-dc jod-m-label" data-label="Dc">
                            {group.dcDateLabel}
                          </td>
                          <td className="jod-clip jod-date jod-m-exp jod-m-label" data-label="Exp">
                            {group.expectedLabel}
                          </td>
                          <td className="jod-clip jod-date jod-hide-laptop">{group.deliveryLabel}</td>
                          <td className="jod-clip jod-hide-laptop">
                            {group.delayLabel === "—"
                              ? "—"
                              : <span className={delayClass}>{group.delayLabel}</span>}
                          </td>
                          <td className="num jod-m-label" data-label="Order">{formatQty(group.orderQty)}</td>
                          <td className="num jod-m-label" data-label="Ready">{formatQty(group.ready)}</td>
                          <td className="num jod-m-label" data-label="Disp">
                            {group.dispatch ? formatQty(group.dispatch) : "—"}
                          </td>
                          <td className="num jod-m-label" data-label="Recv">{formatQty(group.received)}</td>
                          <td className="jod-status" title={group.pipeline}>
                            <span className={`jod-pill${pill ? ` ${pill}` : ""}`}>{group.pipeline}</span>
                          </td>
                          <td
                            className="jod-act"
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => e.stopPropagation()}
                          >
                            <div className="jod-act-btns">
                              <button
                                type="button"
                                className="jod-act-btn jod-act-btn--view"
                                onClick={() => openOrder(group)}
                              >
                                View
                              </button>
                              {canReceive && group.receivable > 0.0001 ? (
                                <button
                                  type="button"
                                  className="jod-act-btn jod-act-btn--receive"
                                  disabled={receiveOpening}
                                  onClick={() => openReceive(group)}
                                  title="Receive ready material at store"
                                >
                                  Receive
                                </button>
                              ) : (
                                <span className="jod-act-slot" aria-hidden="true" />
                              )}
                            </div>
                          </td>
                        </tr>
                        {expanded &&
                          group.lines.map((line) => {
                            const childPill = pipelinePillClass(line.pipeline);
                            const rowTitle = [
                              line.description,
                              jobTypeLabel(line.jobType),
                              line.projectName,
                              line.process,
                            ]
                              .filter(Boolean)
                              .join(" · ");
                            let childDelayClass = "jod-delay";
                            if (line.delayDays != null && line.delayDays > 0) childDelayClass += " jod-delay-late";
                            else if (line.delayDays != null && line.delayDays < 0) childDelayClass += " jod-delay-early";
                            else if (line.delayDays === 0) childDelayClass += " jod-delay-ok";
                            return (
                              <tr key={line.key} className="jod-line-row" title={rowTitle}>
                                <td className="jod-line-item" colSpan={3}>
                                  <span className="jod-line-indent">↳</span>
                                  <span className="jod-item">{line.description}</span>
                                  {(line.projectName || line.process) && (
                                    <span className="jod-line-meta">
                                      {[line.projectName, line.process].filter(Boolean).join(" · ")}
                                    </span>
                                  )}
                                </td>
                                <td className="jod-clip jod-date jod-m-dc jod-m-label" data-label="Dc">
                                  {line.dcDateLabel}
                                </td>
                                <td className="jod-clip jod-date jod-m-exp jod-m-label" data-label="Exp">
                                  {line.expectedLabel}
                                </td>
                                <td className="jod-clip jod-date jod-hide-laptop">{line.deliveryLabel}</td>
                                <td className="jod-clip jod-hide-laptop">
                                  {line.delayLabel === "—"
                                    ? "—"
                                    : <span className={childDelayClass}>{line.delayLabel}</span>}
                                </td>
                                <td className="num jod-m-label" data-label="Order">{formatQty(line.orderQty)}</td>
                                <td className="num jod-m-label" data-label="Ready">{formatQty(line.ready)}</td>
                                <td className="num jod-m-label" data-label="Disp">
                                  {line.dispatch ? formatQty(line.dispatch) : "—"}
                                </td>
                                <td className="num jod-m-label" data-label="Recv">{formatQty(line.received)}</td>
                                <td className="jod-status" title={line.pipeline}>
                                  <span className={`jod-pill${childPill ? ` ${childPill}` : ""}`}>
                                    {line.pipeline}
                                  </span>
                                </td>
                                <td className="jod-act">
                                  <div className="jod-act-btns">
                                    <button
                                      type="button"
                                      className="jod-act-btn jod-act-btn--view"
                                      onClick={() => openOrder(line)}
                                    >
                                      View
                                    </button>
                                    {canReceive && line.receivable > 0.0001 ? (
                                      <button
                                        type="button"
                                        className="jod-act-btn jod-act-btn--receive"
                                        disabled={receiveOpening}
                                        onClick={() => openReceive(line)}
                                        title="Receive ready material at store"
                                      >
                                        Receive
                                      </button>
                                    ) : (
                                      <span className="jod-act-slot" aria-hidden="true" />
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
