const Product = require('../models/Product');
const RateSheet = require('../models/RateSheet');
const TradeScheme = require('../models/TradeScheme');

const READY_CASH_DISCOUNT = 2.0;
const VALID_PRICING_TIERS = ['Super Stockist', 'Distributor', 'Wholesaler', 'Retailer'];

function round2(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function isWithinValidityWindow(record, now = new Date()) {
  if (!record || record.isActive === false) return false;
  const current = now instanceof Date ? now : new Date(now);
  if (record.validFrom && current < new Date(record.validFrom)) return false;
  if (record.validTo && current > new Date(record.validTo)) return false;
  return true;
}

function pickBestRateItem(sheets, productId, qty) {
  const prodStr = String(productId);
  const numericQty = Number(qty) || 1;
  let best = null;

  for (const sheet of sheets) {
    for (const item of (sheet.items || [])) {
      const itemProd = item.product?._id || item.product;
      if (String(itemProd) !== prodStr) continue;
      const minQty = Number(item.minQty || 1);
      if (numericQty < minQty) continue;

      const customPrice = Number(item.customPrice);
      if (!Number.isFinite(customPrice) || customPrice < 0) continue;

      if (
        !best ||
        minQty > best.minQty ||
        (minQty === best.minQty && customPrice < best.unitPrice)
      ) {
        best = {
          unitPrice: round2(customPrice),
          minQty,
          rateSheetId: sheet._id || null,
          rateSheetName: sheet.name || '',
        };
      }
    }
  }
  return best;
}

/**
 * Pure, zero-DB price resolver:
 * Customer-specific RateSheet -> Tier RateSheet -> Product.basePrice.
 * Within a precedence level, highest matching minQty slab wins (lowest price on tie).
 */
function resolveEffectiveUnitPrice(product, retailer, qty, rateSheets = [], now = new Date()) {
  const basePrice = round2(product?.basePrice || 0);
  if (!product || !Array.isArray(rateSheets) || rateSheets.length === 0) {
    return {
      unitPrice: basePrice,
      source: 'BASE_PRICE',
      rateSheetId: null,
      rateSheetName: null,
    };
  }

  const activeSheets = rateSheets.filter((s) => isWithinValidityWindow(s, now));
  const retailerIdStr = retailer?._id ? String(retailer._id) : '';
  const assignedSheetIdStr = retailer?.rateSheetId
    ? String(retailer.rateSheetId._id || retailer.rateSheetId)
    : '';
  const tier = retailer?.pricingTier || 'Retailer';

  // 1. Customer-specific rate sheets (explicit rateSheetId on Retailer or sheet.retailerId match)
  const customerSheets = activeSheets.filter((s) => {
    const sId = s._id ? String(s._id) : '';
    const sRetailerId = s.retailerId ? String(s.retailerId._id || s.retailerId) : '';
    return (assignedSheetIdStr && sId === assignedSheetIdStr) ||
      (retailerIdStr && sRetailerId === retailerIdStr);
  });

  const customerMatch = pickBestRateItem(customerSheets, product._id, qty);
  if (customerMatch) {
    return {
      unitPrice: customerMatch.unitPrice,
      source: 'CUSTOMER_SHEET',
      rateSheetId: customerMatch.rateSheetId,
      rateSheetName: customerMatch.rateSheetName,
    };
  }

  // 2. Tier-level rate sheets (excluding sheets bound to another specific retailer)
  const tierSheets = activeSheets.filter((s) => !s.retailerId && s.tier === tier);
  const tierMatch = pickBestRateItem(tierSheets, product._id, qty);
  if (tierMatch) {
    return {
      unitPrice: tierMatch.unitPrice,
      source: 'TIER_SHEET',
      rateSheetId: tierMatch.rateSheetId,
      rateSheetName: tierMatch.rateSheetName,
    };
  }

  // 3. Default catalog basePrice
  return {
    unitPrice: basePrice,
    source: 'BASE_PRICE',
    rateSheetId: null,
    rateSheetName: null,
  };
}

function isRetailerEligibleForScheme(scheme, retailer) {
  if (!scheme) return false;
  const retailerIdStr = retailer?._id ? String(retailer._id) : '';
  const tier = retailer?.pricingTier || 'Retailer';

  const excluded = (scheme.excludedRetailers || []).map((id) => String(id._id || id));
  if (retailerIdStr && excluded.includes(retailerIdStr)) {
    return false;
  }

  const eligibleRetailers = (scheme.eligibleRetailers || []).map((id) => String(id._id || id));
  if (eligibleRetailers.length > 0 && (!retailerIdStr || !eligibleRetailers.includes(retailerIdStr))) {
    return false;
  }

  const eligibleTiers = Array.isArray(scheme.eligibleTiers) ? scheme.eligibleTiers : [];
  if (eligibleTiers.length > 0 && !eligibleTiers.includes(tier)) {
    return false;
  }

  return true;
}

function filterEligibleItems(scheme, items, productMap) {
  const prodIds = new Set((scheme.applicableProducts || []).map((id) => String(id._id || id)));
  const cats = new Set((scheme.applicableCategories || []).map((c) => String(c).trim().toLowerCase()));

  if (prodIds.size === 0 && cats.size === 0) {
    return items;
  }

  return items.filter((item) => {
    const prodId = String(item.product?._id || item.product);
    if (prodIds.has(prodId)) return true;
    const prod = productMap.get(prodId) || item.productDoc;
    const cat = String(prod?.category || item.category || '').trim().toLowerCase();
    return cat && cats.has(cat);
  });
}

function evaluateSingleScheme(scheme, items, productMap) {
  if (scheme.type === 'BUY_X_GET_Y') {
    const cfg = scheme.buyXGetY;
    if (!cfg || !cfg.buyQty || !cfg.freeQty || cfg.buyQty <= 0 || cfg.freeQty <= 0) {
      return null;
    }

    const triggerProdStr = cfg.triggerProduct ? String(cfg.triggerProduct._id || cfg.triggerProduct) : '';
    const triggerCatLower = String(cfg.triggerCategory || '').trim().toLowerCase();

    const matchingItems = items.filter((item) => {
      const prodId = String(item.product?._id || item.product);
      if (triggerProdStr) return prodId === triggerProdStr;
      if (triggerCatLower) {
        const prod = productMap.get(prodId) || item.productDoc;
        return String(prod?.category || item.category || '').trim().toLowerCase() === triggerCatLower;
      }
      return true;
    });

    const triggerQty = matchingItems.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
    const batches = Math.floor(triggerQty / Number(cfg.buyQty));
    if (batches < 1) return null;

    let totalFreeQty = batches * Number(cfg.freeQty);
    if (cfg.maxFreeQty && Number(cfg.maxFreeQty) > 0) {
      totalFreeQty = Math.min(totalFreeQty, Number(cfg.maxFreeQty));
    }

    const freeProdId = String(
      (cfg.freeProduct && (cfg.freeProduct._id || cfg.freeProduct)) ||
      triggerProdStr ||
      (matchingItems[0] && (matchingItems[0].product?._id || matchingItems[0].product)) ||
      ''
    );
    if (!freeProdId || totalFreeQty <= 0) return null;

    const freeProdDoc = productMap.get(freeProdId);
    const unitVal = Number(freeProdDoc?.basePrice || 0);
    const valuation = round2(totalFreeQty * unitVal);

    return {
      schemeId: scheme._id,
      name: scheme.name,
      type: scheme.type,
      code: scheme.code || '',
      isMandatory: Boolean(scheme.isMandatory),
      discountAmount: 0,
      freeItems: [
        {
          product: freeProdId,
          productName: freeProdDoc?.name || 'Free Promotional Item',
          sku: freeProdDoc?.sku || '',
          quantity: totalFreeQty,
          valuation,
        },
      ],
      schemeLiability: valuation,
      budgetCap: scheme.budgetCap ?? null,
      budgetUsed: Number(scheme.budgetUsed || 0),
    };
  }

  // SLAB_DISCOUNT, VOLUME_DISCOUNT, PROMO_CODE
  const eligibleItems = filterEligibleItems(scheme, items, productMap);
  if (eligibleItems.length === 0) return null;

  const eligibleQty = eligibleItems.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
  const eligibleValue = round2(eligibleItems.reduce((sum, it) => sum + (Number(it.subTotal) || 0), 0));
  if (eligibleQty <= 0 || eligibleValue <= 0) return null;

  const slabs = Array.isArray(scheme.slabs) ? scheme.slabs : [];
  let bestDiscount = 0;

  for (const slab of slabs) {
    const minQty = Number(slab.minQty || 0);
    const minVal = Number(slab.minOrderValue || 0);
    if (eligibleQty < minQty || eligibleValue < minVal) continue;

    let disc = 0;
    if (scheme.discountType === 'FLAT') {
      disc = round2(Math.min(eligibleValue, Number(slab.discountValue || 0)));
    } else {
      const pct = Math.min(100, Math.max(0, Number(slab.discountValue || 0)));
      disc = round2((eligibleValue * pct) / 100);
    }

    if (disc > bestDiscount) {
      bestDiscount = disc;
    }
  }

  if (bestDiscount <= 0) return null;

  return {
    schemeId: scheme._id,
    name: scheme.name,
    type: scheme.type,
    code: scheme.code || '',
    isMandatory: Boolean(scheme.isMandatory),
    discountAmount: bestDiscount,
    freeItems: [],
    schemeLiability: bestDiscount,
    budgetCap: scheme.budgetCap ?? null,
    budgetUsed: Number(scheme.budgetUsed || 0),
  };
}

/**
 * Pure, deterministic EvaluateTradeSchemes() engine.
 * Stacking policy:
 *  - Mandatory schemes always apply.
 *  - Best-value automatic discount scheme (SLAB_DISCOUNT / VOLUME_DISCOUNT).
 *  - Best-value BUY_X_GET_Y free-SKU scheme.
 *  - Optional 1 matching PROMO_CODE scheme.
 *  - Sequential 2% Ready Cash discount applies on post-scheme subtotal.
 *  - Soft-cap budget warning: flags budgetExceeded: true when budgetUsed + liability > budgetCap.
 */
function evaluateTradeSchemes({
  retailer,
  items = [],
  paymentTerms = 'Credit',
  promoCode = '',
  now = new Date(),
  schemes = [],
  productMap = new Map(),
}) {
  const grossTotal = round2(items.reduce((sum, it) => sum + (Number(it.subTotal) || 0), 0));
  const normalizedPromo = String(promoCode || '').trim().toUpperCase();
  const warnings = [];

  const eligibleSchemes = (schemes || []).filter(
    (s) => isWithinValidityWindow(s, now) && isRetailerEligibleForScheme(s, retailer)
  );

  const mandatorySelected = [];
  const autoDiscountCandidates = [];
  const buyXGetYCandidates = [];
  let promoMatch = null;

  for (const scheme of eligibleSchemes) {
    if (scheme.type === 'PROMO_CODE') {
      if (!normalizedPromo || String(scheme.code || '').trim().toUpperCase() !== normalizedPromo) {
        continue;
      }
      const res = evaluateSingleScheme(scheme, items, productMap);
      if (res) {
        promoMatch = res;
      }
      continue;
    }

    const res = evaluateSingleScheme(scheme, items, productMap);
    if (!res) continue;

    if (res.isMandatory) {
      mandatorySelected.push(res);
    } else if (res.type === 'BUY_X_GET_Y') {
      buyXGetYCandidates.push(res);
    } else {
      autoDiscountCandidates.push(res);
    }
  }

  let promoCodeError = null;
  if (normalizedPromo && !promoMatch) {
    promoCodeError = `Promo code '${normalizedPromo}' is invalid, expired, or cart does not meet minimum criteria.`;
    warnings.push(promoCodeError);
  }

  const chosen = [...mandatorySelected];

  // Best non-mandatory automatic discount scheme
  if (autoDiscountCandidates.length > 0) {
    autoDiscountCandidates.sort((a, b) => b.discountAmount - a.discountAmount);
    chosen.push(autoDiscountCandidates[0]);
  }

  // Best non-mandatory BUY_X_GET_Y scheme
  if (buyXGetYCandidates.length > 0) {
    buyXGetYCandidates.sort((a, b) => b.schemeLiability - a.schemeLiability);
    chosen.push(buyXGetYCandidates[0]);
  }

  // Optional matched promo code
  if (promoMatch) {
    chosen.push(promoMatch);
  }

  // Deduplicate by schemeId and evaluate soft budgetCap warnings
  const seenIds = new Set();
  const appliedSchemes = [];
  const freeItems = [];

  for (const entry of chosen) {
    const idKey = entry.schemeId ? String(entry.schemeId) : entry.name;
    if (seenIds.has(idKey)) continue;
    seenIds.add(idKey);

    const hasCap = entry.budgetCap !== null && entry.budgetCap !== undefined && Number.isFinite(Number(entry.budgetCap));
    const budgetExceeded = hasCap && (entry.budgetUsed + entry.schemeLiability > Number(entry.budgetCap));
    if (budgetExceeded) {
      warnings.push(
        `Promotion budget soft-cap exceeded for '${entry.name}' (projected ₹${round2(entry.budgetUsed + entry.schemeLiability)} > cap ₹${round2(entry.budgetCap)}). Flagged for Manager/Boss review.`
      );
    }

    appliedSchemes.push({
      schemeId: entry.schemeId,
      name: entry.name,
      type: entry.type,
      code: entry.code,
      discountAmount: round2(entry.discountAmount),
      freeItems: entry.freeItems,
      schemeLiability: round2(entry.schemeLiability),
      budgetExceeded,
    });

    for (const fi of entry.freeItems) {
      freeItems.push({
        ...fi,
        schemeId: entry.schemeId,
        schemeName: entry.name,
      });
    }
  }

  const rawSchemeDiscount = round2(appliedSchemes.reduce((sum, s) => sum + s.discountAmount, 0));
  const schemeDiscountTotal = round2(Math.min(grossTotal, rawSchemeDiscount));
  const postSchemeSubtotal = round2(Math.max(0, grossTotal - schemeDiscountTotal));

  // Sequential 2% Ready Cash discount on post-scheme subtotal (no double-dipping on gross)
  const isReadyCash = paymentTerms === 'Ready Cash';
  const readyCashDiscount = isReadyCash ? round2((postSchemeSubtotal * READY_CASH_DISCOUNT) / 100) : 0;
  const totalDiscount = round2(schemeDiscountTotal + readyCashDiscount);
  const netPayable = round2(Math.max(0, postSchemeSubtotal - readyCashDiscount));
  const totalSchemeLiability = round2(appliedSchemes.reduce((sum, s) => sum + s.schemeLiability, 0));

  return {
    grossTotal,
    schemeDiscountTotal,
    postSchemeSubtotal,
    readyCashDiscount,
    totalDiscount,
    netPayable,
    appliedSchemes,
    freeItems,
    warnings,
    promoCodeError,
    totalSchemeLiability,
  };
}

/**
 * Bulk-loads Products, active RateSheets, and active TradeSchemes (zero N+1) and
 * evaluates complete cart pricing + free-SKU stock feasibility.
 */
async function evaluateCartPricingAndSchemes({
  retailer,
  normalizedItems,
  paymentTerms = 'Credit',
  promoCode = '',
  now = new Date(),
  session = null,
}) {
  const paidProductIds = normalizedItems.map((it) => it.product);
  const tier = retailer?.pricingTier || 'Retailer';

  // 1. Batched queries (3 total, zero N+1)
  const rateSheetOr = [{ tier, retailerId: null }];
  if (retailer?._id) rateSheetOr.push({ retailerId: retailer._id });
  if (retailer?.rateSheetId) rateSheetOr.push({ _id: retailer.rateSheetId });

  const [paidProducts, activeRateSheets, activeSchemes] = await Promise.all([
    Product.find({ _id: { $in: paidProductIds } }).session(session || null),
    RateSheet.find({ isActive: true, $or: rateSheetOr }).session(session || null).lean(),
    TradeScheme.find({ isActive: true }).session(session || null).lean(),
  ]);

  const productMap = new Map(paidProducts.map((p) => [String(p._id), p]));

  if (productMap.size !== normalizedItems.length) {
    const err = new Error('One or more products not found');
    err.statusCode = 400;
    throw err;
  }

  // Load any extra free-SKU products referenced by BUY_X_GET_Y schemes in one batched query
  const extraFreeProductIds = [];
  for (const s of activeSchemes) {
    const freeId = s.buyXGetY?.freeProduct ? String(s.buyXGetY.freeProduct) : null;
    if (freeId && !productMap.has(freeId)) {
      extraFreeProductIds.push(freeId);
    }
  }
  if (extraFreeProductIds.length > 0) {
    const extraProducts = await Product.find({ _id: { $in: [...new Set(extraFreeProductIds)] } })
      .session(session || null);
    for (const ep of extraProducts) {
      productMap.set(String(ep._id), ep);
    }
  }

  // 2. Resolve effective unit prices per paid item
  const pricedItems = normalizedItems.map((item) => {
    const product = productMap.get(String(item.product));
    let unitPrice;
    let priceSource = 'EXPLICIT_OVERRIDE';
    let rateSheetId = null;
    let rateSheetName = null;

    if (item.unitPrice !== undefined) {
      unitPrice = round2(item.unitPrice);
    } else {
      const resolved = resolveEffectiveUnitPrice(product, retailer, item.quantity, activeRateSheets, now);
      unitPrice = resolved.unitPrice;
      priceSource = resolved.source;
      rateSheetId = resolved.rateSheetId;
      rateSheetName = resolved.rateSheetName;
    }

    const subTotal = round2(unitPrice * item.quantity);
    return {
      product: product._id,
      productDoc: product,
      name: product.name,
      sku: product.sku,
      category: product.category,
      quantity: item.quantity,
      basePrice: round2(product.basePrice),
      unitPrice,
      subTotal,
      priceSource,
      rateSheetApplied: rateSheetId,
      rateSheetName,
      locationSnap: product.inventory?.physicalPath || 'Unassigned',
    };
  });

  // 3. Evaluate Trade Schemes
  const schemeResult = evaluateTradeSchemes({
    retailer,
    items: pricedItems,
    paymentTerms,
    promoCode,
    now,
    schemes: activeSchemes,
    productMap,
  });

  // 4. Verify free-SKU stock feasibility (paidQty + freeQty <= stockCount); skip free item with warning if short
  const paidQtyByProd = new Map();
  for (const it of pricedItems) {
    const id = String(it.product);
    paidQtyByProd.set(id, (paidQtyByProd.get(id) || 0) + it.quantity);
  }

  const allocatedFreeByProd = new Map();
  const feasibleFreeItems = [];
  const skippedFreeSchemeIds = new Set();

  for (const fi of schemeResult.freeItems) {
    const prodId = String(fi.product);
    const prod = productMap.get(prodId);
    const available = Number(prod?.inventory?.stockCount || 0);
    const alreadyNeeded = (paidQtyByProd.get(prodId) || 0) + (allocatedFreeByProd.get(prodId) || 0);

    if (!prod || alreadyNeeded + fi.quantity > available) {
      skippedFreeSchemeIds.add(String(fi.schemeId));
      schemeResult.warnings.push(
        `Skipped free SKU '${fi.productName}' (qty ${fi.quantity}) for scheme '${fi.schemeName}' due to insufficient sellable stock (available: ${Math.max(0, available - alreadyNeeded)}).`
      );
      continue;
    }

    allocatedFreeByProd.set(prodId, (allocatedFreeByProd.get(prodId) || 0) + fi.quantity);
    feasibleFreeItems.push({
      ...fi,
      locationSnap: prod.inventory?.physicalPath || 'Unassigned',
    });
  }

  // Adjust appliedSchemes if any free-SKU scheme was skipped due to stock shortfall
  const finalAppliedSchemes = schemeResult.appliedSchemes.filter((s) => {
    if (s.type === 'BUY_X_GET_Y' && skippedFreeSchemeIds.has(String(s.schemeId))) {
      return false;
    }
    return true;
  });

  const finalTotalLiability = round2(
    finalAppliedSchemes.reduce((sum, s) => sum + (Number(s.schemeLiability) || 0), 0)
  );

  return {
    productMap,
    pricedItems,
    freeItems: feasibleFreeItems,
    appliedSchemes: finalAppliedSchemes,
    grossTotal: schemeResult.grossTotal,
    schemeDiscountTotal: schemeResult.schemeDiscountTotal,
    postSchemeSubtotal: schemeResult.postSchemeSubtotal,
    readyCashDiscount: schemeResult.readyCashDiscount,
    totalDiscount: schemeResult.totalDiscount,
    netPayable: schemeResult.netPayable,
    warnings: schemeResult.warnings,
    promoCodeError: schemeResult.promoCodeError,
    totalSchemeLiability: finalTotalLiability,
  };
}

module.exports = {
  READY_CASH_DISCOUNT,
  VALID_PRICING_TIERS,
  round2,
  isWithinValidityWindow,
  resolveEffectiveUnitPrice,
  isRetailerEligibleForScheme,
  evaluateTradeSchemes,
  evaluateCartPricingAndSchemes,
};
