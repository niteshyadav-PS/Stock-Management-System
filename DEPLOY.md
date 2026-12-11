# Single-link Hostinger deploy

Public URL (UI + API on the same origin):

`https://indigo-goshawk-630192.hostingersite.com`

The Express app in `backend/` serves:

- `/api/*` — JSON API  
- everything else — Vite SPA from `frontend/dist`

## Build

From the repo root:

```bash
npm run deploy:build
```

Or step by step:

```bash
cd frontend && npm ci && npm run build
cd ../backend && npm ci
```

Production frontend must use a **relative** API (`VITE_API_URL` empty in `frontend/.env.production`).

## Hostinger (Node app)

1. Deploy this repo (or upload with `frontend/dist` already built).
2. **Start command:** `node backend/server.js` (or `npm start` from root after build).
3. Attach domain **indigo-goshawk-630192.hostingersite.com** to this Node app.
4. Set environment variables:

| Variable | Notes |
|----------|--------|
| `NODE_ENV` | `production` |
| `MONGODB_URI` | Atlas URI including `/stockyard` |
| `JWT_SECRET` | Long random secret |
| `CORS_ORIGIN` | `https://indigo-goshawk-630192.hostingersite.com` |
| `SEED_ADMIN_PASSWORD` | Only needed on first empty DB |
| `EMBED_STOCK_TOKEN` | **Required** in production for Live Stock embed |

5. After cutover, stop using the separate API site (`mediumaquamarine-…`).

## Live Stock embed

In production the embed API rejects requests until `EMBED_STOCK_TOKEN` is set.

Use:

`https://indigo-goshawk-630192.hostingersite.com/embed/stock?key=YOUR_TOKEN`

## Smoke tests after deploy

1. Open the indigo URL → login works (no CORS errors).  
2. Item Master / Inward load.  
3. Users → **Reset password** (passwords are never shown in plain text).  
4. Open embed URL **with** `?key=` → Live Stock loads.  
5. Store / viewer roles do not receive unit prices on inward / stock summary API.

## Local development

- Frontend: `npm run dev` in `frontend` (Vite proxies `/api` → `localhost:5000`).  
- Backend: `npm run dev` in `backend`.  
- Keep `frontend/.env` without a remote `VITE_API_URL` for local proxy.
