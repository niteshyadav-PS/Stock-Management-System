import React, { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useLocation } from "react-router-dom";
import { useNavigate } from "react-router-dom";
import {
  getPurchaseRequests,
  getPurchaseOrders,
  getMaster,
  getInward,
  getOutward,
  getStockSummary,
  unwrapList,
  listMeta,
} from "../api/api";
import { useAuth } from "../context/AuthContext";
import { formatNum, formatINR, toDDMMYYYY } from "../utils/helpers";
import {
  summaryToMaps,
  stockMapFromSummary,
  summaryAsInwardRows,
  summaryAsOutwardRows,
} from "../utils/stockMaps";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Legend,
  LineChart,
  Line,
  CartesianGrid,
} from "recharts";

const STATUS_LABEL = {
  pending: "Pending",
  approved: "Approved",
  partial: "Partially Ordered",
  rejected: "Rejected",
  ordered: "Ordered",
  received: "Received",
};

const COLORS = [
  "#1f5c52",
  "#b5481f",
  "#c8861b",
  "#a3322a",
  "#2a9d8f",
  "#264653",
];

// ── Shared helpers ─────────────────────────────────────────────────────────────
function hexToRgba(hex, alpha) {
  const h = (hex || "#1f5c52").replace("#", "");
  const bigint = parseInt(h.length === 6 ? h : "1f5c52", 16);
  const r = (bigint >> 16) & 255;
  const g = (bigint >> 8) & 255;
  const b = bigint & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

/** One row per material from the stock summary (real inward and outward totals). */
function materialRows(summary) {
  return (summary?.items || [])
    .map((it) => {
      const name = String(it.name || it.key || "").trim();
      const inQty = Number(it.inQty) || 0;
      const outQty = Number(it.outQty) || 0;
      const inValue = Number(it.inValue) || 0;
      const pricedQty =
        it.pricedQty === undefined || it.pricedQty === null
          ? inValue > 0
            ? inQty
            : 0
          : Number(it.pricedQty) || 0;
      const avgPrice = pricedQty > 0 ? inValue / pricedQty : 0;
      const stock = inQty - outQty;
      const round2 = (n) => Math.round(n * 100) / 100;
      return {
        name,
        inQty,
        outQty,
        inValue: round2(inValue),
        avgPrice: round2(avgPrice),
        stockValue: round2(avgPrice * Math.max(pricedQty - outQty, 0)),
      };
    })
    .filter((row) => row.name);
}

function topBarRows(rows, valueKey, outKey = valueKey) {
  return [...rows]
    .filter((row) => row[valueKey] > 0)
    .sort((a, b) => b[valueKey] - a[valueKey])
    .slice(0, 10)
    .map((row) => ({
      name: row.name.length > 12 ? `${row.name.slice(0, 12)}…` : row.name,
      fullName: row.name,
      [outKey]: row[valueKey],
    }));
}

function shortQty(v) {
  const abs = Math.abs(v);
  if (abs >= 100000)
    return `${(v / 100000).toFixed(v % 100000 === 0 ? 0 : 1)}L`;
  if (abs >= 1000) return `${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}k`;
  return v.toLocaleString("en-IN");
}

// ── Auto-fit stat number: measures the card's real width via ResizeObserver
// and shrinks the number to fit exactly, instead of guessing from character
// count. Never truncates — it keeps shrinking until the full value fits.
function StatValue({ value, color, maxFontSize = 26, minFontSize = 9 }) {
  const wrapRef = useRef(null);
  const textRef = useRef(null);
  const [fontSize, setFontSize] = useState(maxFontSize);
  const RIGHT_PADDING = 10;

  useEffect(() => {
    const wrap = wrapRef.current;
    const text = textRef.current;
    if (!wrap || !text) return;

    function fit() {
      const available = wrap.clientWidth - RIGHT_PADDING;
      if (available <= 0) return;

      let size = maxFontSize;
      text.style.fontSize = `${size}px`;

      while (text.scrollWidth > available && size > minFontSize) {
        size -= 1;
        text.style.fontSize = `${size}px`;
      }
      setFontSize(size);
    }

    const ro = new ResizeObserver(fit);
    ro.observe(wrap);
    fit();

    return () => ro.disconnect();
  }, [value, maxFontSize, minFontSize]);

  return (
    <div
      ref={wrapRef}
      style={{ width: "100%", minWidth: 0, paddingRight: RIGHT_PADDING }}
    >
      <div
        ref={textRef}
        className="value"
        style={{
          color: color || "inherit",
          fontSize,
          whiteSpace: "nowrap",
          lineHeight: 1.2,
          display: "inline-block",
        }}
      >
        {value}
      </div>
    </div>
  );
}

function StatCard({ label, value, color, cls, active, onClick, sub }) {
  return (
    <div
      className={`stat ${cls || ""}`}
      style={{
        cursor: onClick ? "pointer" : "default",
        outline: active ? "2px solid var(--teal)" : "none",
        outlineOffset: 2,
        minWidth: 0,
        transition: "transform 0.15s, box-shadow 0.15s",
      }}
      onClick={onClick}
      title={
        onClick
          ? active
            ? "Click to clear filter"
            : `Filter by ${label}`
          : undefined
      }
    >
      <div className="label">{label}</div>
      <StatValue value={value} color={color} />
      {sub && (
        <div style={{ fontSize: 11, color: "#8a8270", marginTop: 4 }}>
          {sub}
        </div>
      )}
      {active && (
        <div
          style={{
            fontSize: 10,
            color: "var(--teal)",
            fontWeight: 600,
            marginTop: 4,
          }}
        >
          FILTERED ✓
        </div>
      )}
    </div>
  );
}

function SectionHeader({ title, count, onClear, activeFilter }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        marginBottom: 14,
        flexWrap: "wrap",
      }}
    >
      <h3
        style={{
          margin: 0,
          fontSize: 13,
          fontWeight: 700,
          textTransform: "uppercase",
          letterSpacing: "1px",
          color: "#8a8270",
        }}
      >
        {title}
      </h3>
      {count !== undefined && <span className="pill-count">{count}</span>}
      {activeFilter && (
        <button
          className="btn btn-ghost btn-sm"
          style={{ marginLeft: "auto", fontSize: 11 }}
          onClick={onClear}
        >
          ✕ Clear filter
        </button>
      )}
    </div>
  );
}

// ── Chart components ───────────────────────────────────────────────────────────
function PRStatusPie({ data }) {
  const RADIAN = Math.PI / 180;
  const renderLabel = ({
    cx,
    cy,
    midAngle,
    innerRadius,
    outerRadius,
    value,
  }) => {
    // Places the label inside the slice (55% of the radius) instead of
    // projecting it outward — the default "outside" label math breaks when
    // there's a single 100%-full slice and pushes the text off the card.
    const radius = innerRadius + (outerRadius - innerRadius) * 0.55;
    const x = cx + radius * Math.cos(-midAngle * RADIAN);
    const y = cy + radius * Math.sin(-midAngle * RADIAN);
    return (
      <text
        x={x}
        y={y}
        fill="#fff"
        textAnchor="middle"
        dominantBaseline="central"
        fontSize={13}
        fontWeight={700}
      >
        {value}
      </text>
    );
  };

  return (
    <div
      style={{
        width: "100%",
        minWidth: 0,
        overflow: "hidden",
        boxSizing: "border-box",
      }}
    >
      <ResponsiveContainer width="100%" height={160}>
        <PieChart tabIndex={-1}>
          <Pie
            data={data}
            cx="50%"
            cy="50%"
            outerRadius={58}
            dataKey="value"
            label={renderLabel}
            labelLine={false}
          >
            {data.map((_, i) => (
              <Cell key={i} fill={COLORS[i % COLORS.length]} />
            ))}
          </Pie>
          <Tooltip />
          <Legend />
        </PieChart>
      </ResponsiveContainer>
    </div>
  );
}

function TopItemsBar({ data, xKey, yKey, color, label, valuePrefix }) {
  const barColor = color || "var(--teal)";

  function FullNameTooltip({ active, payload }) {
    if (!active || !payload?.length) return null;
    const row = payload[0].payload;
    return (
      <div
        style={{
          background: "#fff",
          border: "1px solid var(--line)",
          borderRadius: 8,
          padding: "8px 12px",
          fontSize: 12,
          boxShadow: "0 4px 12px rgba(0,0,0,.1)",
          maxWidth: 240,
        }}
      >
        <div
          style={{
            fontWeight: 600,
            marginBottom: 4,
            color: "var(--ink)",
            overflowWrap: "break-word",
          }}
        >
          {row.fullName || row[xKey]}
        </div>
        <div style={{ color: barColor }}>
          {label}:{" "}
          <strong>
            {valuePrefix || ""}
            {typeof payload[0].value === "number"
              ? payload[0].value.toLocaleString("en-IN")
              : payload[0].value}
          </strong>
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        width: "100%",
        minWidth: 0,
        overflow: "hidden",
        boxSizing: "border-box",
      }}
    >
      <ResponsiveContainer width="100%" height={170}>
        <BarChart
          data={data}
          margin={{ top: 4, right: 8, left: 0, bottom: 48 }}
          barCategoryGap="38%"
          tabIndex={-1}
        >
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="fullName"
            tick={{ fontSize: 10 }}
            angle={-40}
            textAnchor="end"
            interval={0}
            tickFormatter={(v) => {
              const s = String(v ?? "");
              return s.length > 12 ? `${s.slice(0, 12)}…` : s;
            }}
          />
          <YAxis
            tick={{ fontSize: 11 }}
            width={46}
            tickFormatter={(v) => `${valuePrefix || ""}${shortQty(v)}`}
          />
          <Tooltip
            content={<FullNameTooltip />}
            cursor={{ fill: hexToRgba(color, 0.08) }}
          />
          <Bar
            dataKey={yKey}
            name={label}
            fill={barColor}
            radius={[4, 4, 0, 0]}
            maxBarSize={38}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function InwardTrendLine({ data }) {
  return (
    <div
      style={{
        width: "100%",
        minWidth: 0,
        overflow: "hidden",
        boxSizing: "border-box",
      }}
    >
      <ResponsiveContainer width="100%" height={150}>
        <LineChart
          data={data}
          margin={{ top: 4, right: 8, left: 0, bottom: 0 }}
          tabIndex={-1}
        >
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="date" tick={{ fontSize: 10 }} />
          <YAxis tick={{ fontSize: 11 }} width={46} tickFormatter={shortQty} />
          <Tooltip formatter={(v) => [v.toLocaleString("en-IN"), "Qty"]} />
          <Line
            type="monotone"
            dataKey="qty"
            stroke="var(--teal)"
            strokeWidth={2}
            dot={false}
            name="Qty"
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

// ── Admin Dashboard ────────────────────────────────────────────────────────────
function AdminDashboard({
  requests,
  pos,
  master,
  inward,
  outward,
  stockMap,
  lowStockItems,
  counts,
  posByPrId,
  navigate,
  summary,
  pendingPrices = [],
}) {
  const [activeFilter, setActiveFilter] = useState(null);
  const [expanded, setExpanded] = useState(null);
  const [valuationCategory, setValuationCategory] = useState("");

  function itemsToOrderCount(pr) {
    const prPos = posByPrId[String(pr._id)] || [];
    const ordered = {};
    for (const po of prPos)
      for (const it of po.items || []) {
        const key = `${String(it.name || "").trim()}||${String(it.projectName || po.projectName || "").trim()}`;
        ordered[key] = (ordered[key] || 0) + (it.orderedQty || 0);
      }
    return pr.items.filter((it) => {
      const key = `${String(it.name || "").trim()}||${String(it.projectName || pr.projectName || "").trim()}`;
      return it.qty - (ordered[key] || 0) > 0.00001;
    }).length;
  }

  const remainingItemsCount = requests
    .filter((r) => ["partial", "approved"].includes(r.status))
    .reduce((sum, pr) => sum + itemsToOrderCount(pr), 0);

  const prStatusData = Object.entries(counts).map(([k, v]) => ({
    name: STATUS_LABEL[k] || k,
    value: v,
  }));

  const materials = useMemo(() => {
    const catByName = new Map(
      (master || []).map((m) => [
        String(m.name || "")
          .trim()
          .toLowerCase(),
        String(m.category || "").trim() || "Uncategorized",
      ]),
    );
    return materialRows(summary).map((row) => ({
      ...row,
      category:
        catByName.get(String(row.name || "").trim().toLowerCase()) ||
        "Uncategorized",
    }));
  }, [summary, master]);

  const topInward = topBarRows(materials, "inQty", "qty");
  const topOutward = topBarRows(materials, "outQty", "qty");

  // PO total value
  const totalPOValue = pos.reduce(
    (s, po) =>
      s +
      (po.items || []).reduce((a, i) => a + i.orderedQty * (i.price || 0), 0),
    0,
  );

  // Unit price is the average of inward lines that actually have a price.
  // Unpriced quantity is left out so it does not pull the bar down to zero.
  const topUnitPrice = topBarRows(materials, "avgPrice", "price");

  const valuationCategories = useMemo(() => {
    const set = new Set();
    for (const m of materials) {
      if (m.stockValue > 0) set.add(m.category || "Uncategorized");
    }
    return [...set].sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: "base" }),
    );
  }, [materials]);

  // All categories → top categories by stock value.
  // One category selected → top items inside that category.
  const topValuation = useMemo(() => {
    if (!valuationCategory) {
      const byCat = new Map();
      for (const m of materials) {
        if (!(m.stockValue > 0)) continue;
        const cat = m.category || "Uncategorized";
        byCat.set(cat, (byCat.get(cat) || 0) + m.stockValue);
      }
      return [...byCat.entries()]
        .map(([name, stockValue]) => ({ name, stockValue }))
        .sort((a, b) => b.stockValue - a.stockValue)
        .slice(0, 10)
        .map((row) => ({
          name:
            row.name.length > 14 ? `${row.name.slice(0, 14)}…` : row.name,
          fullName: row.name,
          value: Math.round(row.stockValue * 100) / 100,
        }));
    }
    return topBarRows(
      materials.filter(
        (m) => (m.category || "Uncategorized") === valuationCategory,
      ),
      "stockValue",
      "value",
    );
  }, [materials, valuationCategory]);

  const pendingPriceItems = pendingPrices;
  const pendingPriceCount = summary?.totals?.pendingPriceCount || pendingPrices.length;

  function getFilteredPRs() {
    if (!activeFilter || activeFilter === "low-stock") return requests;
    if (activeFilter === "items-to-order")
      return requests.filter(
        (r) =>
          ["approved", "partial"].includes(r.status) &&
          itemsToOrderCount(r) > 0,
      );
    return requests.filter((r) => r.status === activeFilter);
  }

  const filteredPRs = getFilteredPRs();

  const cards = [
    {
      key: "pending",
      label: "PR Approval",
      value: counts.pending || 0,
      color: (counts.pending || 0) > 0 ? "var(--red)" : undefined,
      cls: "",
    },
    {
      key: "approved",
      label: "PR Request",
      value: counts.approved || 0,
      cls: "teal",
    },
    {
      key: "partial",
      label: "Partially Ordered",
      value: counts.partial || 0,
      cls: "rust",
    },
    {
      key: "items-to-order",
      label: "Items to Order",
      value: remainingItemsCount,
      color: remainingItemsCount > 0 ? "var(--red)" : undefined,
      cls: "",
    },
    {
      key: "ordered",
      label: "Order in Process",
      value: counts.ordered || 0,
      cls: "teal",
    },
    {
      key: "low-stock",
      label: "Low Stock Qty",
      value: lowStockItems.length,
      color: lowStockItems.length > 0 ? "var(--red)" : undefined,
      cls: "rust",
    },
    {
      key: "received",
      label: "Received",
      value: counts.received || 0,
      color: "var(--teal-dark)",
      cls: "teal",
    },
    {
      key: "pending-price",
      label: "Pending Item Price",
      value: pendingPriceCount,
      color: pendingPriceCount > 0 ? "var(--amber)" : undefined,
      cls: "",
    },
    {
      key: "total-pos",
      label: "Total POs",
      value: pos.length,
      cls: "",
    },
  ];

  return (
    <>
      {/* Stat cards */}
      <div className="statrow">
        {cards.map((c, i) => (
          <StatCard
            key={i}
            label={c.label}
            value={c.value}
            color={c.color}
            cls={c.cls}
            active={activeFilter === c.key}
            onClick={
              c.key
                ? () => setActiveFilter((p) => (p === c.key ? null : c.key))
                : c.onClick
            }
          />
        ))}
      </div>

      {/* Charts row */}
      <div className="dash-charts">
        <div className="card">
          <SectionHeader title="PR Status Distribution" />
          <PRStatusPie data={prStatusData} />
        </div>
        <div className="card">
          <SectionHeader title="Top 10 Inward Items (Qty)" />
          <TopItemsBar
            data={topInward}
            xKey="name"
            yKey="qty"
            color="#1f5c52"
            label="Inward Qty"
          />
        </div>
        <div className="card">
          <SectionHeader title="Top 10 Outward Items (Qty)" />
          <TopItemsBar
            data={topOutward}
            xKey="name"
            yKey="qty"
            color="#b5481f"
            label="Outward Qty"
          />
        </div>
      </div>

      {/* Pricing charts row — admin only */}
      <div className="dash-charts">
        <div className="card">
          <SectionHeader title="Top 10 Items by Unit Price (₹)" />
          {topUnitPrice.length ? (
            <TopItemsBar
              data={topUnitPrice}
              xKey="name"
              yKey="price"
              color="#c8861b"
              label="Unit Price"
              valuePrefix="₹"
            />
          ) : (
            <div className="empty">No priced inward entries yet.</div>
          )}
        </div>
        <div className="card">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              flexWrap: "wrap",
              marginBottom: 4,
            }}
          >
            <div style={{ flex: 1, minWidth: 160 }}>
              <SectionHeader
                title={
                  valuationCategory
                    ? `Top 10 Items — ${valuationCategory} (₹)`
                    : "Top 10 Categories by Stock Valuation (₹)"
                }
              />
            </div>
            <select
              value={valuationCategory}
              onChange={(e) => setValuationCategory(e.target.value)}
              style={{
                fontSize: 12,
                padding: "6px 10px",
                borderRadius: 6,
                border: "1.5px solid var(--line)",
                background: "#fff",
                color: "var(--ink)",
                maxWidth: 200,
                marginBottom: 10,
              }}
              title="Filter stock valuation by category"
            >
              <option value="">All categories</option>
              {valuationCategories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          {topValuation.length ? (
            <TopItemsBar
              data={topValuation}
              xKey="name"
              yKey="value"
              color="#1f5c52"
              label={valuationCategory ? "Stock Valuation" : "Category Value"}
              valuePrefix="₹"
            />
          ) : (
            <div className="empty">
              {valuationCategory
                ? "No stock valuation in this category."
                : "No stock valuation to show yet."}
            </div>
          )}
        </div>
      </div>

      {/* PR table — filterable */}
      {activeFilter === "low-stock" ? (
        <div className="card">
          <SectionHeader
            title="Low Stock Items"
            count={lowStockItems.length}
            activeFilter={activeFilter}
            onClear={() => setActiveFilter(null)}
          />
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Material</th>
                  <th>Code</th>
                  <th className="num">Stock</th>
                  <th className="num">Min Stock</th>
                  <th>UOM</th>
                </tr>
              </thead>
              <tbody>
                {lowStockItems.map((item) => (
                  <tr key={item._id}>
                    <td style={{ fontWeight: 600 }}>{item.name}</td>
                    <td className="mono">{item.code || "—"}</td>
                    <td
                      className="num"
                      style={{ color: "var(--red)", fontWeight: 700 }}
                    >
                      {formatNum(item.stock)}
                    </td>
                    <td className="num" style={{ color: "var(--amber)" }}>
                      {formatNum(item.minStock)}
                    </td>
                    <td>{item.uom || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : activeFilter === "pending-price" ? (
        <div className="card">
          <SectionHeader
            title="Inward Entries Missing a Price"
            count={pendingPriceItems.length}
            activeFilter={activeFilter}
            onClear={() => setActiveFilter(null)}
          />
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Material</th>
                  <th>Code</th>
                  <th>Vendor</th>
                  <th className="num">Qty</th>
                  <th>UOM</th>
                </tr>
              </thead>
              <tbody>
                {pendingPriceItems.map((e) => (
                  <tr key={e._id}>
                    <td className="nowrap">{toDDMMYYYY(e.date)}</td>
                    <td style={{ fontWeight: 600 }}>{e.name}</td>
                    <td className="mono">{e.code || "—"}</td>
                    <td>{e.vendor || "—"}</td>
                    <td className="num">{formatNum(e.qty)}</td>
                    <td>{e.uom || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!pendingPriceItems.length && (
            <div className="empty">Every inward entry has a price set.</div>
          )}
          {pendingPriceCount > pendingPriceItems.length && (
            <p style={{ fontSize: 12.5, color: "var(--text-3)", marginTop: 8 }}>
              Showing the latest {pendingPriceItems.length} of {pendingPriceCount}. Open Price Entry for the full list.
            </p>
          )}
        </div>
      ) : activeFilter === "total-pos" ? (
        <div className="card">
          <SectionHeader
            title="All Purchase Orders"
            count={pos.length}
            activeFilter={activeFilter}
            onClear={() => setActiveFilter(null)}
          />
          <POTable pos={pos} />
        </div>
      ) : (
        <div className="card">
          <SectionHeader
            title={
              activeFilter
                ? `${STATUS_LABEL[activeFilter] || activeFilter} — Purchase Requests`
                : "Purchase Requests"
            }
            count={filteredPRs.length}
            activeFilter={activeFilter}
            onClear={() => setActiveFilter(null)}
          />
          <PRTable
            prs={filteredPRs}
            expanded={expanded}
            setExpanded={setExpanded}
            stockMap={stockMap}
            showActions
            navigate={navigate}
            canApprove
            canCreatePO
          />
        </div>
      )}

      {/* Recent POs — hidden while "Total POs" is already showing the full list above */}
      {activeFilter !== "total-pos" && (
        <div className="card">
          <SectionHeader title="Recent Purchase Orders" count={pos.length} />
          <POTable pos={pos.slice(0, 8)} />
        </div>
      )}
    </>
  );
}

// ── Purchase Dashboard ─────────────────────────────────────────────────────────
function PurchaseDashboard({
  requests,
  pos,
  master,
  inward,
  outward,
  stockMap,
  lowStockItems,
  counts,
  posByPrId,
  navigate,
  summary,
  pendingPrices = [],
}) {
  const [activeFilter, setActiveFilter] = useState(null);
  const [expanded, setExpanded] = useState(null);

  function itemsToOrderCount(pr) {
    const prPos = posByPrId[String(pr._id)] || [];
    const ordered = {};
    for (const po of prPos)
      for (const it of po.items || []) {
        const key = `${String(it.name || "").trim()}||${String(it.projectName || po.projectName || "").trim()}`;
        ordered[key] = (ordered[key] || 0) + (it.orderedQty || 0);
      }
    return pr.items.filter((it) => {
      const key = `${String(it.name || "").trim()}||${String(it.projectName || pr.projectName || "").trim()}`;
      return it.qty - (ordered[key] || 0) > 0.00001;
    }).length;
  }

  const remainingItemsCount = requests
    .filter((r) => ["partial", "approved"].includes(r.status))
    .reduce((sum, pr) => sum + itemsToOrderCount(pr), 0);

  const totalPOValue = pos.reduce(
    (s, po) =>
      s +
      (po.items || []).reduce((a, i) => a + i.orderedQty * (i.price || 0), 0),
    0,
  );

  const pendingPriceItems = pendingPrices;
  const pendingPriceCount = summary?.totals?.pendingPriceCount || pendingPrices.length;

  const materials = materialRows(summary);
  const topByValue = topBarRows(materials, "inValue", "val");
  const topOutward = topBarRows(materials, "outQty", "qty");

  const prStatusData = Object.entries(counts).map(([k, v]) => ({
    name: STATUS_LABEL[k] || k,
    value: v,
  }));

  function getFilteredPRs() {
    if (!activeFilter) return requests;
    if (activeFilter === "items-to-order")
      return requests.filter(
        (r) =>
          ["approved", "partial"].includes(r.status) &&
          itemsToOrderCount(r) > 0,
      );
    if (activeFilter === "low-stock") return [];
    return requests.filter((r) => r.status === activeFilter);
  }

  const filteredPRs = getFilteredPRs();

  const cards = [
    {
      key: "approved",
      label: "PR Request",
      value: counts.approved || 0,
      cls: "teal",
    },
    {
      key: "items-to-order",
      label: "Items to Order",
      value: remainingItemsCount,
      color: remainingItemsCount > 0 ? "var(--red)" : undefined,
      cls: "",
    },
    {
      key: "partial",
      label: "PR in Process",
      value: counts.partial || 0,
      cls: "rust",
    },
    {
      key: "low-stock",
      label: "Low Stock Qty",
      value: lowStockItems.length,
      color: lowStockItems.length > 0 ? "var(--red)" : undefined,
      cls: "rust",
    },
    {
      key: "pending-price",
      label: "Pending Item Price",
      value: pendingPriceCount,
      color: pendingPriceCount > 0 ? "var(--amber)" : undefined,
      cls: "",
    },
    {
      key: "ordered",
      label: "PO Pending",
      value: counts.ordered || 0,
      cls: "teal",
      onClick: () => navigate("/purchase-orders"),
    },
    {
      key: "total-pos",
      label: "Total PO Value",
      value: `₹${Math.round(totalPOValue).toLocaleString("en-IN")}`,
      cls: "teal",
      sub: "all time",
    },
  ];

  return (
    <>
      <div className="statrow">
        {cards.map((c, i) => (
          <StatCard
            key={i}
            label={c.label}
            value={c.value}
            color={c.color}
            cls={c.cls}
            sub={c.sub}
            active={activeFilter === c.key}
            onClick={
              c.key
                ? () => setActiveFilter((p) => (p === c.key ? null : c.key))
                : c.onClick
            }
          />
        ))}
      </div>

      {/* Charts */}
      <div className="dash-charts">
        <div className="card">
          <SectionHeader title="PR Status Distribution" />
          <PRStatusPie data={prStatusData} />
        </div>
        <div className="card">
          <SectionHeader title="Top 10 Items by Value (₹)" />
          <TopItemsBar
            data={topByValue}
            xKey="name"
            yKey="val"
            color="#1f5c52"
            label="Value (₹)"
          />
        </div>
        <div className="card">
          <SectionHeader title="Top 10 Items by Outward Qty" />
          <TopItemsBar
            data={topOutward}
            xKey="name"
            yKey="qty"
            color="#b5481f"
            label="Outward Qty"
          />
        </div>
      </div>

      {/* Low stock */}
      {activeFilter === "low-stock" && (
        <div className="card">
          <SectionHeader
            title="Low Stock Items"
            count={lowStockItems.length}
            activeFilter={activeFilter}
            onClear={() => setActiveFilter(null)}
          />
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Material</th>
                  <th>Code</th>
                  <th className="num">Stock</th>
                  <th className="num">Min Stock</th>
                  <th>UOM</th>
                </tr>
              </thead>
              <tbody>
                {lowStockItems.map((item) => (
                  <tr key={item._id}>
                    <td style={{ fontWeight: 600 }}>{item.name}</td>
                    <td className="mono">{item.code || "—"}</td>
                    <td
                      className="num"
                      style={{ color: "var(--red)", fontWeight: 700 }}
                    >
                      {formatNum(item.stock)}
                    </td>
                    <td className="num" style={{ color: "var(--amber)" }}>
                      {formatNum(item.minStock)}
                    </td>
                    <td>{item.uom || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Pending item price */}
      {activeFilter === "pending-price" && (
        <div className="card">
          <SectionHeader
            title="Inward Entries Missing a Price"
            count={pendingPriceItems.length}
            activeFilter={activeFilter}
            onClear={() => setActiveFilter(null)}
          />
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Material</th>
                  <th>Code</th>
                  <th>Vendor</th>
                  <th className="num">Qty</th>
                  <th>UOM</th>
                </tr>
              </thead>
              <tbody>
                {pendingPriceItems.map((e) => (
                  <tr key={e._id}>
                    <td className="nowrap">{toDDMMYYYY(e.date)}</td>
                    <td style={{ fontWeight: 600 }}>{e.name}</td>
                    <td className="mono">{e.code || "—"}</td>
                    <td>{e.vendor || "—"}</td>
                    <td className="num">{formatNum(e.qty)}</td>
                    <td>{e.uom || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!pendingPriceItems.length && (
            <div className="empty">Every inward entry has a price set.</div>
          )}
          {pendingPriceCount > pendingPriceItems.length && (
            <p style={{ fontSize: 12.5, color: "var(--text-3)", marginTop: 8 }}>
              Showing the latest {pendingPriceItems.length} of {pendingPriceCount}. Open Price Entry for the full list.
            </p>
          )}
        </div>
      )}

      {/* Total PO value — full PO list */}
      {activeFilter === "total-pos" && (
        <div className="card">
          <SectionHeader
            title="All Purchase Orders"
            count={pos.length}
            activeFilter={activeFilter}
            onClear={() => setActiveFilter(null)}
          />
          <POTable pos={pos} />
        </div>
      )}

      {/* PR table */}
      {activeFilter !== "low-stock" &&
        activeFilter !== "pending-price" &&
        activeFilter !== "total-pos" && (
          <div className="card">
            <SectionHeader
              title={
                activeFilter
                  ? `${STATUS_LABEL[activeFilter] || activeFilter} — PRs`
                  : "Purchase Requests"
              }
              count={filteredPRs.length}
              activeFilter={activeFilter}
              onClear={() => setActiveFilter(null)}
            />
            <PRTable
              prs={filteredPRs}
              expanded={expanded}
              setExpanded={setExpanded}
              stockMap={stockMap}
              showActions
              navigate={navigate}
              canCreatePO
            />
          </div>
        )}

      {/* Recent POs — hidden while "Total PO Value" is already showing the full list above */}
      {activeFilter !== "total-pos" && (
        <div className="card">
          <SectionHeader title="Recent Purchase Orders" count={pos.length} />
          <POTable pos={pos.slice(0, 8)} />
        </div>
      )}
    </>
  );
}

function RecentEntries({ kind, title, totalCount, activeFilter, onClear, showVendor }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  useEffect(() => {
    let cancel = false;
    setLoading(true);
    const req = kind === "inward"
      ? getInward({ page: 1, limit: 40 })
      : getOutward({ page: 1, limit: 40 });
    req
      .then((data) => {
        if (cancel) return;
        setRows(listMeta(data).items);
      })
      .catch((e) => {
        if (!cancel) setErr(e.message || "Could not load entries");
      })
      .finally(() => {
        if (!cancel) setLoading(false);
      });
    return () => {
      cancel = true;
    };
  }, [kind]);

  return (
    <div className="card">
      <SectionHeader
        title={title}
        count={totalCount}
        activeFilter={activeFilter}
        onClear={onClear}
      />
      {loading && <p style={{ color: "var(--text-3)", fontSize: 13 }}>Loading…</p>}
      {err && <p className="msg err">{err}</p>}
      {!loading && !err && (
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Material</th>
                <th>Code</th>
                {showVendor && <th>Vendor</th>}
                <th className="num">Qty</th>
                <th>UOM</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e._id}>
                  <td className="nowrap">{toDDMMYYYY(e.date)}</td>
                  <td style={{ fontWeight: 600 }}>{e.name}</td>
                  <td className="mono">{e.code || "—"}</td>
                  {showVendor && <td>{e.vendor || "—"}</td>}
                  <td className="num">{formatNum(e.qty)}</td>
                  <td>{e.uom || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {totalCount > rows.length && (
            <p style={{ fontSize: 12.5, color: "var(--text-3)", marginTop: 8 }}>
              Showing the latest {rows.length} of {totalCount}. Open the {kind} page for the full list.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// ── Store Dashboard ────────────────────────────────────────────────────────────
function StoreDashboard({
  requests,
  pos,
  master,
  outward,
  stockMap,
  lowStockItems,
  counts,
  posByPrId,
  navigate,
  summary,
}) {
  const [activeFilter, setActiveFilter] = useState(null);
  const [expanded, setExpanded] = useState(null);

  function itemsToOrderCount(pr) {
    const prPos = posByPrId[String(pr._id)] || [];
    const ordered = {};
    for (const po of prPos)
      for (const it of po.items || []) {
        const key = `${String(it.name || "").trim()}||${String(it.projectName || po.projectName || "").trim()}`;
        ordered[key] = (ordered[key] || 0) + (it.orderedQty || 0);
      }
    return pr.items.filter((it) => {
      const key = `${String(it.name || "").trim()}||${String(it.projectName || pr.projectName || "").trim()}`;
      return it.qty - (ordered[key] || 0) > 0.00001;
    }).length;
  }

  const remainingItemsCount = requests
    .filter((r) => ["partial", "approved"].includes(r.status))
    .reduce((sum, pr) => sum + itemsToOrderCount(pr), 0);

  const trendData = (summary?.trend || []).map((t) => ({
    date: String(t.date || "").slice(5),
    qty: t.qty || 0,
  }));

  const topOutward = topBarRows(materialRows(summary), "outQty", "qty");

  const prStatusData = Object.entries(counts).map(([k, v]) => ({
    name: STATUS_LABEL[k] || k,
    value: v,
  }));

  function getFilteredPRs() {
    if (!activeFilter || activeFilter === "low-stock") return requests;
    if (activeFilter === "items-to-order")
      return requests.filter(
        (r) =>
          ["approved", "partial"].includes(r.status) &&
          itemsToOrderCount(r) > 0,
      );
    return requests.filter((r) => r.status === activeFilter);
  }

  const filteredPRs = getFilteredPRs();
  const unmatchedPOs = pos.filter((p) => p.status !== "matched");

  // Full item list (with current balance) for the "Live Stock Items" card —
  // store role doesn't see pricing, so no value column here.
  const allStockRows = master.map((m) => ({
    ...m,
    stock: stockMap[m.name] ?? 0,
    minStock: parseFloat(m.minStock) || 0,
  }));

  const cards = [
    {
      key: "live-stock",
      label: "Live Stock Items",
      value: master.length,
      cls: "teal",
    },
    {
      key: "total-inward",
      label: "Total Inward",
      value: formatNum(summary?.totals?.inQty || 0),
      cls: "teal",
    },
    {
      key: "total-outward",
      label: "Total Outward",
      value: formatNum(summary?.totals?.outQty || 0),
      cls: "rust",
    },
    {
      key: "pending",
      label: "PR Approval",
      value: counts.pending || 0,
      color: (counts.pending || 0) > 0 ? "var(--red)" : undefined,
      cls: "",
    },
    {
      key: "items-to-order",
      label: "PR in Process",
      value: remainingItemsCount,
      color: remainingItemsCount > 0 ? "var(--amber)" : undefined,
      cls: "",
    },
    {
      key: "low-stock",
      label: "Low Stock Qty",
      value: lowStockItems.length,
      color: lowStockItems.length > 0 ? "var(--red)" : undefined,
      cls: "rust",
    },
    {
      key: "po-matching",
      label: "PO Matching",
      value: pos.length,
      cls: "",
    },
  ];

  return (
    <>
      <div className="statrow">
        {cards.map((c, i) => (
          <StatCard
            key={i}
            label={c.label}
            value={c.value}
            color={c.color}
            cls={c.cls}
            active={!!c.key && activeFilter === c.key}
            onClick={
              c.key
                ? () => setActiveFilter((p) => (p === c.key ? null : c.key))
                : c.onClick
            }
          />
        ))}
      </div>
      {/* Charts */}
      <div className="dash-charts">
        <div className="card">
          <SectionHeader title="Inward Trend (Last 14 Days)" />
          <InwardTrendLine data={trendData} />
        </div>
        <div className="card">
          <SectionHeader title="Top 10 Outward Items (Qty)" />
          <TopItemsBar
            data={topOutward}
            xKey="name"
            yKey="qty"
            color="#b5481f"
            label="Outward Qty"
          />
        </div>
        <div className="card">
          <SectionHeader title="PR Status" />
          <PRStatusPie data={prStatusData} />
        </div>
      </div>

      {/* Low stock */}
      {activeFilter === "low-stock" && (
        <div className="card">
          <SectionHeader
            title="Low Stock Items"
            count={lowStockItems.length}
            activeFilter={activeFilter}
            onClear={() => setActiveFilter(null)}
          />
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Material</th>
                  <th>Code</th>
                  <th className="num">Stock</th>
                  <th className="num">Min Stock</th>
                  <th>UOM</th>
                </tr>
              </thead>
              <tbody>
                {lowStockItems.map((item) => (
                  <tr key={item._id}>
                    <td style={{ fontWeight: 600 }}>{item.name}</td>
                    <td className="mono">{item.code || "—"}</td>
                    <td
                      className="num"
                      style={{ color: "var(--red)", fontWeight: 700 }}
                    >
                      {formatNum(item.stock)}
                    </td>
                    <td className="num" style={{ color: "var(--amber)" }}>
                      {formatNum(item.minStock)}
                    </td>
                    <td>{item.uom || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeFilter === "po-matching" && (
        <div className="card">
          <SectionHeader
            title="Purchase Orders Pending Match"
            count={unmatchedPOs.length}
            activeFilter={activeFilter}
            onClear={() => setActiveFilter(null)}
          />
          <POTable pos={unmatchedPOs} />
        </div>
      )}

      {activeFilter === "live-stock" && (
        <div className="card">
          <SectionHeader
            title="Live Stock Items"
            count={allStockRows.length}
            activeFilter={activeFilter}
            onClear={() => setActiveFilter(null)}
          />
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Material</th>
                  <th>Code</th>
                  <th className="num">Stock</th>
                  <th className="num">Min Stock</th>
                  <th>UOM</th>
                </tr>
              </thead>
              <tbody>
                {allStockRows.map((item) => (
                  <tr key={item._id}>
                    <td style={{ fontWeight: 600 }}>{item.name}</td>
                    <td className="mono">{item.code || "—"}</td>
                    <td
                      className="num"
                      style={{
                        color:
                          item.stock <= 0
                            ? "var(--red)"
                            : item.minStock > 0 && item.stock < item.minStock
                              ? "var(--amber)"
                              : "inherit",
                        fontWeight: 600,
                      }}
                    >
                      {formatNum(item.stock)}
                    </td>
                    <td className="num">{formatNum(item.minStock)}</td>
                    <td>{item.uom || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeFilter === "total-inward" && (
        <RecentEntries
          kind="inward"
          title="Latest inward entries"
          totalCount={summary?.totals?.inwardCount || 0}
          activeFilter={activeFilter}
          onClear={() => setActiveFilter(null)}
          showVendor
        />
      )}

      {activeFilter === "total-outward" && (
        <RecentEntries
          kind="outward"
          title="Latest outward entries"
          totalCount={summary?.totals?.outwardCount || 0}
          activeFilter={activeFilter}
          onClear={() => setActiveFilter(null)}
        />
      )}

      {/* PR table */}
      {activeFilter !== "low-stock" &&
        activeFilter !== "po-matching" &&
        activeFilter !== "live-stock" &&
        activeFilter !== "total-inward" &&
        activeFilter !== "total-outward" && (
          <div className="card">
            <SectionHeader
              title={
                activeFilter
                  ? `${STATUS_LABEL[activeFilter] || activeFilter} — PRs`
                  : "Purchase Requests"
              }
              count={filteredPRs.length}
              activeFilter={activeFilter}
              onClear={() => setActiveFilter(null)}
            />
            <PRTable
              prs={filteredPRs}
              expanded={expanded}
              setExpanded={setExpanded}
              stockMap={stockMap}
              showActions={false}
              navigate={navigate}
            />
          </div>
        )}
    </>
  );
}

// ── Shared PR Table ────────────────────────────────────────────────────────────
function PRTable({
  prs,
  expanded,
  setExpanded,
  stockMap,
  showActions,
  navigate,
  canApprove,
  canCreatePO,
}) {
  return (
    <div className="tablewrap">
      <table>
        <thead>
          <tr>
            <th>PR No</th>
            <th>Date</th>
            <th>Project</th>
            <th>Request From</th>
            <th>Requested by</th>
            <th>Items</th>
            <th>Status</th>
            {showActions && <th></th>}
          </tr>
        </thead>
        <tbody>
          {prs.map((pr) => (
            <React.Fragment key={pr._id}>
              <tr
                style={{ cursor: "pointer" }}
                onClick={() =>
                  setExpanded((x) => (x === pr._id ? null : pr._id))
                }
              >
                <td className="mono" style={{ fontWeight: 600 }}>
                  {pr.prNumber}
                </td>
                <td className="nowrap">{toDDMMYYYY(pr.date)}</td>
                <td className="pr-project">{pr.projectName || "—"}</td>
                <td className="pr-request-from">{pr.requestFrom || "—"}</td>
                <td className="nowrap">{pr.requestedByName}</td>
                <td>{pr.items.length}</td>
                <td>
                  <span className={`tag ${pr.status}`}>
                    {STATUS_LABEL[pr.status] || pr.status}
                  </span>
                </td>
                {showActions && (
                  <td onClick={(e) => e.stopPropagation()}>
                    {canCreatePO &&
                      ["approved", "partial"].includes(pr.status) && (
                        <button
                          className="btn btn-sm btn-in"
                          onClick={() => navigate("/purchase-orders")}
                        >
                          Pending Create PO
                        </button>
                      )}
                    {canApprove && pr.status === "pending" && (
                      <button
                        className="btn btn-sm btn-in"
                        onClick={() => navigate("/purchase-requests")}
                      >
                        Approve
                      </button>
                    )}
                  </td>
                )}
              </tr>
              {expanded === pr._id && (
                <tr>
                  <td
                    colSpan={showActions ? 8 : 7}
                    style={{ background: "var(--paper-dim)" }}
                  >
                    <div style={{ padding: "14px 6px" }}>
                      <div className="tablewrap" style={{ marginBottom: 10 }}>
                        <table>
                          <thead>
                            <tr>
                              <th>Material</th>
                              <th>Code</th>
                              <th>Category</th>
                              <th>UOM</th>
                              <th className="num">Qty</th>
                              <th className="num">Current Stock</th>
                              <th>Remarks</th>
                            </tr>
                          </thead>
                          <tbody>
                            {pr.items.map((it, i) => {
                              const stock = stockMap[it.name] ?? null;
                              const isLow = stock !== null && stock < it.qty;
                              return (
                                <tr key={i}>
                                  <td>{it.name}</td>
                                  <td className="mono">{it.code || "—"}</td>
                                  <td>{it.category || "—"}</td>
                                  <td>{it.uom || "—"}</td>
                                  <td className="num">{formatNum(it.qty)}</td>
                                  <td className="num">
                                    {stock !== null ? (
                                      <strong
                                        style={{
                                          color:
                                            stock <= 0
                                              ? "var(--red)"
                                              : isLow
                                                ? "var(--amber)"
                                                : "var(--teal-dark)",
                                        }}
                                      >
                                        {formatNum(stock)}
                                      </strong>
                                    ) : (
                                      <span style={{ color: "var(--text-3)" }}>
                                        —
                                      </span>
                                    )}
                                  </td>
                                  <td>{it.remarks || "—"}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                      {pr.status === "rejected" && pr.rejectReason && (
                        <p style={{ fontSize: 12.5, color: "var(--red)" }}>
                          <strong>Rejection reason:</strong> {pr.rejectReason}
                        </p>
                      )}
                      {Array.isArray(pr.history) && pr.history.length > 0 && (
                        <div
                          style={{
                            fontSize: 11.5,
                            color: "#8a8270",
                            lineHeight: 1.7,
                            marginTop: 8,
                          }}
                        >
                          {pr.history.map((h, i) => (
                            <div key={i}>
                              • {STATUS_LABEL[h.status] || h.status} by{" "}
                              {h.byName} —{" "}
                              {new Date(h.at).toLocaleString("en-IN")}
                              {h.note ? ` — ${h.note}` : ""}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              )}
            </React.Fragment>
          ))}
        </tbody>
      </table>
      {!prs.length && <div className="empty">No purchase requests found.</div>}
    </div>
  );
}

// ── Shared PO Table ────────────────────────────────────────────────────────────
function POTable({ pos }) {
  return (
    <div className="tablewrap">
      <table>
        <thead>
          <tr>
            <th>PO No</th>
            <th>PO Date</th>
            <th>Expected Date</th>
            <th>PR No</th>
            <th>Vendor</th>
            <th>Items</th>
            <th className="num">Total Value</th>
            <th>Created by</th>
          </tr>
        </thead>
        <tbody>
          {pos.map((po) => {
            const totalValue = (po.items || []).reduce(
              (s, i) => s + i.orderedQty * (i.price || 0),
              0,
            );
            return (
              <tr key={po._id}>
                <td className="mono" style={{ fontWeight: 600 }}>
                  {po.poNumber}
                </td>
                <td className="nowrap">{toDDMMYYYY(po.poDate)}</td>
                <td className="nowrap">
                  {po.poExpectedDate ? toDDMMYYYY(po.poExpectedDate) : "—"}
                </td>
                <td className="mono">{po.prNumber}</td>
                <td>{po.vendorName}</td>
                <td>{po.items?.length || 0}</td>
                <td className="num">
                  {totalValue > 0
                    ? totalValue.toLocaleString("en-IN", {
                        minimumFractionDigits: 2,
                      })
                    : "—"}
                </td>
                <td>{po.createdByName}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!pos.length && <div className="empty">No purchase orders yet.</div>}
    </div>
  );
}

// ── Main Dashboard wrapper ─────────────────────────────────────────────────────
export default function Dashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const dashboardType =
    location.pathname === "/dashboard/admin"
      ? "admin"
      : location.pathname === "/dashboard/purchase"
        ? "purchase"
        : "store";

  const [requests, setRequests] = useState([]);
  const [pos, setPos] = useState([]);
  const [master, setMaster] = useState([]);
  const [summary, setSummary] = useState(null);
  const [pendingPrices, setPendingPrices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    try {
      const [r, p, m, s, pending] = await Promise.all([
        getPurchaseRequests(),
        getPurchaseOrders(),
        getMaster(),
        getStockSummary(),
        getInward({ unpriced: 1, page: 1, limit: 50 }),
      ]);
      setRequests(unwrapList(r));
      setPos(unwrapList(p));
      setMaster(unwrapList(m));
      setSummary(s);
      setPendingPrices(listMeta(pending).items);
      setErr("");
    } catch (e) {
      // Handle token expiration - redirect to login
      if (e.message?.includes("Invalid or expired token") || 
          e.message?.includes("No token provided") ||
          e.message?.includes("Session expired")) {
        sessionStorage.removeItem("sy_token");
        sessionStorage.removeItem("sy_user");
        navigate("/login");
        return;
      }
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }, [navigate]);
  useEffect(() => {
    load();
  }, [load]);

  // Shared computed values — memoized so role dashboards don't re-scan
  // ~15k transaction rows on every render.
  const { counts, posByPrId, stockMap, lowStockItems } = useMemo(() => {
    const counts = requests.reduce((acc, r) => {
      acc[r.status] = (acc[r.status] || 0) + 1;
      return acc;
    }, {});

    const posByPrId = pos.reduce((acc, po) => {
      const key = String(po.prId);
      if (!acc[key]) acc[key] = [];
      acc[key].push(po);
      return acc;
    }, {});

    const { inMap, outMap } = summaryToMaps(summary);
    const stockMap = stockMapFromSummary(master, summary);
    const lowStockItems = [];
    for (const m of master) {
      const k = (m.name || "").trim().toLowerCase();
      const stock = (inMap.get(k) || 0) - (outMap.get(k) || 0);
      const minStock = parseFloat(m.minStock) || 0;
      if (minStock > 0 && stock < minStock) {
        lowStockItems.push({ ...m, stock, minStock });
      }
    }

    return { counts, posByPrId, stockMap, lowStockItems };
  }, [requests, pos, master, summary]);

  const sharedProps = {
    requests,
    pos,
    master,
    inward: summaryAsInwardRows(summary),
    outward: summaryAsOutwardRows(summary),
    summary,
    pendingPrices,
    stockMap,
    lowStockItems,
    counts,
    posByPrId,
    navigate,
  };

  const roleLabel = { admin: "Admin", purchase: "Purchase", store: "Store" }[
    dashboardType
  ];

  return (
    <div className="dash-page page-compact">
      <style>{`
        .dash-page .pagehead { margin-bottom: 10px; }
        .dash-page .pagehead h2 {
          margin: 0;
          font-size: 18px;
          font-weight: 700;
        }
        .dash-page .pagehead-text p {
          margin: 4px 0 0;
          font-size: 12.5px;
          color: var(--text-3);
        }
        .dash-page .statrow {
          display: grid !important;
          grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)) !important;
          gap: 8px !important;
          margin-bottom: 12px !important;
        }
        .dash-page .stat {
          min-width: 0 !important;
          padding: 10px 12px 9px !important;
          border-radius: var(--radius) !important;
          gap: 4px !important;
          box-shadow: var(--shadow-xs) !important;
        }
        .dash-page .stat:hover {
          transform: none !important;
          box-shadow: var(--shadow-sm) !important;
        }
        .dash-page .stat::before {
          height: 2px !important;
        }
        .dash-page .stat .label {
          font-size: 9.5px !important;
          letter-spacing: 0.06em !important;
          line-height: 1.25 !important;
          word-break: break-word !important;
          white-space: normal !important;
        }
        .dash-page .stat .value {
          font-size: 20px !important;
          line-height: 1.1 !important;
        }
        .dash-page .dash-charts {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
          gap: 10px;
          margin-bottom: 12px;
          min-width: 0;
        }
        .dash-page .dash-charts .card {
          margin-bottom: 0 !important;
          padding: 10px 12px !important;
        }
        .dash-page .dash-charts .card h3,
        .dash-page .card h3 {
          margin: 0 0 8px !important;
          font-size: 10px !important;
          letter-spacing: 0.08em;
        }
        .dash-page .card {
          padding: 10px 12px !important;
          margin-bottom: 10px !important;
        }
        .dash-page .tablewrap th,
        .dash-page .tablewrap td {
          padding: 5px 7px !important;
          font-size: 11.5px !important;
        }
        .dash-page .tablewrap thead th {
          padding: 5px 7px !important;
          font-size: 9px !important;
        }
        .dash-page .dash-chart {
          width: 100%;
          min-width: 0;
          overflow: hidden;
        }
        .dash-page .dash-chart--sm .recharts-responsive-container {
          max-height: 160px;
        }
        @media (max-width: 720px) {
          .dash-page .pagehead { margin-bottom: 8px; }
          .dash-page .pagehead h2 { font-size: 15px; }
          .dash-page .pagehead-text p { display: none; }
          .dash-page .statrow {
            grid-template-columns: repeat(2, 1fr) !important;
            gap: 6px !important;
            margin-bottom: 10px !important;
          }
          .dash-page .stat {
            padding: 8px 10px 7px !important;
          }
          .dash-page .stat .label {
            font-size: 9px !important;
          }
          .dash-page .stat .value {
            font-size: 17px !important;
          }
          .dash-page .dash-charts {
            grid-template-columns: 1fr;
            gap: 8px;
            margin-bottom: 10px;
          }
          .dash-page .dash-charts .card,
          .dash-page .card {
            padding: 8px 10px !important;
            margin-bottom: 8px !important;
          }
          .dash-page .tablewrap {
            overflow-x: auto;
            -webkit-overflow-scrolling: touch;
          }
          .dash-page .tablewrap table {
            width: max-content;
            min-width: 100%;
          }
          .dash-page .tablewrap th,
          .dash-page .tablewrap td {
            padding: 4px 8px !important;
            font-size: 11px !important;
            white-space: nowrap;
            overflow-wrap: normal !important;
            word-break: normal !important;
            hyphens: none;
          }
          /* Wrap long labels at spaces only — never mid-word */
          .dash-page .tablewrap td.pr-project,
          .dash-page .tablewrap td.pr-request-from {
            white-space: normal;
            overflow-wrap: break-word;
            word-break: normal;
            max-width: 11.5rem;
            line-height: 1.35;
          }
          .dash-page .tablewrap td[colspan] {
            white-space: normal;
          }
        }
      `}</style>

      <div className="pagehead">
        <div className="pagehead-text">
          <h2>{roleLabel} Dashboard</h2>
          <p>
            {dashboardType === "admin" &&
              "Full overview of purchase requests, orders, stock and alerts."}
            {dashboardType === "purchase" &&
              "Purchase team view of orders, pricing, vendor and stock value."}
            {dashboardType === "store" &&
              "Store team view of inward, outward, PR and live stock."}
          </p>
        </div>
      </div>

      {err && (
        <p className="msg err" style={{ marginBottom: 10 }}>
          Error loading data: {err}
        </p>
      )}
      {loading && (
        <p style={{ color: "var(--text-3)", fontSize: 12.5 }}>Loading…</p>
      )}

      {!loading && (
        <>
          {dashboardType === "admin" && <AdminDashboard {...sharedProps} />}

          {dashboardType === "purchase" && (
            <PurchaseDashboard {...sharedProps} />
          )}

          {dashboardType === "store" && <StoreDashboard {...sharedProps} />}
        </>
      )}
    </div>
  );
}