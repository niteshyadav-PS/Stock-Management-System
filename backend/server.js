'use strict';
require('dotenv').config();

const path = require('path');
const fs = require('fs');
const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const cors = require('cors');
const zlib = require('zlib');
const rateLimit = require('express-rate-limit');

const isProd = process.env.NODE_ENV === 'production';

// Fail fast — never start with missing secrets in any environment that expects them.
if (!process.env.MONGODB_URI || !String(process.env.MONGODB_URI).trim()) {
  console.error('✗ MONGODB_URI is required.');
  process.exit(1);
}
if (!process.env.JWT_SECRET || !String(process.env.JWT_SECRET).trim()) {
  console.error('✗ JWT_SECRET is required.');
  process.exit(1);
}

const app = express();

// Behind Hostinger/Render/Netlify the app sees the proxy's IP unless this is set,
// which would make the login rate limiter throttle every user as one client.
app.set('trust proxy', 1);

// ── Security headers ──────────────────────────────────────────────────────────
try {
  const helmet = require('helmet');
  app.use(
    helmet({
      contentSecurityPolicy: false, // SPA + inline styles; tighten later if needed
      crossOriginEmbedderPolicy: false,
    }),
  );
} catch {
  console.warn('  ! helmet not installed — run npm install in backend');
}

// ── CORS ──────────────────────────────────────────────────────────────────────
// Same-origin deploy needs little CORS; keep allowlist for local Vite + transition.
const allowedOrigins = (process.env.CORS_ORIGIN || 'http://localhost:5173')
  .split(',')
  .map((o) =>
    o
      .trim()
      .replace(/^['"]|['"]$/g, '')
      .replace(/\/+$/, ''),
  )
  .filter(Boolean);

const corsOptions = {
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    const normalized = String(origin).replace(/\/+$/, '');
    if (allowedOrigins.includes(normalized)) return callback(null, true);
    console.warn(`[cors] blocked origin: ${origin}`);
    return callback(null, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
};

if (isProd) {
  console.log('[cors] allowed origins:', allowedOrigins.join(', ') || '(none)');
}

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

// ── Body parser ───────────────────────────────────────────────────────────────
app.use(express.json({ limit: '10mb' }));

// Shrink JSON responses. The host cuts off large uncompressed downloads.
app.use((req, res, next) => {
  const accept = String(req.headers['accept-encoding'] || '');
  if (!/\bgzip\b/.test(accept)) return next();
  const orig = res.json.bind(res);
  res.json = (body) => {
    let payload;
    try {
      payload = JSON.stringify(body);
    } catch {
      return orig(body);
    }
    if (payload.length < 4096) return orig(body);
    zlib.gzip(Buffer.from(payload), (err, buf) => {
      if (err || res.headersSent) {
        if (!res.headersSent) return orig(body);
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', buf.length);
      res.end(buf);
    });
  };
  next();
});

// ── Rate limiters ─────────────────────────────────────────────────────────────
const loginLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 5,
  message: { error: 'Too many login attempts. Please try again in 5 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api/auth/login', loginLimiter);

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  message: { error: 'Too many requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api', apiLimiter);

// ── Chrome DevTools / favicon silencers ───────────────────────────────────────
app.get('/.well-known/appspecific/com.chrome.devtools.json', (req, res) => {
  res.json({ version: '1.0', type: 'node' });
});
app.get('/favicon.ico', (req, res) => res.status(204).end());

// ── Health check (no env leak) ────────────────────────────────────────────────
app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

// ── API routes ────────────────────────────────────────────────────────────────
app.use('/api/auth', require('./routes/auth'));
app.use('/api/stock', require('./routes/stock'));
app.use('/api/master', require('./routes/master'));
app.use('/api/inward', require('./routes/inward'));
app.use('/api/outward', require('./routes/outward'));
app.use('/api/users', require('./routes/users'));
app.use('/api/purchase-requests', require('./routes/purchaseRequests'));
app.use('/api/purchase-orders', require('./routes/purchaseOrders'));
app.use('/api/job-orders', require('./routes/jobOrders'));
app.use('/api/job-order-vendors', require('./routes/jobOrderVendors'));
app.use('/api/inward-vendors', require('./routes/inwardVendors'));
app.use('/api/embed', require('./routes/embed'));

// ── API 404 ───────────────────────────────────────────────────────────────────
app.use('/api', (req, res) => {
  res.status(404).json({ error: `Route ${req.method} ${req.path} not found` });
});

// ── SPA: serve Vite build (single-origin Hostinger deploy) ────────────────────
const distPath = path.join(__dirname, '../frontend/dist');
const distIndex = path.join(distPath, 'index.html');
const hasSpa = fs.existsSync(distIndex);

if (hasSpa) {
  app.use(express.static(distPath, { index: false, maxAge: isProd ? '1h' : 0 }));
  app.get('*', (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    res.sendFile(distIndex);
  });
} else {
  app.get('/', (req, res) => {
    res.json({
      message: 'Stockyard API is running',
      hint: 'Build the frontend (npm run build in frontend/) to serve the UI from this process.',
    });
  });
}

// ── Global error handler ──────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  const status = err.status || 500;
  console.error('[ERROR]', status, err.message);
  res.status(status).json({
    error: status < 500 ? err.message : 'Internal server error',
  });
});

// ── Seed default admin ────────────────────────────────────────────────────────
async function seedAdmin() {
  const User = require('./models/User');
  if (await User.countDocuments() > 0) return;

  const password = process.env.SEED_ADMIN_PASSWORD || (isProd ? null : 'admin@2026');
  if (!password) {
    console.warn('  ! No users exist and SEED_ADMIN_PASSWORD is unset — skipping admin seed.');
    return;
  }

  const hash = await bcrypt.hash(password, 10);
  await User.create({ name: 'Administrator', username: 'admin', password: hash, role: 'admin' });
  console.log(`  ✓ Seeded admin user  →  username: admin${isProd ? '' : `  |  password: ${password}`}`);
}

// ── Connect + Start ───────────────────────────────────────────────────────────
mongoose
  .connect(process.env.MONGODB_URI)
  .then(async () => {
    console.log('✓ MongoDB connected');
    await seedAdmin();
    const PORT = process.env.PORT || 5000;
    app.listen(PORT, () => {
      console.log(`✓ Stock Management System → http://localhost:${PORT}`);
      console.log(`✓ CORS allowed  → ${allowedOrigins.join(', ')}`);
      console.log(`✓ SPA           → ${hasSpa ? distPath : '(not built — API only)'}`);
      console.log(`✓ Environment   → ${process.env.NODE_ENV || 'development'}`);
    });
  })
  .catch((err) => {
    console.error('✗ MongoDB connection failed:', err.message);
    process.exit(1);
  });
