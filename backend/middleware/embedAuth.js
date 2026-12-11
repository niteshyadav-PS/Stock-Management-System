/**
 * Read-only Live Stock embed.
 * Production: EMBED_STOCK_TOKEN required; deny if unset.
 * Development: empty token → public (no key) for local screens.
 * When set: require ?key= or X-Embed-Token.
 */
function requireEmbedToken(req, res, next) {
  const expected = String(process.env.EMBED_STOCK_TOKEN || '').trim();
  const isProd = process.env.NODE_ENV === 'production';

  if (!expected) {
    if (isProd) {
      return res.status(503).json({
        error: 'Live Stock embed is locked. Set EMBED_STOCK_TOKEN on the server.',
      });
    }
    return next();
  }

  const got = String(
    req.headers['x-embed-token'] ||
      req.query.key ||
      req.query.embedToken ||
      '',
  ).trim();
  if (!got || got !== expected) {
    return res.status(401).json({ error: 'Invalid or missing embed key.' });
  }
  return next();
}

module.exports = { requireEmbedToken };
