import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  getMaster,
  addMaterial,
  updateMaterial,
  setMaterialActive,
  bulkMaster,
  deleteMaterial,
  getStockMaterialNameValues,
  renameStockMaterialNames,
  unwrapList,
} from "../api/api";

const isMaterialActive = (m) => m?.active !== false;
import { useAuth } from "../context/AuthContext";
import { readSheetFile, pickCol, exportXlsx } from "../utils/helpers";
import Pagination from "../components/Pagination";
import useClientPagination from "../hooks/useClientPagination";
import RenameFieldNames from "../components/RenameFieldNames";

const EMPTY = {
  name: "",
  type: "",
  code: "",
  category: "",
  uom: "",
  minStock: "",
};

const STOCK_NAME_FIELDS = [{ key: "name", label: "Material name" }];

export default function MasterList() {
  const { user } = useAuth();
  const [list, setList] = useState([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all"); // all | active | inactive
  const [form, setForm] = useState(EMPTY);
  const [editingId, setEditingId] = useState(null);
  const [msg, setMsg] = useState({ text: "", ok: true });
  const [uploadMsg, setUploadMsg] = useState({ text: "", ok: true });
  const [renameOpen, setRenameOpen] = useState(false);
  const [togglingId, setTogglingId] = useState(null);
  const isViewerOnly = user?.role === "viewer";
  const isAdmin = user?.role === "admin";
  const isPurchase = user?.role === "purchase";
  const canFixPastNames = isAdmin || isPurchase;
  const canToggleActive = isAdmin || isPurchase;

  const load = useCallback(async () => {
    try {
      setList(unwrapList(await getMaster()));
    } catch {}
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(
    () =>
      list.filter((m) => {
        const q = search.trim().toLowerCase();
        const matchesSearch =
          !q ||
          m.name.toLowerCase().includes(q) ||
          (m.code || "").toLowerCase().includes(q);
        if (!matchesSearch) return false;
        if (statusFilter === "active") return isMaterialActive(m);
        if (statusFilter === "inactive") return !isMaterialActive(m);
        return true;
      }),
    [list, search, statusFilter],
  );

  const activeCount = useMemo(
    () => list.filter(isMaterialActive).length,
    [list],
  );
  const inactiveCount = list.length - activeCount;
  const { pageItems, page, pageSize, total, setPage, setPageSize } =
    useClientPagination(filtered, 25);

function dedupeCategories(items) {
  const map = new Map(); // key: lowercase, value: original casing to display
  items.forEach((c) => {
    const raw = (c || "").trim();
    if (!raw) return;
    const key = raw.toLowerCase();
    if (!map.has(key)) map.set(key, raw); // keeps first-seen casing
  });
  return [...map.values()].sort((a, b) => a.localeCompare(b));
}

const categoryOptions = useMemo(
  () => dedupeCategories(list.map((m) => m.category)),
  [list],
);
  const numMinStock = (v) => Number(v) || 0;

  // The material currently being edited (if any), looked up fresh from `list`
  // so we always check its LATEST saved minStock — not a stale snapshot.
  const editingMaterial = editingId
    ? list.find((m) => m._id === editingId)
    : null;

  // Minimum Stock rule: while a material's saved minStock is still 0/unset,
  // anyone with page access (any non-viewer — this explicitly includes the
  // "purchase" role) can set it. Once it's been set to a non-zero value,
  // only an admin can change it further. This only applies when EDITING an
  // existing material — a brand new material (not yet in the list) always
  // starts at 0, so anyone with access can set its initial value.
  const minStockLocked =
    !!editingMaterial &&
    numMinStock(editingMaterial.minStock) !== 0 &&
    !isAdmin;

  async function handleAdd(e) {
    e.preventDefault();
    setMsg({ text: "", ok: true });
    if (isViewerOnly) {
      setMsg({ text: "Viewer accounts can only view master data.", ok: false });
      return;
    }
    if (!form.name.trim()) {
      setMsg({ text: "Material name is required.", ok: false });
      return;
    }
    const payload = {
      ...form,
      minStock: form.minStock === "" ? 0 : parseFloat(form.minStock) || 0,
    };
    // Defense in depth: even if the disabled input were somehow bypassed,
    // never let a non-admin change an already-set minStock via this form.
    if (minStockLocked) {
      payload.minStock = editingMaterial.minStock;
    }
    try {
      if (editingId) {
        const res = await updateMaterial(editingId, payload);
        const inN = Number(res?.inwardUpdated) || 0;
        const outN = Number(res?.outwardUpdated) || 0;
        const syncNote =
          inN || outN
            ? ` Synced ${inN} inward and ${outN} outward row(s).`
            : "";
        setMsg({
          text: `"${form.name}" updated successfully.${syncNote}`,
          ok: true,
        });
        setEditingId(null);
      } else {
        await addMaterial(payload);
        setMsg({ text: `"${form.name}" added successfully.`, ok: true });
      }
      setForm(EMPTY);
      load();
      setTimeout(() => setMsg({ text: "", ok: true }), 5000);
    } catch (err) {
      setMsg({ text: err.message, ok: false });
    }
  }

  function handleEdit(m) {
    if (isViewerOnly) {
      setMsg({ text: "Viewer accounts can only view master data.", ok: false });
      return;
    }
    setEditingId(m._id);
    setForm({
      name: m.name || "",
      type: m.type || "",
      code: m.code || "",
      category: m.category || "",
      uom: m.uom || "",
      minStock: m.minStock ?? "",
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function handleCancelEdit() {
    setEditingId(null);
    setForm(EMPTY);
    setMsg({ text: "", ok: true });
  }

  async function handleDelete(m) {
    if (isViewerOnly) {
      setMsg({ text: "Viewer accounts can only view master data.", ok: false });
      return;
    }
    if (!window.confirm(`Remove "${m.name}" from the master list?`)) return;
    try {
      await deleteMaterial(m._id);
      load();
    } catch (err) {
      alert(err.message);
    }
  }

  async function handleToggleActive(m) {
    if (!canToggleActive) {
      setMsg({ text: "You do not have permission to activate or deactivate items.", ok: false });
      return;
    }
    const next = !isMaterialActive(m);
    const label = next ? "activate" : "deactivate";
    if (
      !window.confirm(
        next
          ? `Activate "${m.name}"? It will appear again in inward, outward, and purchase pickers.`
          : `Deactivate "${m.name}"? It will be hidden from new entries but kept in history and stock.`,
      )
    ) {
      return;
    }
    setTogglingId(m._id);
    try {
      const updated = await setMaterialActive(m._id, next);
      setList((prev) =>
        prev.map((row) =>
          row._id === m._id ? { ...row, active: updated?.active ?? next } : row,
        ),
      );
      setMsg({
        text: `"${m.name}" ${label}d successfully.`,
        ok: true,
      });
      setTimeout(() => setMsg({ text: "", ok: true }), 4000);
    } catch (err) {
      alert(err.message || `Could not ${label} material.`);
    } finally {
      setTogglingId(null);
    }
  }

  function exportAllItems() {
    if (!list.length) return;
    const headers = [
      "Material Name",
      "Material Type",
      "Materials Code",
      "Category",
      "UOM",
      "Minimum Stock",
      "Status",
    ];
    const rows = list
      .slice()
      .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))
      .map((m) => [
        m.name || "",
        m.type || "",
        m.code || "",
        m.category || "",
        m.uom || "",
        numMinStock(m.minStock),
        isMaterialActive(m) ? "Active" : "Inactive",
      ]);
    const dateStr = new Date().toISOString().slice(0, 10);
    exportXlsx(headers, rows, "Item Master", `item-master-${dateStr}.xlsx`);
  }

  async function handleFileUpload(e) {
    if (isViewerOnly) {
      setUploadMsg({ text: "Viewer accounts can only view master data.", ok: false });
      e.target.value = "";
      return;
    }
    const file = e.target.files[0];
    if (!file) return;
    setUploadMsg({ text: "Reading file…", ok: true });
    try {
      const rows = await readSheetFile(file);
      if (!rows.length) {
        setUploadMsg({ text: "Sheet is empty.", ok: false });
        return;
      }
      const materials = rows
        .map((row) => ({
          name: String(
            pickCol(row, ["materialname", "name", "material"]) || "",
          ).trim(),
          type: String(pickCol(row, ["materialtype", "type"]) || "").trim(),
          code: String(
            pickCol(row, ["materialscode", "materialcode", "code"]) || "",
          ).trim(),
          category: String(pickCol(row, ["category"]) || "").trim(),
          uom: String(
            pickCol(row, ["uom", "unit", "unitofmeasure"]) || "",
          ).trim(),
          minStock:
            parseFloat(
              pickCol(row, [
                "minimumstock",
                "minstock",
                "minqty",
                "minimumquantity",
                "reorderlevel",
              ]),
            ) || 0,
        }))
        .filter((m) => m.name);
      if (!materials.length) {
        setUploadMsg({
          text: "Could not find a Material Name column.",
          ok: false,
        });
        return;
      }
      const res = await bulkMaster(materials);
      setUploadMsg({
        text: `✓ ${res.added} materials loaded.${res.skipped ? ` ${res.skipped} skipped.` : ""}`,
        ok: true,
      });
      load();
    } catch (err) {
      setUploadMsg({ text: "Error: " + err.message, ok: false });
    }
    e.target.value = "";
  }

  return (
    <div className="ml-page page-compact">
      <style>{`
        .ml-page.page-compact {
          --input-h: 28px;
        }
        .ml-page .pagehead {
          margin-bottom: 8px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .ml-page .pagehead-text p { display: none; }
        .ml-page .pagehead h2 {
          font-size: 15px !important;
          margin: 0;
        }
        .ml-page .pagehead .btn {
          height: 28px !important;
          min-height: 28px !important;
          padding: 0 10px !important;
          font-size: 11px !important;
          width: auto !important;
          flex-shrink: 0;
        }
        @media (max-width: 720px) {
          .ml-page .pagehead {
            flex-direction: column;
            align-items: stretch;
          }
          .ml-page .pagehead .btn {
            width: 100% !important;
            justify-content: center !important;
          }
        }
        .ml-page .card {
          padding: 8px 10px !important;
          margin-bottom: 8px !important;
        }
        .ml-page .card h3 {
          margin: 0 0 6px !important;
          font-size: 10px !important;
          letter-spacing: 0.08em;
        }
        .ml-page .formgrid {
          display: grid !important;
          grid-template-columns: 1fr 1fr !important;
          gap: 6px 8px !important;
        }
        .ml-page .formgrid .field.full {
          grid-column: 1 / -1;
        }
        .ml-page .field {
          gap: 2px !important;
        }
        .ml-page .field label {
          font-size: 10px !important;
          margin: 0 !important;
        }
        .ml-page .field input,
        .ml-page .field select,
        .ml-page.page-compact .field input,
        .ml-page.page-compact .field select {
          height: 28px !important;
          min-height: 28px !important;
          max-height: 28px !important;
          padding: 2px 8px !important;
          font-size: 12px !important;
          box-sizing: border-box !important;
          border-radius: 6px !important;
        }
        .ml-page .uploadbox {
          padding: 6px 8px !important;
          border-width: 1px !important;
          border-radius: 6px !important;
          display: flex;
          flex-direction: column;
          align-items: stretch;
          gap: 4px;
        }
        .ml-page .uploadbox label {
          width: 100% !important;
          justify-content: center !important;
          padding: 0 10px !important;
          height: 28px !important;
          min-height: 28px !important;
          max-height: 28px !important;
          font-size: 11.5px !important;
          box-shadow: none !important;
          transform: none !important;
          gap: 5px !important;
          border-radius: 6px !important;
          line-height: 1 !important;
        }
        .ml-page .uploadbox label svg {
          width: 12px;
          height: 12px;
        }
        .ml-page .uploadbox .hint {
          display: none !important;
        }
        .ml-page .actionrow {
          display: flex !important;
          flex-direction: row !important;
          flex-wrap: wrap !important;
          align-items: center !important;
          gap: 6px !important;
          margin-top: 8px !important;
        }
        .ml-page .actionrow .btn {
          width: auto !important;
          height: 28px !important;
          min-height: 28px !important;
          padding: 0 12px !important;
          font-size: 11.5px !important;
        }
        .ml-page .ml-list-head {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 6px;
          flex-wrap: wrap;
          margin-bottom: 6px;
        }
        .ml-page .ml-list-head .btn {
          height: 28px !important;
          min-height: 28px !important;
          padding: 0 10px !important;
          font-size: 11px !important;
        }
        .ml-page .searchbar {
          display: flex !important;
          flex-direction: column !important;
          gap: 5px !important;
          margin-bottom: 6px !important;
        }
        .ml-page .searchbar input,
        .ml-page.page-compact .searchbar input {
          width: 100% !important;
          height: 28px !important;
          min-height: 28px !important;
          padding: 2px 10px !important;
          font-size: 12px !important;
          box-sizing: border-box !important;
        }
        .ml-page .ml-status {
          display: inline-flex;
          align-items: center;
          padding: 1px 6px;
          border-radius: 999px;
          font-size: 10px;
          font-weight: 700;
          line-height: 1.2;
          white-space: nowrap;
        }
        .ml-page .ml-status.on {
          background: #e6f6ed;
          color: #1b7a45;
        }
        .ml-page .ml-status.off {
          background: #f3f0ea;
          color: #8a8270;
        }
        .ml-page .ml-row-actions {
          display: inline-flex;
          align-items: center;
          justify-content: flex-start;
          gap: 4px;
          white-space: nowrap;
        }
        .ml-page .ml-row-actions .btn,
        .ml-page .ml-row-actions .btn-del {
          padding: 0 6px !important;
          font-size: 10.5px !important;
          height: 22px !important;
          min-height: 22px !important;
          line-height: 1 !important;
        }
        .ml-page .ml-row-actions .btn-del {
          min-width: 24px;
        }
        .ml-page th.ml-status-col,
        .ml-page td.ml-status-col {
          min-width: 68px;
          white-space: nowrap !important;
        }
        .ml-page td.ml-act-col {
          min-width: 110px;
          white-space: nowrap !important;
          text-align: left !important;
        }
        .ml-page .tablewrap {
          overflow-x: auto;
          -webkit-overflow-scrolling: touch;
        }
        .ml-page .tablewrap table {
          min-width: 720px;
          table-layout: auto;
        }
        .ml-page .tablewrap th,
        .ml-page .tablewrap td {
          padding: 3px 6px !important;
          font-size: 11px !important;
          line-height: 1.2 !important;
          vertical-align: middle !important;
        }
        .ml-page .tablewrap thead th {
          padding: 4px 6px !important;
          font-size: 8.5px !important;
        }
        .ml-page .tablewrap td.mono,
        .ml-page .tablewrap td.ml-type,
        .ml-page .tablewrap td.ml-code,
        .ml-page .tablewrap td.ml-uom,
        .ml-page .tablewrap td.ml-cat {
          white-space: nowrap !important;
          overflow-wrap: normal !important;
          word-break: normal !important;
        }
        .ml-page .tablewrap td.ml-name {
          white-space: nowrap !important;
          max-width: 180px;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .ml-page .ml-filter-btns {
          display: grid !important;
          grid-template-columns: repeat(3, 1fr) !important;
          gap: 4px !important;
          width: 100%;
        }
        .ml-page .ml-filter-btns .btn {
          width: 100% !important;
          justify-content: center !important;
          padding: 0 4px !important;
          font-size: 10.5px !important;
          height: 26px !important;
          min-height: 26px !important;
          white-space: nowrap;
        }
        @media (min-width: 721px) {
          .ml-page .formgrid {
            grid-template-columns: repeat(3, 1fr) !important;
          }
          .ml-page .searchbar {
            flex-direction: row !important;
            align-items: center !important;
          }
          .ml-page .searchbar input {
            flex: 1 1 200px !important;
            width: auto !important;
          }
          .ml-page .ml-filter-btns {
            display: flex !important;
            width: auto;
            grid-template-columns: none !important;
          }
          .ml-page .ml-filter-btns .btn {
            width: auto !important;
            padding: 0 10px !important;
            height: 28px !important;
            min-height: 28px !important;
            font-size: 11px !important;
          }
          .ml-page .pagehead-text p {
            display: block;
            font-size: 12.5px;
            margin: 2px 0 0;
          }
          .ml-page .pagehead h2 {
            font-size: 18px !important;
          }
        }
      `}</style>
      <div className="pagehead">
        <div className="pagehead-text">
          <h2>Item Material</h2>
          <p>
            Manage your material library. These details auto-fill every inward
            and outward entry.
          </p>
        </div>
        {canFixPastNames && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setRenameOpen(true)}
          >
            Fix past names
          </button>
        )}
      </div>

      {canFixPastNames && renameOpen && (
        <RenameFieldNames
          onClose={() => setRenameOpen(false)}
          onRenamed={load}
          fields={STOCK_NAME_FIELDS}
          loadValues={() => getStockMaterialNameValues()}
          renameValues={(_field, from, to) =>
            renameStockMaterialNames(from, to)
          }
          entityLabel="stock entry"
          entityLabelPlural="stock entries"
          confirmExtra="Inward and outward rows with the old name will be updated to match Item Master."
        />
      )}

      {!isViewerOnly && (
        <>
          {/* Upload */}
          <div className="card">
            <h3>Upload sheet</h3>
            <div className="uploadbox">
              <label htmlFor="masterfile">
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                >
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
                Choose sheet
              </label>
              <input
                type="file"
                id="masterfile"
                accept=".xlsx,.xls,.csv"
                onChange={handleFileUpload}
              />
              <div className="hint">
                Expected columns: <strong>Material Name</strong> (required),{" "}
                <strong>Qty</strong> — Optional: Material Type, Materials Code,
                Category, UOM, Minimum Stock — column order doesn't matter
              </div>
              {uploadMsg.text && (
                <div
                  className={`alert ${uploadMsg.ok ? "ok" : "err"}`}
                  style={{ marginTop: 14, textAlign: "left" }}
                >
                  {uploadMsg.text}
                </div>
              )}
            </div>
          </div>

          {/* Manual add */}
          <div className="card">
            <h3>{editingId ? "Edit material" : "Add material manually"}</h3>
            <form onSubmit={handleAdd}>
              <div className="formgrid">
                <div className="field full">
                  <label>
                    Material name <span style={{ color: "var(--red)" }}>*</span>
                  </label>
                  <input
                    value={form.name}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, name: e.target.value }))
                    }
                    placeholder="e.g. MS Pipe 50mm"
                  />
                </div>
                <div className="field">
                  <label>Material type</label>
                  <input
                    value={form.type}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, type: e.target.value }))
                    }
                    placeholder="e.g. Raw Material"
                  />
                </div>
                <div className="field code">
                  <label>Material code</label>
                  <input
                    value={form.code}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, code: e.target.value }))
                    }
                    placeholder="e.g. MS-PIPE-050"
                  />
                </div>
                <div className="field">
  <label>Category</label>
  <input
    value={form.category}
    onChange={(e) =>
      setForm((f) => ({ ...f, category: e.target.value }))
    }
    placeholder="e.g. Pipes"
    list="category-suggestions"
    autoComplete="off"
  />
</div>
<datalist id="category-suggestions">
  {categoryOptions.map((c) => (
    <option key={c} value={c} />
  ))}
</datalist>
                <div className="field">
                  <label>UOM</label>
                  <input
                    value={form.uom}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, uom: e.target.value }))
                    }
                    placeholder="e.g. Nos / Kg / Mtr"
                  />
                </div>
                <div className="field">
                  <label>
                    Minimum stock
                    {minStockLocked && (
                      <span
                        style={{
                          marginLeft: 6,
                          fontSize: 11,
                          fontWeight: 600,
                          color: "#8a8270",
                          textTransform: "none",
                        }}
                      >
                        (admin only once set)
                      </span>
                    )}
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={form.minStock}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, minStock: e.target.value }))
                    }
                    placeholder="e.g. 10"
                    disabled={minStockLocked}
                    title={
                      minStockLocked
                        ? "This material's minimum stock has already been set — only an admin can change it."
                        : undefined
                    }
                  />
                </div>
              </div>
              <div className="actionrow">
                <button className="btn btn-in btn-sm" type="submit">
                  {editingId ? "Update" : "Add material"}
                </button>
                {editingId && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={handleCancelEdit}
                  >
                    Cancel
                  </button>
                )}
                {msg.text && (
                  <span className={`msg ${msg.ok ? "ok" : "err"}`}>{msg.text}</span>
                )}
              </div>
            </form>
          </div>
        </>
      )}

      {/* Table */}
      <div className="card card-wide">
        <div className="ml-list-head">
          <h3 style={{ margin: 0 }}>
            Materials <span className="pill-count">{list.length || 0}</span>
            {msg.text && (
              <span
                className={`msg ${msg.ok ? "ok" : "err"}`}
                style={{ marginLeft: 8, fontSize: 12, fontWeight: 400 }}
              >
                {msg.text}
              </span>
            )}
          </h3>
          <button
            type="button"
            className="btn btn-in btn-sm"
            onClick={exportAllItems}
            disabled={!list.length}
            title="Download all materials as Excel"
          >
            Download Excel
          </button>
        </div>
        <div className="searchbar">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name or code…"
          />
          <div className="ml-filter-btns">
            {[
              { key: "all", label: `All (${list.length})` },
              { key: "active", label: `Active (${activeCount})` },
              { key: "inactive", label: `Inactive (${inactiveCount})` },
            ].map((opt) => (
              <button
                key={opt.key}
                type="button"
                className={`btn btn-sm ${statusFilter === opt.key ? "btn-in" : "btn-ghost"}`}
                onClick={() => setStatusFilter(opt.key)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
        <div className="tablewrap" style={{ maxHeight: "70vh", overflowY: "auto" }}>
          <table>
            <thead
              style={{
                position: "sticky",
                top: 0,
                zIndex: 2,
                background: "var(--paper-dim)",
              }}
            >
              <tr>
                <th>Material name</th>
                <th>Type</th>
                <th>Code</th>
                <th>Category</th>
                <th>UOM</th>
                <th className="num">Minimum stock</th>
                <th className="ml-status-col">Status</th>
                {!isViewerOnly && <th className="ml-act-col"></th>}
              </tr>
            </thead>
            <tbody>
              {pageItems.map((m) => {
                const active = isMaterialActive(m);
                return (
                <tr
                  key={m._id}
                  style={{
                    ...(editingId === m._id
                      ? { background: "var(--teal-light, #eef7f6)" }
                      : {}),
                    ...(!active ? { opacity: 0.72 } : {}),
                  }}
                >
                  <td className="ml-name" style={{ fontWeight: 500 }} title={m.name}>{m.name}</td>
                  <td className="ml-type" title={m.type}>{m.type}</td>
                  <td className="mono ml-code">{m.code}</td>
                  <td className="ml-cat" title={m.category}>{m.category}</td>
                  <td className="ml-uom">{m.uom}</td>
                  <td className="num">
                    {m.minStock ?? 0}
                    {numMinStock(m.minStock) !== 0 && !isAdmin && (
                      <span
                        title="Only an admin can change this once set"
                        style={{
                          marginLeft: 6,
                          fontSize: 11,
                          color: "#8a8270",
                        }}
                      >
                        🔒
                      </span>
                    )}
                  </td>
                  <td className="ml-status-col">
                    <span className={`ml-status ${active ? "on" : "off"}`}>
                      {active ? "Active" : "Inactive"}
                    </span>
                  </td>
                  {!isViewerOnly && (
                    <td className="ml-act-col">
                      <div className="ml-row-actions">
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() => handleEdit(m)}
                        >
                          Edit
                        </button>
                        {canToggleActive && (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => handleToggleActive(m)}
                            disabled={togglingId === m._id}
                            title={active ? "Deactivate item" : "Activate item"}
                          >
                            {togglingId === m._id
                              ? "…"
                              : active
                                ? "Off"
                                : "On"}
                          </button>
                        )}
                        <button
                          className="btn-del btn-sm"
                          onClick={() => handleDelete(m)}
                          title="Delete material"
                        >
                          🗑
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              );
              })}
            </tbody>
          </table>
        </div>
        <Pagination
          page={page}
          pageSize={pageSize}
          total={total}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
        {!list.length && (
          <div className="empty">
            No materials yet.
            <p>Upload a sheet above or add materials manually.</p>
          </div>
        )}
        {!!list.length && !filtered.length && (
          <div className="empty">
            No materials match this filter.
          </div>
        )}
      </div>
    </div>
  );
}