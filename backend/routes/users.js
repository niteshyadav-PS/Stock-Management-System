const router = require('express').Router();
const bcrypt = require('bcryptjs');
const User   = require('../models/User');
const { authMiddleware, requireRole } = require('../middleware/auth');
const { parsePagination } = require('../utils/paginate');

const ROLES = ['admin', 'store', 'store_manager', 'purchase', 'accounts', 'viewer', 'vendor', 'quality'];
const VENDOR_JOB_TYPES = ['powder_coating', 'fabrication'];

function vendorNameFor(role, vendorName) {
  if (role !== 'vendor') return '';
  return String(vendorName || '').trim();
}

function vendorJobTypeFor(role, vendorJobType) {
  if (role !== 'vendor') return '';
  const t = String(vendorJobType || '').trim();
  return VENDOR_JOB_TYPES.includes(t) ? t : '';
}

function publicUser(user) {
  return {
    name: user.name,
    username: user.username,
    role: user.role,
    vendorName: user.vendorName || '',
    vendorJobType: user.vendorJobType || '',
  };
}

// Never return password or legacy plainPassword fields.
const SAFE_SELECT = '-password -plainPassword';

// GET /api/users — admin only
router.get('/', authMiddleware, requireRole('admin'), async (req, res) => {
  try {
    const pagination = parsePagination(req.query);
    if (!pagination) {
      const list = await User.find().select(SAFE_SELECT).lean();
      return res.json(list.map(publicUser));
    }
    const { page, limit, skip } = pagination;
    const [items, total] = await Promise.all([
      User.find().select(SAFE_SELECT).skip(skip).limit(limit).lean(),
      User.countDocuments(),
    ]);
    res.json({ items: items.map(publicUser), total, page, limit });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/users — create or upsert (hashed password only)
router.post('/', authMiddleware, requireRole('admin'), async (req, res) => {
  try {
    const { name, username, password, role } = req.body;
    if (!name || !username || !password)
      return res.status(400).json({ error: 'name, username and password are required' });
    if (!ROLES.includes(role))
      return res.status(400).json({ error: 'Choose a valid role.' });
    const vendorName = vendorNameFor(role, req.body.vendorName);
    const vendorJobType = vendorJobTypeFor(role, req.body.vendorJobType);
    if (role === 'vendor' && !vendorName)
      return res.status(400).json({ error: 'Choose the vendor company for this login.' });
    if (role === 'vendor' && !vendorJobType)
      return res.status(400).json({ error: 'Choose Powder Coating or Fabrication for this vendor login.' });
    const hash = await bcrypt.hash(password, 10);
    const user = await User.findOneAndUpdate(
      { username: username.toLowerCase().trim() },
      {
        $set: { name: name.trim(), password: hash, role, vendorName, vendorJobType },
        $unset: { plainPassword: 1 },
      },
      { upsert: true, new: true }
    );
    res.status(201).json(publicUser(user));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// PATCH /api/users/:username — admin edits profile; optional new password
router.patch('/:username', authMiddleware, requireRole('admin'), async (req, res) => {
  try {
    const currentName = String(req.params.username || '').toLowerCase().trim();
    const current = await User.findOne({ username: currentName });
    if (!current) return res.status(404).json({ error: 'User not found' });

    const name = String(req.body.name || '').trim();
    const nextUsername = String(req.body.username || current.username).toLowerCase().trim();
    const role = req.body.role || current.role;
    const password = req.body.password != null ? String(req.body.password) : '';

    if (!name) return res.status(400).json({ error: 'Name is required.' });
    if (!nextUsername) return res.status(400).json({ error: 'Username is required.' });
    if (!ROLES.includes(role)) return res.status(400).json({ error: 'Choose a valid role.' });
    const vendorName = vendorNameFor(role, req.body.vendorName);
    const vendorJobType = vendorJobTypeFor(role, req.body.vendorJobType);
    if (role === 'vendor' && !vendorName)
      return res.status(400).json({ error: 'Choose the vendor company for this login.' });
    if (role === 'vendor' && !vendorJobType)
      return res.status(400).json({ error: 'Choose Powder Coating or Fabrication for this vendor login.' });

    if (nextUsername !== current.username) {
      const taken = await User.findOne({ username: nextUsername });
      if (taken) return res.status(400).json({ error: 'That username is already in use.' });
    }

    const $set = { name, username: nextUsername, role, vendorName, vendorJobType };
    if (password.trim()) {
      $set.password = await bcrypt.hash(password, 10);
    }

    const user = await User.findOneAndUpdate(
      { username: current.username },
      { $set, $unset: { plainPassword: 1 } },
      { new: true }
    );
    res.json(publicUser(user));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// PATCH /api/users/:username/password — set a new hashed password (no plaintext stored)
router.patch('/:username/password', authMiddleware, requireRole('admin'), async (req, res) => {
  try {
    const newPassword = String(
      req.body.newPassword || req.body.password || req.body.plainPassword || '',
    ).trim();
    if (!newPassword) {
      return res.status(400).json({ error: 'password is required' });
    }
    const hash = await bcrypt.hash(newPassword, 10);
    const user = await User.findOneAndUpdate(
      { username: String(req.params.username || '').toLowerCase().trim() },
      { $set: { password: hash }, $unset: { plainPassword: 1 } },
      { new: true }
    );
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// DELETE /api/users/:username
router.delete('/:username', authMiddleware, requireRole('admin'), async (req, res) => {
  try {
    if (req.params.username === req.user.username)
      return res.status(400).json({ error: "Cannot delete your own account" });
    await User.findOneAndDelete({ username: req.params.username });
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
