const router          = require('express').Router();
const PurchaseOrder   = require('../models/PurchaseOrder');
const PurchaseRequest = require('../models/PurchaseRequest');
const Inward          = require('../models/Inward');
const { Counter, nextSeq } = require('../models/Counter');
const { authMiddleware, requireRole } = require('../middleware/auth');
const { canSeePrice, stripPoPrices } = require('../utils/roles');
const { parsePagination, paginateQuery } = require('../utils/paginate');

const ALLOWED_ROLES = ['admin', 'purchase'];
/** Store team needs read access for dashboard / inward / PO matching. */
const PO_READ_ROLES = ['admin', 'purchase', 'store', 'store_manager'];
const PO_MATCHING_ROLES = ['admin', 'purchase', 'store', 'store_manager'];

function sendPo(res, req, payload) {
  res.json(canSeePrice(req.user.role) ? payload : stripPoPrices(payload));
}

// ── Shared helpers ────────────────────────────────────────────────────────────

// Same material can appear on a PR multiple times for different projects.
// Always key remaining/ordered qty by name + project so lines don't collide.
function itemLineKey(name, projectName) {
  return `${String(name || '').trim()}||${String(projectName || '').trim()}`;
}

// Prefer line project, then document/header project (legacy POs may only have header).
function resolveProject(...parts) {
  for (const p of parts) {
    const s = String(p || '').trim();
    if (s) return s;
  }
  return '';
}

async function orderedQtyMap(prId) {
  const pos = await PurchaseOrder.find({ prId }).lean();
  const map = {};
  for (const po of pos)
    for (const it of (po.items || [])) {
      const key = itemLineKey(it.name, resolveProject(it.projectName, po.projectName));
      map[key] = (map[key] || 0) + (it.orderedQty || 0);
    }
  return map;
}

// Resolve ordered qty for a PR line, including legacy PO lines that lost projectName
// (stored under name||) when that material appears only once on the PR.
function orderedForPrLine(map, pr, it) {
  const project = resolveProject(it.projectName, pr.projectName);
  const key = itemLineKey(it.name, project);
  if ((map[key] || 0) > 0) return map[key] || 0;

  const bareKey = itemLineKey(it.name, '');
  const sameNameCount = (pr.items || []).filter(
    (x) => String(x.name || '').trim() === String(it.name || '').trim()
  ).length;
  if (sameNameCount === 1 && (map[bareKey] || 0) > 0) return map[bareKey] || 0;

  return map[key] || 0;
}

/**
 * Received qty keyed by `${poId}||${itemName}`.
 * Prefer inward.poId; legacy rows (number only) attach to the oldest PO
 * that shares that poNumber so duplicate numbers don't bleed into newer POs.
 */
async function inwardedQtyMapForPos(pos) {
  const list = Array.isArray(pos) ? pos.filter(Boolean) : [];
  if (!list.length) return {};

  const ids = list.map((p) => p._id).filter(Boolean);
  const numbers = [...new Set(list.map((p) => String(p.poNumber || "").trim()).filter(Boolean))];

  const docs = await Inward.find({
    $or: [
      ...(ids.length ? [{ poId: { $in: ids } }] : []),
      ...(numbers.length ? [{ po: { $in: numbers } }] : []),
    ],
  }).lean();

  const byNumber = {};
  for (const po of list) {
    const n = String(po.poNumber || "").trim();
    if (!n) continue;
    if (!byNumber[n]) byNumber[n] = [];
    byNumber[n].push(po);
  }
  for (const n of Object.keys(byNumber)) {
    byNumber[n].sort(
      (a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0),
    );
  }

  const map = {};
  for (const doc of docs) {
    let poId = doc.poId ? String(doc.poId) : "";
    if (!poId && doc.po) {
      const group = byNumber[String(doc.po).trim()] || [];
      if (group.length) poId = String(group[0]._id);
    }
    if (!poId || !doc.name) continue;
    const key = `${poId}||${doc.name}`;
    map[key] = (map[key] || 0) + (doc.qty || 0);
  }
  return map;
}

function receivedForPoItem(inwarded, po, itemName) {
  return inwarded[`${String(po._id)}||${itemName}`] || 0;
}

async function syncPrStatus(prId, { note, byName, byUsername } = {}) {
  const pr = await PurchaseRequest.findById(prId);
  if (!pr) return null;
  if (pr.status === 'rejected') return pr;

  const updatedOrdered = await orderedQtyMap(prId);
  const fullyCovered = pr.items.every(it =>
    orderedForPrLine(updatedOrdered, pr, it) >= it.qty - 0.00001
  );
  const anyOrdered = pr.items.some(it =>
    orderedForPrLine(updatedOrdered, pr, it) > 0.00001
  );

  const prevStatus = pr.status;
  // Do not keep a false "received" when unordered PR lines remain.
  // True "received" is set by inward auto-receive only when all PR qty is inwarded.
  let nextStatus = fullyCovered ? 'ordered' : anyOrdered ? 'partial' : 'approved';
  if (prevStatus === 'received' && fullyCovered) {
    // Keep received only if still fully ordered; inward flow owns the received flag.
    nextStatus = 'received';
  } else if (prevStatus === 'received' && !fullyCovered) {
    nextStatus = anyOrdered ? 'partial' : 'approved';
  }

  pr.status = nextStatus;
  if (nextStatus !== 'received') pr.receivedAt = null;
  const statusChanged = prevStatus !== pr.status;
  if (statusChanged || note) {
    pr.history.push({
      status: pr.status,
      byName: byName || '',
      byUsername: byUsername || '',
      note: note || `Status corrected from "${prevStatus}" to "${pr.status}" after PO coverage resync.`,
      at: new Date(),
    });
    await pr.save();
  }
  return pr;
}

// Backfill missing PO line projectName from PR / PO header, then resync PR status.
async function healPrPoCoverage(prId) {
  const pr = await PurchaseRequest.findById(prId);
  if (!pr) return null;

  const pos = await PurchaseOrder.find({ prId });
  let itemsFixed = 0;

  for (const po of pos) {
    let changed = false;
    const items = (po.items || []).map((it) => {
      const plain = typeof it.toObject === 'function' ? it.toObject() : { ...it };
      if (resolveProject(plain.projectName)) return plain;

      const sameName = (pr.items || []).filter(
        (x) => String(x.name || '').trim() === String(plain.name || '').trim()
      );
      let lineProject = '';
      if (sameName.length === 1) {
        lineProject = resolveProject(sameName[0].projectName, pr.projectName, po.projectName);
      } else {
        // Single header project (not a joined "A, B" list) is safe to apply
        const header = resolveProject(po.projectName, pr.projectName);
        if (header && !header.includes(',')) lineProject = header;
      }

      if (!lineProject) return plain;
      itemsFixed += 1;
      changed = true;
      return { ...plain, projectName: lineProject };
    });

    if (changed) {
      po.items = items;
      await po.save();
    }
  }

  const prAfter = await syncPrStatus(prId, {
    note: itemsFixed
      ? `Healed ${itemsFixed} PO line project(s) and resynced coverage.`
      : undefined,
  });
  return { pr: prAfter, itemsFixed };
}

// Build a human-readable list of exactly what changed between the old PO
// and the incoming edit — used for the activity log description.
// ── Change-diff helper ────────────────────────────────────────────────────────

const FIELD_LABELS = {
  poNumber: 'PO Number',
  vendorName: 'Vendor',
  projectName: 'Project',
  poDate: 'PO Date',
  poExpectedDate: 'Expected Date',
};

const DATE_FIELDS = new Set(['poDate', 'poExpectedDate']);

// Stored as 'YYYY-MM-DD' → display as 'DD/MM/YYYY'
function fmtDate(d) {
  if (!d) return '—';
  const [y, m, day] = String(d).split('-');
  if (!y || !m || !day) return String(d);
  return `${day}/${m}/${y}`;
}

function diffPOChanges(oldPo, newFields, newItems) {
  const changes = [];

  for (const [key, label] of Object.entries(FIELD_LABELS)) {
    const oldRaw = String(oldPo[key] ?? '').trim();
    const newRaw = String(newFields[key] ?? '').trim();
    if (oldRaw !== newRaw) {
      changes.push({
        field: label,
        from: DATE_FIELDS.has(key) ? fmtDate(oldRaw) : (oldRaw || '—'),
        to:   DATE_FIELDS.has(key) ? fmtDate(newRaw) : (newRaw || '—'),
      });
    }
  }

  const oldItemsByName = Object.fromEntries((oldPo.items || []).map(it => [it.name, it]));
  const newNames = new Set(newItems.map(it => it.name));

  for (const it of newItems) {
    const old = oldItemsByName[it.name];
    if (!old) {
      changes.push({ field: 'Item added', from: '—', to: `${it.name} (qty ${it.orderedQty}, price ${it.price})` });
      continue;
    }
    if (Number(old.orderedQty) !== Number(it.orderedQty))
      changes.push({ field: `${it.name} — Qty`, from: String(old.orderedQty), to: String(it.orderedQty) });
    if (Number(old.price || 0) !== Number(it.price || 0))
      changes.push({ field: `${it.name} — Price`, from: String(old.price || 0), to: String(it.price || 0) });
    if ((old.remarks || '') !== (it.remarks || ''))
      changes.push({ field: `${it.name} — Remarks`, from: old.remarks || '—', to: it.remarks || '—' });
    if ((old.projectName || '') !== (it.projectName || ''))
      changes.push({ field: `${it.name} — Project`, from: old.projectName || '—', to: it.projectName || '—' });
  }

  for (const old of (oldPo.items || [])) {
    if (!newNames.has(old.name)) changes.push({ field: 'Item removed', from: old.name, to: '—' });
  }

  return changes;
}
// ── Routes ────────────────────────────────────────────────────────────────────

router.get('/next-number', authMiddleware, requireRole(...ALLOWED_ROLES), async (req, res) => {
  try {
    const counter    = await Counter.findOne({ _id: 'purchaseOrder' });
    const nextSeqNum = (counter?.seq ?? 0) + 1;
    res.json({ poNumber: `PO-${String(nextSeqNum).padStart(5, '0')}` });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Recompute PR ordered/partial/approved from existing POs (heals stuck Pending Create PO).
router.post('/resync-status/:prId', authMiddleware, requireRole(...ALLOWED_ROLES), async (req, res) => {
  try {
    const result = await healPrPoCoverage(req.params.prId);
    if (!result?.pr) return res.status(404).json({ error: 'Purchase request not found.' });
    res.json({
      ok: true,
      status: result.pr.status,
      prNumber: result.pr.prNumber,
      itemsFixed: result.itemsFixed || 0,
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Heal all approved/partial PRs — backfill legacy PO line projects + resync status.
router.post('/heal-pending', authMiddleware, requireRole(...ALLOWED_ROLES), async (req, res) => {
  try {
    const prs = await PurchaseRequest.find({
      status: { $in: ['approved', 'partial', 'ordered', 'received'] },
    }).select('_id prNumber status');

    let healed = 0;
    let itemsFixed = 0;
    const results = [];

    for (const pr of prs) {
      const before = pr.status;
      const result = await healPrPoCoverage(pr._id);
      if (!result?.pr) continue;
      itemsFixed += result.itemsFixed || 0;
      if (result.pr.status !== before) {
        healed += 1;
        results.push({
          prNumber: result.pr.prNumber,
          from: before,
          to: result.pr.status,
        });
      }
    }

    res.json({
      ok: true,
      checked: prs.length,
      healed,
      itemsFixed,
      results,
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/by-number/:poNumber', authMiddleware, requireRole(...PO_READ_ROLES), async (req, res) => {
  try {
    const pos = await PurchaseOrder.find({ poNumber: req.params.poNumber })
      .sort({ createdAt: 1 })
      .lean();
    if (!pos.length) return res.status(404).json({ error: 'PO not found.' });
    if (pos.length === 1) return sendPo(res, req, pos[0]);

    // Duplicate numbers: prefer the oldest PO that still has pending qty.
    const inwarded = await inwardedQtyMapForPos(pos);
    const pending = pos.filter((po) =>
      (po.items || []).some((it) => {
        const received = receivedForPoItem(inwarded, po, it.name);
        return received < it.orderedQty - 0.00001;
      }),
    );
    sendPo(res, req, pending[0] || pos[pos.length - 1]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/po-matching', authMiddleware, requireRole(...PO_MATCHING_ROLES), async (req, res) => {
  try {
    const allPos   = await PurchaseOrder.find().sort({ createdAt: -1 }).lean();
    const inwarded = await inwardedQtyMapForPos(allPos);

    const result = allPos.map(po => {
      const items = (po.items || []).map(it => {
        const receivedQty = receivedForPoItem(inwarded, po, it.name);
        const pendingQty  = Math.max(0, it.orderedQty - receivedQty);
        return { name: it.name, code: it.code || '', uom: it.uom || '',
          orderedQty: it.orderedQty, receivedQty, pendingQty, price: it.price || 0 };
      });
      const fullyReceived    = items.every(it => it.pendingQty  <= 0.00001);
      const partiallyReceived = !fullyReceived && items.some(it => it.receivedQty > 0);
      const status = fullyReceived ? 'received' : partiallyReceived ? 'partial' : 'pending';
      return {
        _id: po._id, poNumber: po.poNumber, poDate: po.poDate,
        poExpectedDate: po.poExpectedDate || '', prNumber: po.prNumber,
        vendorName: po.vendorName, createdByName: po.createdByName, items,
        status,
        // Display labels used by PO Matching UI
        statusLabel:
          status === 'received'
            ? 'Fully Received'
            : status === 'partial'
              ? 'Partially Received'
              : 'Pending Inward Entry',
      };
    });
    sendPo(res, req, result);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/pending-inward', authMiddleware, requireRole(...PO_READ_ROLES), async (req, res) => {
  try {
    const allPos   = await PurchaseOrder.find().sort({ createdAt: -1 }).lean();
    const inwarded = await inwardedQtyMapForPos(allPos);

    const result = allPos
      .map(po => {
        const remainingItems = (po.items || []).filter(it => {
          const received = receivedForPoItem(inwarded, po, it.name);
          return received < it.orderedQty - 0.00001;
        }).length;
        return { ...po, remainingItems };
      })
      .filter(po => po.remainingItems > 0);

    sendPo(res, req, result);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/', authMiddleware, requireRole(...PO_READ_ROLES), async (req, res) => {
  try {
    const filter = req.query.prId ? { prId: req.query.prId } : {};
    const pagination = parsePagination(req.query);
    const result = await paginateQuery(PurchaseOrder, filter, {
      sort: { createdAt: -1 },
      pagination,
    });
    sendPo(res, req, result);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/purchase-orders/:id — full PO by Mongo id (used by Inward dropdown)
router.get('/:id', authMiddleware, requireRole(...PO_READ_ROLES), async (req, res) => {
  try {
    if (!/^[a-fA-F0-9]{24}$/.test(String(req.params.id || '')))
      return res.status(400).json({ error: 'Invalid purchase order id.' });
    const po = await PurchaseOrder.findById(req.params.id).lean();
    if (!po) return res.status(404).json({ error: 'PO not found.' });
    sendPo(res, req, po);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/purchase-orders/:id/activity — newest first
router.get('/:id/activity', authMiddleware, requireRole(...ALLOWED_ROLES), async (req, res) => {
  try {
    const po = await PurchaseOrder.findById(req.params.id).lean();
    if (!po) return res.status(404).json({ error: 'PO not found.' });
    const list = [...(po.activity || [])].sort(
      (a, b) => new Date(b.timestamp) - new Date(a.timestamp)
    );
    res.json(list);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/purchase-orders — create a new PO
router.post('/', authMiddleware, requireRole(...ALLOWED_ROLES), async (req, res) => {
  try {
    const { poNumber, prNumber, prId, vendorName, projectName, poDate, poExpectedDate, items } = req.body;

    const cleanPoNumber = String(poNumber || '').trim();

    if (!cleanPoNumber)                      return res.status(400).json({ error: 'PO number is required.' });
    if (!prNumber)                           return res.status(400).json({ error: 'PR number is required.' });
    if (!prId)                               return res.status(400).json({ error: 'PR reference id is required.' });
    if (!vendorName)                         return res.status(400).json({ error: 'Vendor name is required.' });
    if (!poDate)                             return res.status(400).json({ error: 'PO date is required.' });
    if (!Array.isArray(items) || !items.length)
      return res.status(400).json({ error: 'At least one item is required.' });

    // Same PO number is allowed across multiple PRs / PO documents.
    const pr = await PurchaseRequest.findById(prId);
    if (!pr) return res.status(404).json({ error: 'Purchase request not found.' });

    // Reopen PRs wrongly auto-marked received while unordered lines remain.
    if (pr.status === 'received') {
      const alreadyForGate = await orderedQtyMap(prId);
      const hasRemaining = (pr.items || []).some((it) => {
        const already = orderedForPrLine(alreadyForGate, pr, it);
        return (parseFloat(it.qty) || 0) - already > 0.00001;
      });
      if (hasRemaining) {
        pr.status = 'partial';
        pr.receivedAt = null;
        pr.history.push({
          status: 'partial',
          byName: req.user.name,
          byUsername: req.user.username,
          note: 'Reopened — PR still has items pending PO create after partial inward.',
          at: new Date(),
        });
        await pr.save();
      }
    }

    if (!['approved', 'partial', 'ordered'].includes(pr.status))
      return res.status(400).json({ error: `Cannot create a PO for a PR with status "${pr.status}".` });

    const prQtyMap = {};
    for (const it of pr.items || []) {
      const key = itemLineKey(it.name, resolveProject(it.projectName, pr.projectName));
      prQtyMap[key] = (prQtyMap[key] || 0) + (parseFloat(it.qty) || 0);
    }
    const alreadyOrdered = await orderedQtyMap(prId);

    const cleanItems = [];
    for (const it of items) {
      const name       = String(it.name || '').trim();
      const orderedQty = parseFloat(it.orderedQty);
      if (!name || !orderedQty || orderedQty <= 0) continue;

      // Must match prQtyMap keying: line project, else PR/PO header project
      const lineProject = resolveProject(it.projectName, projectName, pr.projectName);
      const key = itemLineKey(name, lineProject);
      const remaining = (prQtyMap[key] ?? 0) - (alreadyOrdered[key] ?? 0);
      if (orderedQty > remaining + 0.00001)
        return res.status(400).json({ error: `"${name}": qty (${orderedQty}) exceeds remaining (${remaining}).` });

      // Count this line toward remaining for later lines in the same request
      // (same material + project must not over-order within one PO).
      alreadyOrdered[key] = (alreadyOrdered[key] || 0) + orderedQty;

      cleanItems.push({
        name, code: it.code || '', category: it.category || '', uom: it.uom || '',
        projectName: lineProject,
        orderedQty, price: parseFloat(it.price) || 0, remarks: it.remarks || '',
      });
    }
    if (!cleanItems.length)
      return res.status(400).json({ error: 'At least one valid item with qty is required.' });

    const po = await PurchaseOrder.create({
      poNumber: cleanPoNumber, prNumber, prId,
      vendorName: vendorName.trim(),
      projectName: projectName || '',
      poDate,
      poExpectedDate: poExpectedDate || '',
      items: cleanItems,
      createdByName: req.user.name, createdByUsername: req.user.username,
      activity: [{
        action: 'created',
        description: `PO ${cleanPoNumber} created against PR ${prNumber}.`,
        performedByName: req.user.name,
        performedByRole: req.user.role,
      }],
    });

    const updatedOrdered = await orderedQtyMap(prId);
    const fullyCovered = pr.items.every(it =>
      orderedForPrLine(updatedOrdered, pr, it) >= it.qty - 0.00001
    );

    if (fullyCovered) {
      pr.status = 'ordered'; pr.poNumber = cleanPoNumber;
      pr.vendor = vendorName.trim(); pr.orderedAt = new Date();
      pr.history.push({ status: 'ordered', byName: req.user.name, byUsername: req.user.username,
        note: `Fully covered. Last PO: ${cleanPoNumber}`, at: new Date() });
    } else {
      pr.status = 'partial';
      pr.history.push({ status: 'partial', byName: req.user.name, byUsername: req.user.username,
        note: `Partial PO created: ${cleanPoNumber}`, at: new Date() });
    }
    await pr.save();

    res.status(201).json({
      ...po.toObject(),
      prStatus: pr.status,
      fullyCovered: !!fullyCovered,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/purchase-orders/:id — full edit (fields + items), logs structured field-level diff
router.patch('/:id', authMiddleware, requireRole(...ALLOWED_ROLES), async (req, res) => {
  try {
    const po = await PurchaseOrder.findById(req.params.id);
    if (!po) return res.status(404).json({ error: 'PO not found.' });

    const { poNumber, vendorName, projectName, poDate, poExpectedDate, items } = req.body;
    const cleanPoNumber = String(poNumber || '').trim();

    if (!cleanPoNumber)  return res.status(400).json({ error: 'PO number is required.' });
    if (!vendorName)     return res.status(400).json({ error: 'Vendor name is required.' });
    if (!poDate)         return res.status(400).json({ error: 'PO date is required.' });
    if (!Array.isArray(items) || !items.length)
      return res.status(400).json({ error: 'At least one item is required.' });

    // Same PO number may already exist on other POs / PRs — do not block.

    const inwarded = await inwardedQtyMapForPos([po.toObject ? po.toObject() : po]);
    const cleanItems = [];
    for (const it of items) {
      const name       = String(it.name || '').trim();
      const orderedQty = parseFloat(it.orderedQty);
      const price      = parseFloat(it.price);

      if (!name)                          return res.status(400).json({ error: 'Item name is required.' });
      if (!orderedQty || orderedQty <= 0) return res.status(400).json({ error: `"${name}": qty must be > 0.` });
      if (!price || price <= 0)           return res.status(400).json({ error: `"${name}": unit price must be > 0.` });

      // Find the existing item in the PO to check if quantity is actually being changed
      const existingItem = (po.items || []).find(item => item.name === name);
      const existingQty = existingItem ? parseFloat(existingItem.orderedQty) : 0;
      
      // Only validate against received qty if the ordered quantity is being reduced
      if (orderedQty < existingQty - 0.00001) {
        const received = receivedForPoItem(inwarded, po, name);
        if (orderedQty < received - 0.00001)
          return res.status(400).json({
            error: `"${name}": ordered qty (${orderedQty}) can't be less than already received qty (${received}).`,
          });
      }

      cleanItems.push({
        name, code: it.code || '', category: it.category || '', uom: it.uom || '',
        projectName: resolveProject(it.projectName, projectName),
        orderedQty, price, remarks: it.remarks || '',
      });
    }

    const oldPoSnapshot = po.toObject();
    const newFields = {
      poNumber: cleanPoNumber, vendorName: vendorName.trim(),
      projectName: projectName || '', poDate, poExpectedDate: poExpectedDate || '',
    };
    const changes = diffPOChanges(oldPoSnapshot, newFields, cleanItems);

    const oldNumber = po.poNumber;
    po.poNumber       = cleanPoNumber;
    po.vendorName     = vendorName.trim();
    po.projectName    = projectName || '';
    po.poDate          = poDate;
    po.poExpectedDate = poExpectedDate || '';
    po.items           = cleanItems;
    po.activity.push({
      action: 'updated',
      description: changes.length ? `${changes.length} field(s) changed` : 'No changes detected.',
      changes,
      performedByName: req.user.name,
      performedByRole: req.user.role,
    });
    await po.save();

    if (cleanPoNumber !== oldNumber) {
      // Only rewrite inwards linked to this PO id — shared PO numbers on
      // other documents must stay untouched.
      await Inward.updateMany({ poId: po._id }, { $set: { po: cleanPoNumber } });
      if (po.prId) {
        await PurchaseRequest.updateOne(
          { _id: po.prId },
          { $set: { poNumber: cleanPoNumber } },
        );
      }
    }

    await syncPrStatus(po.prId, {
      note: `PO updated: ${cleanPoNumber}`,
      byName: req.user.name,
      byUsername: req.user.username,
    });

    res.json(po);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/purchase-orders/:id — admin only
router.delete('/:id', authMiddleware, requireRole('admin'), async (req, res) => {
  try {
    const po = await PurchaseOrder.findById(req.params.id);
    if (!po) return res.status(404).json({ error: 'PO not found.' });

    const inwarded = await inwardedQtyMapForPos([po.toObject ? po.toObject() : po]);
    const hasReceipts = Object.keys(inwarded).some(
      (k) => k.startsWith(`${String(po._id)}||`) && inwarded[k] > 0,
    );
    if (hasReceipts)
      return res.status(400).json({ error: 'Cannot delete a PO that already has inward receipts against it.' });

    const prId = po.prId;
    const poNumber = po.poNumber;
    await PurchaseOrder.deleteOne({ _id: po._id });

    await syncPrStatus(prId, {
      note: `PO deleted: ${poNumber}`,
      byName: req.user.name,
      byUsername: req.user.username,
    });

    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;