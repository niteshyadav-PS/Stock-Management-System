import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { getPoMatching, unwrapList } from '../api/api';
import {toDDMMYYYY} from '../utils/helpers';
import Pagination from '../components/Pagination';
import useClientPagination from '../hooks/useClientPagination';

const STATUS_LABEL = {
  received: 'Fully Received',
  partial: 'Partially Received',
  pending: 'Pending Inward Entry',
};

export default function PoMatching() {
  const navigate = useNavigate();
  const [rows,        setRows]        = useState([]);
  const [loading,     setLoading]     = useState(true);
  const [err,         setErr]         = useState('');
  const [expanded,    setExpanded]    = useState(null);
  const [filter,      setFilter]      = useState('all'); // all | pending | partial | received
  const [search,      setSearch]      = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getPoMatching();
      setRows(unwrapList(data));
    } catch (e) { setErr(e.message); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Same hand-off shape the Purchase Request page uses when it sends
  // someone to Inward to receive against a PO: `presetPo` preselects the
  // PO dropdown there, `prNumber`/`prPoNumbers` drive the small banner.
  function goToInward(po) {
    navigate('/inward', {
      state: {
        presetPoId: po._id,
        presetPo: po.poNumber,
        prNumber: po.prNumber || undefined,
        prPoNumbers: [po.poNumber],
      },
    });
  }

  const counts = useMemo(
    () => rows.reduce((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc; }, {}),
    [rows],
  );

  const visible = useMemo(() => rows.filter(r => {
    if (filter !== 'all' && r.status !== filter) return false;
    if (search) {
      const q = search.toLowerCase();
      return r.poNumber.toLowerCase().includes(q) ||
             r.prNumber?.toLowerCase().includes(q) ||
             r.vendorName?.toLowerCase().includes(q);
    }
    return true;
  }), [rows, filter, search]);
  const { pageItems, page, pageSize, total, setPage, setPageSize } =
    useClientPagination(visible, 25);

  return (
    <div className="pom-page page-compact">
      <style>{`
        .pom-status {
          display: inline-flex;
          align-items: center;
          max-width: 100%;
          font-size: 10.5px;
          font-weight: 700;
          line-height: 1.2;
          padding: 2px 7px;
          border-radius: 999px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          border: 1px solid transparent;
        }
        .pom-status.is-pending {
          background: #fdf0ef;
          color: #a3322a;
          border-color: #f0d2bc;
        }
        .pom-status.is-partial {
          background: #fff8e8;
          color: #9a5a10;
          border-color: #edd9a8;
        }
        .pom-status.is-received {
          background: #eef6f5;
          color: #16483f;
          border-color: #c5ddd6;
        }
        .pom-page .statrow {
          gap: 8px;
          margin-bottom: 10px;
        }
        .pom-page .stat {
          padding: 10px 10px 8px !important;
        }
        .pom-page .stat .label {
          font-size: 9.5px !important;
          line-height: 1.25 !important;
        }
        .pom-page .stat .value {
          font-size: 20px !important;
        }
        .pom-page .tablewrap {
          overflow-x: auto;
          -webkit-overflow-scrolling: touch;
        }
        .pom-page table {
          min-width: 900px;
          font-size: 11.5px;
        }
        .pom-page .tablewrap th,
        .pom-page .tablewrap td {
          padding: 5px 7px !important;
          font-size: 11.5px !important;
          line-height: 1.25 !important;
          vertical-align: middle;
        }
        .pom-page .tablewrap thead th {
          padding: 5px 6px !important;
          font-size: 9px !important;
        }
        .pom-page .tablewrap td.mono {
          font-size: 11px !important;
          white-space: nowrap !important;
          overflow-wrap: normal !important;
          word-break: normal !important;
        }
        .pom-page .tablewrap td.nowrap {
          white-space: nowrap !important;
        }
        .pom-page .tablewrap td.pom-vendor {
          white-space: nowrap !important;
          max-width: 160px;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .pom-page th.pom-status-col,
        .pom-page td.pom-status-col {
          min-width: 130px;
          white-space: nowrap;
        }
        .pom-page td.pom-act-col {
          min-width: 90px;
          white-space: nowrap;
        }
        .pom-page .pom-act-col .btn {
          height: 26px !important;
          min-height: 26px !important;
          padding: 0 8px !important;
          font-size: 11px !important;
        }
        .pom-filter-bar {
          display: flex;
          gap: 8px;
          margin-bottom: 10px;
          flex-wrap: wrap;
          align-items: center;
        }
        .pom-filter-bar input {
          flex: 1;
          min-width: 180px;
          height: 30px !important;
          min-height: 30px !important;
          padding: 4px 10px !important;
          font-size: 12.5px !important;
          box-sizing: border-box;
        }
        .pom-filter-btns {
          display: flex;
          gap: 5px;
          flex-wrap: nowrap;
          overflow-x: auto;
          -webkit-overflow-scrolling: touch;
          padding-bottom: 1px;
        }
        .pom-filter-btns .btn {
          flex: 0 0 auto;
          height: 28px !important;
          min-height: 28px !important;
          padding: 0 10px !important;
          font-size: 11.5px !important;
          white-space: nowrap;
        }
        .pom-expand {
          padding: 8px 12px 10px !important;
        }
        .pom-expand-title {
          font-weight: 600;
          font-size: 11.5px;
          margin-bottom: 6px;
          color: var(--text-2);
        }
        .pom-expand table th,
        .pom-expand table td {
          padding: 4px 8px !important;
          font-size: 11px !important;
        }
        @media (max-width: 720px) {
          .pom-page .statrow {
            grid-template-columns: repeat(2, 1fr) !important;
            gap: 6px;
            margin-bottom: 8px;
          }
          .pom-page .stat .value {
            font-size: 18px !important;
          }
          .pom-filter-bar {
            flex-direction: column;
            align-items: stretch;
            gap: 6px;
            margin-bottom: 8px;
          }
          .pom-filter-bar input {
            width: 100%;
            min-width: 0;
            height: 28px !important;
            min-height: 28px !important;
            font-size: 12px !important;
          }
          .pom-filter-btns {
            display: grid;
            grid-template-columns: 1fr 1fr;
            width: 100%;
            gap: 5px;
            overflow: visible;
          }
          .pom-filter-btns .btn {
            width: 100%;
            justify-content: center;
            height: 28px !important;
            min-height: 28px !important;
            padding: 0 6px !important;
            font-size: 11px !important;
          }
          .pom-page .tablewrap th,
          .pom-page .tablewrap td {
            padding: 4px 6px !important;
            font-size: 11px !important;
          }
          .pom-page .tablewrap thead th {
            padding: 4px 5px !important;
            font-size: 8.5px !important;
          }
          .pom-page th.pom-status-col,
          .pom-page td.pom-status-col {
            min-width: 120px;
          }
        }
      `}</style>
      <div className="pagehead">
        <div className="pagehead-text">
          <h2>PO Matching</h2>
          <p>Match purchase orders against inward entries track what has been received and what is still pending.</p>
        </div>
      </div>

      {/* Stat cards */}
      <div className="statrow">
        {[['all','Total POs', rows.length, ''], ['pending','Pending Inward Entry', counts.pending||0,'var(--red)'],
          ['partial','Partially Received', counts.partial||0,'#e9a44e'],
          ['received','Fully Received', counts.received||0,'#2a9d8f']].map(([key, label, val, color]) => (
          <div key={key} className={`stat${filter === key ? ' teal' : ''}`}
            style={{ cursor: 'pointer' }} onClick={() => setFilter(key)}>
            <div className="label">{label}</div>
            <div className="value" style={{ color: color || 'inherit' }}>{val}</div>
          </div>
        ))}
      </div>

      <div className="card card-wide">
        {/* Search + filter bar */}
        <div className="pom-filter-bar">
          <input
            value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Search by PO number, PR number or vendor name…"
          />
          <div className="pom-filter-btns">
            {[
              ['all', 'All'],
              ['pending', 'Pending'],
              ['partial', 'Partial'],
              ['received', 'Received'],
            ].map(([s, label]) => (
              <button
                key={s}
                type="button"
                onClick={() => setFilter(s)}
                className={`btn ${filter === s ? 'btn-in' : 'btn-ghost'} btn-sm`}
                title={s === 'all' ? 'All' : STATUS_LABEL[s]}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {err && <p className="msg err">{err}</p>}

        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>PO No</th>
                <th>PO Date</th>
                <th>Expected Date</th>
                <th>PR No</th>
                <th>Vendor</th>
                <th className="num">Items</th>
                <th className="num">Ordered Qty</th>
                <th className="num">Received Qty</th>
                <th className="num">Pending Qty</th>
                <th className="pom-status-col">Status</th>
                <th className="pom-act-col"></th>
              </tr>
            </thead>
            <tbody>
              {pageItems.map(po => {
                const totalOrdered  = po.items.reduce((s, i) => s + i.orderedQty, 0);
                const totalReceived = po.items.reduce((s, i) => s + i.receivedQty, 0);
                const totalPending  = po.items.reduce((s, i) => s + i.pendingQty,  0);
                const isOpen = expanded === po._id;
                const statusKey = po.status || 'pending';
                const statusText = po.statusLabel || STATUS_LABEL[statusKey] || statusKey;
                return (
                  <React.Fragment key={po._id}>
                    <tr
                      style={{ cursor: 'pointer', background: isOpen ? 'var(--paper-dim)' : undefined }}
                      onClick={() => setExpanded(isOpen ? null : po._id)}
                    >
                      <td className="mono" style={{ fontWeight: 700 }}>{po.poNumber}</td>
                      <td className="nowrap">{toDDMMYYYY(po.poDate)}</td>
                      <td className="nowrap">{toDDMMYYYY(po.poExpectedDate) || <span style={{ color: 'var(--text-3)' }}>—</span>}</td>
                      <td className="mono">{po.prNumber}</td>
                      <td className="pom-vendor" title={po.vendorName}>{po.vendorName}</td>
                      <td className="num">{po.items.length}</td>
                      <td className="num">{totalOrdered}</td>
                      <td className="num" style={{ color: '#2a9d8f', fontWeight: totalReceived > 0 ? 600 : 400 }}>
                        {totalReceived}
                      </td>
                      <td className="num" style={{ color: totalPending > 0 ? 'var(--red)' : '#2a9d8f', fontWeight: 600 }}>
                        {totalPending > 0 ? totalPending : '✓'}
                      </td>
                      <td className="pom-status-col">
                        <span
                          className={`pom-status is-${statusKey}`}
                          title={statusText}
                        >
                          {statusText}
                        </span>
                      </td>
                      <td className="pom-act-col" onClick={(e) => e.stopPropagation()}>
                        {po.status !== 'received' && (
                          <button
                            className="btn btn-sm btn-in"
                            onClick={() => goToInward(po)}
                            title="Pending Inward Entry"
                          >
                            Receive
                          </button>
                        )}
                      </td>
                    </tr>

                    {/* Expanded item breakdown */}
                    {isOpen && (
                      <tr>
                        <td colSpan={11} style={{ background: 'var(--paper-dim)', padding: 0 }}>
                          <div className="pom-expand">
                            <div className="pom-expand-title">
                              Item breakdown — {po.poNumber} / {po.vendorName}
                            </div>
                            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                              <thead>
                                <tr style={{ background: 'var(--paper)' }}>
                                  {['Material','Code','UOM','Unit Price','Ordered Qty','Received Qty','Pending Qty','Match %'].map(h => (
                                    <th key={h} style={{ textAlign: h.includes('Qty') || h === 'Unit Price' || h === 'Match %' ? 'right' : 'left', fontWeight: 700, letterSpacing: '0.04em', borderBottom: '1px solid var(--line)', whiteSpace: 'nowrap' }}>{h}</th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {po.items.map((it, idx) => {
                                  const pct = it.orderedQty > 0 ? Math.min(100, Math.round((it.receivedQty / it.orderedQty) * 100)) : 0;
                                  const rowColor = pct === 100 ? '#2a9d8f22' : pct > 0 ? '#e9a44e22' : undefined;
                                  return (
                                    <tr key={idx} style={{ borderBottom: '1px solid var(--line)', background: rowColor }}>
                                      <td style={{ fontWeight: 500 }}>{it.name}</td>
                                      <td className="mono">{it.code || '—'}</td>
                                      <td>{it.uom || '—'}</td>
                                      <td style={{ textAlign: 'right' }}>{it.price > 0 ? it.price.toLocaleString('en-IN', { minimumFractionDigits: 2 }) : '—'}</td>
                                      <td style={{ textAlign: 'right' }}>{it.orderedQty}</td>
                                      <td style={{ textAlign: 'right', color: '#2a9d8f', fontWeight: it.receivedQty > 0 ? 600 : 400 }}>{it.receivedQty}</td>
                                      <td style={{ textAlign: 'right', color: it.pendingQty > 0 ? 'var(--red)' : '#2a9d8f', fontWeight: 600 }}>
                                        {it.pendingQty > 0 ? it.pendingQty : '✓'}
                                      </td>
                                      <td style={{ textAlign: 'right' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
                                          <div style={{ width: 48, height: 5, background: 'var(--line)', borderRadius: 4, overflow: 'hidden' }}>
                                            <div style={{ width: `${pct}%`, height: '100%', background: pct === 100 ? '#2a9d8f' : '#e9a44e', borderRadius: 4 }} />
                                          </div>
                                          <span style={{ fontSize: 11, fontWeight: 600, color: pct === 100 ? '#2a9d8f' : pct > 0 ? '#e9a44e' : 'var(--red)' }}>{pct}%</span>
                                        </div>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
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

        {!loading && !visible.length && (
          <div className="empty">
            {rows.length === 0 ? 'No purchase orders found.' : 'No POs match the current filter.'}
          </div>
        )}
      </div>
    </div>
  );
}