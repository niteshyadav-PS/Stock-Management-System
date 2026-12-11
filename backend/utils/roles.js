'use strict';

/** Roles that may see unit prices / monetary totals (matches frontend canSeePrice). */
const PRICE_ROLES = ['admin', 'purchase'];

function canSeePrice(role) {
  return PRICE_ROLES.includes(String(role || ''));
}

function stripPriceFields(doc) {
  if (!doc || typeof doc !== 'object') return doc;
  const { price, ...rest } = doc;
  return rest;
}

/** Strip price from a list payload (array or { items, ... }). */
function stripInwardPrices(payload) {
  if (Array.isArray(payload)) {
    return payload.map(stripPriceFields);
  }
  if (payload && Array.isArray(payload.items)) {
    return { ...payload, items: payload.items.map(stripPriceFields) };
  }
  return payload;
}

function stripStockSummaryPrices(summary) {
  if (!summary || typeof summary !== 'object') return summary;
  const totals = { ...(summary.totals || {}) };
  delete totals.inValue;
  delete totals.pendingPriceCount;
  const items = (summary.items || []).map((row) => {
    if (!row || typeof row !== 'object') return row;
    const { inValue, pricedQty, ...rest } = row;
    return rest;
  });
  return { ...summary, totals, items };
}

function stripPoPrices(payload) {
  const stripOne = (po) => {
    if (!po || typeof po !== 'object') return po;
    const items = Array.isArray(po.items)
      ? po.items.map((it) => {
          if (!it || typeof it !== 'object') return it;
          const { price, ...rest } = it;
          return rest;
        })
      : po.items;
    return { ...po, items };
  };
  if (Array.isArray(payload)) return payload.map(stripOne);
  if (payload && Array.isArray(payload.items)) {
    return { ...payload, items: payload.items.map(stripOne) };
  }
  return stripOne(payload);
}

module.exports = {
  PRICE_ROLES,
  canSeePrice,
  stripInwardPrices,
  stripStockSummaryPrices,
  stripPoPrices,
};
