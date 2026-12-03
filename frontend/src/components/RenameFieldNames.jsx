import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { getInwardNameValues, renameInwardNames } from "../api/api";

/** Display-ish normalize (trim / case / spaces). */
function normalizeName(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Stronger match key so near-duplicates group together in Fix names:
 * "A S Engineering" ≈ "AS Engineering", "C - Tech" ≈ "CTECH",
 * "Architecture & …" ≈ "Architects And …".
 */
function matchKey(value) {
  return normalizeName(value)
    .replace(/&/g, " and ")
    .replace(/\barchitectures?\b/g, "architect")
    .replace(/\barchitects\b/g, "architect")
    .replace(/\belectronics\b/g, "electronic")
    .replace(/\band\b/g, " ")
    .replace(/[^a-z0-9]+/g, "");
}

function groupValues(values) {
  const map = new Map();
  for (const row of values || []) {
    const key = matchKey(row.value);
    if (!key) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  return [...map.values()]
    .map((items) => ({
      items: items.slice().sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)),
      total: items.reduce((sum, item) => sum + (item.count || 0), 0),
      mixed: items.length > 1,
    }))
    .sort((a, b) => {
      if (a.mixed !== b.mixed) return a.mixed ? -1 : 1;
      return b.total - a.total;
    });
}

const INWARD_FIELDS = [
  { key: "vendor", label: "Vendor" },
  { key: "category", label: "Category" },
];

/**
 * Fix duplicate names UI.
 * Defaults match Inward. Pass fields + loadValues + renameValues for Job Orders etc.
 */
export default function RenameFieldNames({
  onClose,
  onRenamed,
  fields = INWARD_FIELDS,
  loadValues = getInwardNameValues,
  renameValues = renameInwardNames,
  entityLabel = "inward entry",
  entityLabelPlural = "inward entries",
  confirmExtra = "",
}) {
  const [field, setField] = useState(fields[0]?.key || "vendor");
  const [values, setValues] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(() => new Set());
  const [renameTo, setRenameTo] = useState("");

  useEffect(() => {
    if (!fields.some((f) => f.key === field) && fields[0]) {
      setField(fields[0].key);
    }
  }, [fields, field]);

  useEffect(() => {
    let cancel = false;
    setLoading(true);
    setErr("");
    setSelected(new Set());
    setRenameTo("");
    setNotice("");
    loadValues(field)
      .then((data) => {
        if (!cancel) setValues(Array.isArray(data?.values) ? data.values : []);
      })
      .catch((e) => {
        if (!cancel) setErr(e.message || "Could not load names");
      })
      .finally(() => {
        if (!cancel) setLoading(false);
      });
    return () => {
      cancel = true;
    };
  }, [field, loadValues]);

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const grouped = groupValues(values);
    if (!q) return grouped;
    return grouped.filter((group) =>
      group.items.some((item) => item.value.toLowerCase().includes(q))
    );
  }, [values, search]);

  const mixedCount = useMemo(
    () => groupValues(values).filter((group) => group.mixed).length,
    [values]
  );

  const activeField = fields.find((f) => f.key === field) || fields[0];
  const label = activeField?.label || field;

  function toggle(value) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });
  }

  function toggleGroup(group) {
    const names = group.items.map((item) => item.value);
    const allOn = names.every((name) => selected.has(name));
    setSelected((prev) => {
      const next = new Set(prev);
      names.forEach((name) => {
        if (allOn) next.delete(name);
        else next.add(name);
      });
      return next;
    });
  }

  async function rename() {
    const from = [...selected];
    const to = renameTo.trim().replace(/\s+/g, " ");
    if (!from.length) {
      setErr("Select the names you want to change.");
      return;
    }
    if (!to) {
      setErr("Type the correct name.");
      return;
    }
    const changing = from.filter((name) => name !== to);
    if (!changing.length) {
      setErr("The selected names are already that spelling.");
      return;
    }
    const plural = changing.length === 1 ? entityLabel : entityLabelPlural;
    if (
      !window.confirm(
        `Rename ${changing.length} ${label} name${changing.length === 1 ? "" : "s"} to "${to}"?\n\nEvery ${plural} using those names will be updated.${confirmExtra ? `\n${confirmExtra}` : ""}`
      )
    ) {
      return;
    }
    setSaving(true);
    setErr("");
    setNotice("");
    try {
      const result = await renameValues(field, changing, to);
      const n = result.updated || 0;
      setNotice(
        `Updated ${n} ${n === 1 ? entityLabel : entityLabelPlural} to "${result.to || to}".`
      );
      setSelected(new Set());
      setRenameTo("");
      const data = await loadValues(field);
      setValues(Array.isArray(data?.values) ? data.values : []);
      if (onRenamed) await onRenamed();
    } catch (e) {
      setErr(e.message || "Could not rename");
    } finally {
      setSaving(false);
    }
  }

  return createPortal(
    <div style={overlay} onClick={onClose}>
      <div style={panel} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div style={head}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <h3 style={titleStyle}>Fix duplicate names</h3>
            <p style={hint}>
              Select spellings → type correct name → Rename.
              Near-matches grouped first
              {mixedCount > 0 ? ` · ${mixedCount} group${mixedCount === 1 ? "" : "s"}` : ""}.
            </p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" style={btnCompact} onClick={onClose}>
            Close
          </button>
        </div>

        <div style={tabs}>
          {fields.map((f) => (
            <button
              key={f.key}
              type="button"
              className={field === f.key ? "btn btn-in btn-sm" : "btn btn-ghost btn-sm"}
              style={btnCompact}
              onClick={() => setField(f.key)}
            >
              {f.label}
            </button>
          ))}
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`Search ${label.toLowerCase()}`}
            style={{ ...inputStyle, flex: 1, minWidth: 120 }}
          />
        </div>

        {err && <div className="alert err" style={{ marginBottom: 6, padding: "6px 8px", fontSize: 12 }}>{err}</div>}
        {notice && <div className="alert ok" style={{ marginBottom: 6, padding: "6px 8px", fontSize: 12 }}>{notice}</div>}

        <div style={listBox}>
          {loading && <p style={hint}>Loading names…</p>}
          {!loading && !groups.length && <p style={hint}>No {label.toLowerCase()} names found.</p>}
          {!loading &&
            groups.map((group) => (
              <div
                key={group.items.map((item) => item.value).join("|")}
                style={{
                  ...groupBox,
                  borderColor: group.mixed ? "var(--amber, #c8861b)" : "var(--line, #e4e0d8)",
                }}
              >
                <div style={groupHead}>
                  <span style={{ fontSize: 11, color: "var(--text-3)", lineHeight: 1.3 }}>
                    {group.mixed
                      ? `Likely same · ${group.items.length} spellings · ${group.total}`
                      : group.total === 1
                      ? "1 challan"
                      : `${group.total} challans`}
                  </span>
                  {(group.mixed || group.items.length > 1) && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={btnCompact}
                      onClick={() => toggleGroup(group)}
                    >
                      {group.items.every((item) => selected.has(item.value))
                        ? "Clear"
                        : "Select all"}
                    </button>
                  )}
                </div>
                {group.items.map((item) => (
                  <div key={item.value} style={rowStyle}>
                    <label style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, minWidth: 0, cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={selected.has(item.value)}
                        onChange={() => toggle(item.value)}
                      />
                      <span style={{ flex: 1, fontWeight: 600, fontSize: 13, lineHeight: 1.25, wordBreak: "break-word" }}>
                        {item.value}
                      </span>
                      <span style={{ color: "var(--text-3)", fontSize: 11, whiteSpace: "nowrap" }}>
                        {item.count}
                      </span>
                    </label>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={btnCompact}
                      onClick={() => setRenameTo(item.value)}
                    >
                      Use
                    </button>
                  </div>
                ))}
              </div>
            ))}
        </div>

        <div style={footer}>
          <input
            value={renameTo}
            onChange={(e) => setRenameTo(e.target.value)}
            placeholder={`Correct ${label.toLowerCase()} name`}
            style={{ ...inputStyle, flex: 1 }}
          />
          <button
            type="button"
            className="btn btn-in btn-sm"
            style={btnCompact}
            disabled={saving || !selected.size}
            onClick={rename}
          >
            {saving ? "…" : `Rename${selected.size ? ` ${selected.size}` : ""}`}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

const overlay = {
  position: "fixed",
  inset: 0,
  background: "rgba(20, 16, 12, 0.45)",
  zIndex: 80,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 10,
};

const panel = {
  width: "min(720px, 100%)",
  maxHeight: "min(90vh, 820px)",
  overflow: "auto",
  background: "var(--paper, #fff)",
  borderRadius: 10,
  padding: 10,
  boxShadow: "0 16px 50px rgba(0,0,0,0.18)",
  fontSize: 13,
};

const head = {
  display: "flex",
  justifyContent: "space-between",
  gap: 8,
  alignItems: "flex-start",
  marginBottom: 8,
};

const titleStyle = {
  margin: 0,
  fontSize: 15,
  fontWeight: 700,
  lineHeight: 1.2,
};

const hint = {
  margin: "3px 0 0",
  fontSize: 11,
  color: "var(--text-3)",
  lineHeight: 1.35,
};

const tabs = {
  display: "flex",
  gap: 5,
  alignItems: "center",
  flexWrap: "wrap",
  marginBottom: 8,
};

const listBox = {
  display: "flex",
  flexDirection: "column",
  gap: 5,
  maxHeight: "54vh",
  overflow: "auto",
  marginBottom: 8,
};

const groupBox = {
  border: "1px solid var(--line, #e4e0d8)",
  borderRadius: 6,
  padding: "5px 7px",
};

const groupHead = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 6,
  marginBottom: 2,
};

const rowStyle = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  padding: "2px 0",
  cursor: "pointer",
};

const footer = {
  display: "flex",
  gap: 6,
  alignItems: "center",
  position: "sticky",
  bottom: 0,
  background: "var(--paper, #fff)",
  paddingTop: 6,
};

const inputStyle = {
  height: 30,
  border: "1px solid var(--line, #d9d3c7)",
  borderRadius: 6,
  padding: "0 8px",
  font: "inherit",
  fontSize: 13,
};

const btnCompact = {
  height: 28,
  minHeight: 28,
  padding: "0 8px",
  fontSize: 12,
  lineHeight: 1,
};
