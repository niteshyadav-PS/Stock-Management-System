const router   = require('express').Router();
const Material = require('../models/Material');
const Inward = require('../models/Inward');
const Outward = require('../models/Outward');
const { authMiddleware, requireRole } = require('../middleware/auth');
const { parsePagination, paginateQuery } = require('../utils/paginate');

function escapeRegExp(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Case-insensitive exact match on stored material name. */
function nameMatchFilter(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return null;
  return { name: new RegExp(`^${escapeRegExp(trimmed)}$`, 'i') };
}

// GET /api/master
// Optional ?page=&limit=&q=&active=true|false → { items, total, page, limit }; otherwise full array.
// active=true includes legacy rows with missing active field (treated as active).
router.get('/', authMiddleware, async (req, res) => {
  try {
    const pagination = parsePagination(req.query);
    const q = String(req.query.q || "").trim();
    const activeRaw = String(req.query.active || "").trim().toLowerCase();
    const filter = {};
    if (q) {
      filter.$and = filter.$and || [];
      filter.$and.push({
        $or: [
          { name: { $regex: q, $options: "i" } },
          { code: { $regex: q, $options: "i" } },
          { category: { $regex: q, $options: "i" } },
          { type: { $regex: q, $options: "i" } },
        ],
      });
    }
    if (activeRaw === "true" || activeRaw === "1") {
      filter.$and = filter.$and || [];
      filter.$and.push({
        $or: [{ active: true }, { active: { $exists: false } }],
      });
    } else if (activeRaw === "false" || activeRaw === "0") {
      filter.active = false;
    }
    const result = await paginateQuery(Material, filter, {
      sort: { name: 1 },
      pagination,
    });
    res.json(result);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/master  — single
router.post('/', authMiddleware, requireRole('admin','purchase'), async (req, res) => {
  try {
    const { name, type, code, category, uom, minStock } = req.body;
    if (!name) return res.status(400).json({ error: 'Material name is required' });
    const mat = await Material.create({
      name: name.trim(), type, code, category, uom,
      minStock: parseFloat(minStock) || 0,
      active: true,
    });
    res.status(201).json(mat);
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: 'Material name already exists' });
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/master/:id  — edit existing material
// Cascades name/type/code/category/uom to matching Inward + Outward rows
// (those collections store denormalized strings, not materialId).
router.put('/:id', authMiddleware, requireRole('admin','purchase'), async (req, res) => {
  try {
    const { name, type, code, category, uom, minStock } = req.body;
    if (!name) return res.status(400).json({ error: 'Material name is required' });

    const existing = await Material.findById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Material not found' });

    const oldName = String(existing.name || '').trim();
    const newName = String(name).trim();
    const syncFields = {
      name: newName,
      type: type || '',
      code: code || '',
      category: category || '',
      uom: uom || '',
    };

    const mat = await Material.findByIdAndUpdate(
      req.params.id,
      {
        $set: {
          ...syncFields,
          minStock: parseFloat(minStock) || 0,
        },
      },
      { new: true, runValidators: true }
    );

    let inwardUpdated = 0;
    let outwardUpdated = 0;
    const match = nameMatchFilter(oldName);
    if (match) {
      const [inRes, outRes] = await Promise.all([
        Inward.updateMany(match, { $set: syncFields }),
        Outward.updateMany(match, { $set: syncFields }),
      ]);
      inwardUpdated = inRes.modifiedCount || 0;
      outwardUpdated = outRes.modifiedCount || 0;
    }

    const payload = mat.toObject ? mat.toObject() : mat;
    res.json({
      ...payload,
      inwardUpdated,
      outwardUpdated,
    });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: 'Material name already exists' });
    res.status(500).json({ error: err.message });
  }
});

// POST /api/master/bulk
router.post('/bulk', authMiddleware, requireRole('admin','purchase'), async (req, res) => {
  try {
    const { materials } = req.body;
    if (!Array.isArray(materials) || !materials.length)
      return res.status(400).json({ error: 'No materials provided' });
    let added = 0, skipped = 0;
    for (const m of materials) {
      if (!m.name) { skipped++; continue; }
      await Material.findOneAndUpdate(
        { name: m.name.trim() },
        {
          $set: {
            type: m.type||'', code: m.code||'', category: m.category||'', uom: m.uom||'',
            minStock: parseFloat(m.minStock) || 0,
          },
          $setOnInsert: { active: true },
        },
        { upsert: true }
      );
      added++;
    }
    res.json({ added, skipped });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/master/assign-sub-category
// Sets display-only itemGroup (type only) + subCategory. Never changes type/category.
router.post('/assign-sub-category', authMiddleware, requireRole('admin','purchase'), async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter(Boolean) : [];
    const subCategory = String(req.body?.subCategory ?? '').trim();
    if (!ids.length) return res.status(400).json({ error: 'Select at least one material.' });

    // "RAW MATERIALS · Box Pipe" → itemGroup = "RAW MATERIALS"
    const itemGroup = subCategory.includes('·')
      ? subCategory.split('·')[0].trim()
      : String(req.body?.itemGroup || '').trim();

    const result = await Material.updateMany(
      { _id: { $in: ids } },
      { $set: { subCategory, itemGroup } },
    );

    res.json({
      materialsUpdated: result.modifiedCount || 0,
      matched: result.matchedCount || 0,
      subCategory,
      itemGroup,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/master/migrate-sub-category
// One-time: copy legacy itemGroup "Type · Category" into subCategory, keep itemGroup as type only.
router.post('/migrate-sub-category', authMiddleware, requireRole('admin'), async (req, res) => {
  try {
    const mats = await Material.find({
      itemGroup: { $regex: '·' },
      $or: [
        { subCategory: { $exists: false } },
        { subCategory: null },
        { subCategory: '' },
      ],
    }).select('_id itemGroup');

    let updated = 0;
    for (const m of mats) {
      const legacy = String(m.itemGroup || '').trim();
      if (!legacy.includes('·')) continue;
      const itemGroup = legacy.split('·')[0].trim();
      await Material.updateOne(
        { _id: m._id },
        { $set: { subCategory: legacy, itemGroup } },
      );
      updated++;
    }

    res.json({ matched: mats.length, updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/master/:id/active — admin / purchase activate / deactivate
router.patch('/:id/active', authMiddleware, requireRole('admin','purchase'), async (req, res) => {
  try {
    const active = req.body?.active;
    if (typeof active !== 'boolean') {
      return res.status(400).json({ error: 'active must be true or false.' });
    }
    const mat = await Material.findByIdAndUpdate(
      req.params.id,
      { $set: { active } },
      { new: true, runValidators: true },
    );
    if (!mat) return res.status(404).json({ error: 'Material not found' });
    res.json(mat);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/master/:id
router.delete('/:id', authMiddleware, requireRole('admin','purchase'), async (req, res) => {
  try {
    await Material.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

/**
 * Distinct material names used on Inward + Outward (for fixing past renames).
 * GET /api/master/stock-name-values
 */
router.get(
  '/stock-name-values',
  authMiddleware,
  requireRole('admin', 'purchase', 'store_manager'),
  async (req, res) => {
    try {
      const [inGroups, outGroups] = await Promise.all([
        Inward.aggregate([
          { $match: { name: { $nin: [null, ''] } } },
          { $group: { _id: '$name', count: { $sum: 1 } } },
        ]).option({ maxTimeMS: 20000 }),
        Outward.aggregate([
          { $match: { name: { $nin: [null, ''] } } },
          { $group: { _id: '$name', count: { $sum: 1 } } },
        ]).option({ maxTimeMS: 20000 }),
      ]);

      const map = new Map();
      for (const row of inGroups) {
        const value = String(row._id || '').trim();
        if (!value) continue;
        const prev = map.get(value) || { value, count: 0 };
        prev.count += row.count || 0;
        map.set(value, prev);
      }
      for (const row of outGroups) {
        const value = String(row._id || '').trim();
        if (!value) continue;
        const prev = map.get(value) || { value, count: 0 };
        prev.count += row.count || 0;
        map.set(value, prev);
      }

      const values = [...map.values()].sort(
        (a, b) => b.count - a.count || a.value.localeCompare(b.value),
      );
      res.json({ values });
    } catch (err) {
      console.error('[master GET /stock-name-values] ', err);
      res.status(500).json({ error: err.message });
    }
  },
);

/**
 * Merge old material spellings on Inward + Outward into the name used in Item Master.
 * Use this for renames done before cascade sync existed.
 * POST /api/master/rename-stock-names  { from: string[], to: string }
 */
router.post(
  '/rename-stock-names',
  authMiddleware,
  requireRole('admin', 'purchase', 'store_manager'),
  async (req, res) => {
    try {
      const to = String(req.body.to || '').trim().replace(/\s+/g, ' ');
      if (!to) return res.status(400).json({ error: 'Enter the name to use.' });

      const from = [
        ...new Set(
          (Array.isArray(req.body.from) ? req.body.from : [])
            .map((value) => String(value ?? '').trim().replace(/\s+/g, ' '))
            .filter((value) => value && value.toLowerCase() !== to.toLowerCase()),
        ),
      ];
      if (!from.length) {
        return res.status(400).json({ error: 'Select at least one name to change.' });
      }
      if (from.length > 200) {
        return res.status(400).json({ error: 'Select fewer names at once.' });
      }

      const fromRegexes = from.map(
        (name) => new RegExp(`^${escapeRegExp(name)}$`, 'i'),
      );
      const match = { name: { $in: fromRegexes } };

      // Prefer master metadata for the target name when it exists.
      const masterRow = await Material.findOne(nameMatchFilter(to)).lean();
      const syncFields = {
        name: to,
        type: masterRow?.type || '',
        code: masterRow?.code || '',
        category: masterRow?.category || '',
        uom: masterRow?.uom || '',
      };
      // If target is not in master yet, only change the name string.
      if (!masterRow) {
        delete syncFields.type;
        delete syncFields.code;
        delete syncFields.category;
        delete syncFields.uom;
      }

      const [inRes, outRes] = await Promise.all([
        Inward.updateMany(match, { $set: syncFields }),
        Outward.updateMany(match, { $set: syncFields }),
      ]);

      res.json({
        updated:
          (inRes.modifiedCount || 0) + (outRes.modifiedCount || 0),
        inwardUpdated: inRes.modifiedCount || 0,
        outwardUpdated: outRes.modifiedCount || 0,
        to,
      });
    } catch (err) {
      console.error('[master POST /rename-stock-names] ', err);
      res.status(500).json({ error: err.message });
    }
  },
);

module.exports = router;