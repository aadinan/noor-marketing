/**
 * Zero-dependency Tally-compatible Vyapar XML parser.
 * Parses Vyapar `master.xml` (StockItem + Ledger masters) and `voucher.xml`
 * (Sales, Purchase, Sales Return/Credit Note, Receipt, Payment, Stock Journal),
 * including exact `Round_Off` / `Round Off` ledger lines.
 */

function decodeXmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}

function round2(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function parseNumber(raw) {
  if (raw === null || raw === undefined) return 0;
  const str = String(raw).replace(/,/g, '').trim();
  const match = str.match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : 0;
}

function normalizeKey(str) {
  return String(str || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
}

function parseTallyDate(raw) {
  if (!raw) return new Date();
  const s = String(raw).trim();
  // YYYYMMDD (Tally standard)
  const ymd = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (ymd) {
    return new Date(Date.UTC(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])));
  }
  // DD-MM-YYYY or DD/MM/YYYY
  const dmy = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmy) {
    return new Date(Date.UTC(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1])));
  }
  // YYYY-MM-DD
  const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) {
    return new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
  }
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function deriveFinancialYear(dateInput) {
  const d = dateInput instanceof Date && !Number.isNaN(dateInput.getTime())
    ? dateInput
    : parseTallyDate(dateInput);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1; // 1..12
  if (month >= 4) {
    return `FY${year}-${String((year + 1) % 100).padStart(2, '0')}`;
  }
  return `FY${year - 1}-${String(year % 100).padStart(2, '0')}`;
}

function getTagBlocks(xml, tagName) {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`<${escaped}(?:\\s([^>]*))?>([\\s\\S]*?)</${escaped}>`, 'gi');
  const results = [];
  let match;
  while ((match = regex.exec(xml)) !== null) {
    results.push({
      attrs: parseAttributes(match[1] || ''),
      inner: match[2] || '',
    });
  }
  return results;
}

function parseAttributes(attrStr) {
  const attrs = {};
  if (!attrStr) return attrs;
  const regex = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = regex.exec(attrStr)) !== null) {
    attrs[match[1].toUpperCase()] = decodeXmlEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

function getFirstTagValue(xml, tagNames) {
  const names = Array.isArray(tagNames) ? tagNames : [tagNames];
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)</${escaped}>`, 'i');
    const match = regex.exec(xml);
    if (match && match[1] !== undefined) {
      const val = decodeXmlEntities(match[1]);
      if (val !== '') return val;
    }
  }
  return '';
}

function mapVoucherType(rawType) {
  const normalized = String(rawType || '').trim().toUpperCase();
  if (!normalized) return null;
  if (normalized.includes('RETURN') || normalized.includes('CREDIT NOTE')) return 'SALES_RETURN';
  if (normalized.includes('SALE') || normalized.includes('TAX INVOICE')) return 'SALES';
  if (normalized.includes('PURCHASE')) return 'PURCHASE';
  if (normalized.includes('RECEIPT') || normalized.includes('PAYMENT-IN') || normalized.includes('PAYMENT IN')) return 'RECEIPT';
  if (normalized.includes('PAYMENT-OUT') || normalized.includes('PAYMENT OUT') || normalized === 'PAYMENT') return 'PAYMENT';
  if (normalized.includes('STOCK') || normalized.includes('PHYSICAL')) return 'STOCK_ADJUSTMENT';
  return null;
}

function detectPaymentMode(ledgerName) {
  const upper = String(ledgerName || '').toUpperCase();
  if (upper.includes('UPI') || upper.includes('GPAY') || upper.includes('PHONEPE') || upper.includes('PAYTM')) {
    return 'UPI';
  }
  if (upper.includes('CHEQUE') || upper.includes('CHQ')) return 'Cheque';
  if (upper.includes('NEFT') || upper.includes('RTGS') || upper.includes('IMPS')) return 'NEFT';
  if (upper.includes('BANK') || upper.includes('HDFC') || upper.includes('ICICI') || upper.includes('SBI')) {
    return 'Bank Transfer';
  }
  if (upper.includes('CASH')) return 'Cash';
  return null;
}

function isRoundOffLedger(ledgerName) {
  const upper = String(ledgerName || '').trim().toUpperCase();
  return (
    upper === 'ROUND OFF' ||
    upper === 'ROUND_OFF' ||
    upper === 'ROUNDING OFF' ||
    upper === 'ROUNDOFF' ||
    upper.startsWith('ROUND OFF') ||
    upper.startsWith('ROUND_OFF')
  );
}

function isTaxOrDutyLedger(ledgerName) {
  const upper = String(ledgerName || '').toUpperCase();
  return (
    upper.includes('CGST') ||
    upper.includes('SGST') ||
    upper.includes('IGST') ||
    upper.includes('CESS') ||
    upper.includes('GST') ||
    upper.includes('SALES') ||
    upper.includes('PURCHASE') ||
    upper.includes('DISCOUNT')
  );
}

function parseInventoryEntries(voucherXml) {
  const entryTags = [
    'ALLINVENTORYENTRIES.LIST',
    'INVENTORYENTRIES.LIST',
    'INVENTORYENTRIESIN.LIST',
    'INVENTORYENTRIESOUT.LIST',
  ];
  const items = [];
  for (const tag of entryTags) {
    const blocks = getTagBlocks(voucherXml, tag);
    for (const block of blocks) {
      const inner = block.inner;
      const itemName = getFirstTagValue(inner, ['STOCKITEMNAME', 'ITEMNAME', 'NAME']);
      if (!itemName) continue;
      const sku = getFirstTagValue(inner, ['ITEMCODE', 'PARTNO', 'SKU', 'BARCODE']);
      const hsnCode = getFirstTagValue(inner, ['HSNCODE', 'HSNSACCODE', 'HSN']);
      const barcode = getFirstTagValue(inner, ['BARCODE', 'ITEMBARCODE']);
      const qtyRaw = getFirstTagValue(inner, ['ACTUALQTY', 'BILLEDQTY', 'QTY', 'QUANTITY']);
      const rateRaw = getFirstTagValue(inner, ['RATE', 'UNITPRICE']);
      const amountRaw = getFirstTagValue(inner, ['AMOUNT', 'SUBTOTAL', 'TOTAL']);
      const discountRaw = getFirstTagValue(inner, ['DISCOUNT', 'DISCOUNTAMOUNT']);

      const quantity = Math.abs(parseNumber(qtyRaw));
      const rate = Math.abs(parseNumber(rateRaw));
      const amount = Math.abs(parseNumber(amountRaw)) || round2(quantity * rate);
      const discount = Math.abs(parseNumber(discountRaw));
      // For Stock Journal: signed quantity from ACTUALQTY or IN/OUT tag
      let signedQty = parseNumber(qtyRaw);
      if (tag === 'INVENTORYENTRIESOUT.LIST' && signedQty > 0) signedQty = -signedQty;
      if (tag === 'INVENTORYENTRIESIN.LIST' && signedQty < 0) signedQty = Math.abs(signedQty);

      items.push({
        vyaparKey: normalizeKey(sku || itemName),
        itemName,
        sku: sku ? normalizeKey(sku) : '',
        hsnCode: hsnCode ? normalizeKey(hsnCode) : '',
        barcode: barcode ? barcode.trim() : '',
        quantity: quantity || 1,
        signedQuantity: signedQty || quantity || 0,
        rate: rate || (quantity > 0 ? round2(amount / quantity) : amount),
        discount: round2(discount),
        amount: round2(amount),
      });
    }
  }
  return items;
}

function parseVyaparXml(xmlText) {
  const text = String(xmlText || '').replace(/^\uFEFF/, '').trim();
  if (!text || !text.includes('<')) {
    throw new Error('Invalid or empty Vyapar XML content');
  }

  const masters = {
    skus: [],
    parties: [],
    suppliers: [],
  };

  // 1. Parse Master StockItems
  const stockBlocks = getTagBlocks(text, 'STOCKITEM');
  for (const block of stockBlocks) {
    const name = block.attrs.NAME || getFirstTagValue(block.inner, ['NAME', 'LANGUAGENAME.LIST']);
    if (!name) continue;
    const sku = getFirstTagValue(block.inner, ['PARTNO', 'ITEMCODE', 'SKU', 'ALIAS']);
    const hsnCode = getFirstTagValue(block.inner, ['HSNCODE', 'HSN']);
    const barcode = getFirstTagValue(block.inner, ['BARCODE', 'ITEMBARCODE']);
    const openingStock = parseNumber(getFirstTagValue(block.inner, ['OPENINGBALANCE', 'OPENINGQTY']));
    const openingRate = Math.abs(parseNumber(getFirstTagValue(block.inner, ['OPENINGRATE', 'STANDARDPRICE'])));
    masters.skus.push({
      entityType: 'SKU',
      vyaparKey: normalizeKey(sku || name),
      vyaparName: name,
      sku: sku ? normalizeKey(sku) : '',
      hsnCode: hsnCode ? normalizeKey(hsnCode) : '',
      barcode: barcode ? barcode.trim() : '',
      openingStock,
      openingRate,
    });
  }

  // 2. Parse Master Ledgers (Parties & Suppliers)
  const ledgerBlocks = getTagBlocks(text, 'LEDGER');
  for (const block of ledgerBlocks) {
    const name = block.attrs.NAME || getFirstTagValue(block.inner, ['NAME']);
    if (!name) continue;
    const parent = getFirstTagValue(block.inner, ['PARENT']).toUpperCase();
    const gstin = normalizeKey(getFirstTagValue(block.inner, ['PARTYGSTIN', 'GSTIN', 'INCOMETAXNUMBER']));
    const phone = getFirstTagValue(block.inner, ['LEDGERMOBILE', 'LEDGERPHONE', 'PHONE']);
    const openingBalance = parseNumber(getFirstTagValue(block.inner, ['OPENINGBALANCE']));

    if (parent.includes('CREDITOR') || parent.includes('SUPPLIER')) {
      masters.suppliers.push({
        entityType: 'SUPPLIER',
        vyaparKey: normalizeKey(gstin || name),
        vyaparName: name,
        gstin,
        phone,
        openingBalance,
      });
    } else if (parent.includes('DEBTOR') || parent.includes('CUSTOMER') || parent.includes('PARTY') || gstin) {
      masters.parties.push({
        entityType: 'PARTY',
        vyaparKey: normalizeKey(gstin || name),
        vyaparName: name,
        gstin,
        phone,
        openingBalance,
      });
    }
  }

  // 3. Parse Vouchers
  const vouchers = [];
  const voucherBlocks = getTagBlocks(text, 'VOUCHER');
  for (let i = 0; i < voucherBlocks.length; i += 1) {
    const block = voucherBlocks[i];
    const inner = block.inner;
    const rawType = block.attrs.VCHTYPE || getFirstTagValue(inner, ['VOUCHERTYPENAME', 'VCHTYPE']);
    const voucherType = mapVoucherType(rawType);
    if (!voucherType) continue;

    const invoiceNo =
      getFirstTagValue(inner, ['VOUCHERNUMBER', 'INVOICENO', 'REFERENCE']) ||
      `VCH-${i + 1}`;
    const rawDate = getFirstTagValue(inner, ['DATE', 'EFFECTIVEDATE']);
    const voucherDate = parseTallyDate(rawDate);
    const financialYear = deriveFinancialYear(voucherDate);

    const partyName = getFirstTagValue(inner, ['PARTYLEDGERNAME', 'PARTYNAME', 'BASICBUYERNAME']);
    const partyGstin = normalizeKey(getFirstTagValue(inner, ['PARTYGSTIN', 'GSTIN']));
    const narration = getFirstTagValue(inner, ['NARRATION']);

    const items = parseInventoryEntries(inner);
    const ledgerEntries = [
      ...getTagBlocks(inner, 'ALLLEDGERENTRIES.LIST'),
      ...getTagBlocks(inner, 'LEDGERENTRIES.LIST'),
    ];

    let roundOffAmount = 0;
    let partyLedgerAmount = 0;
    let paidAmount = 0;
    let paymentMode = 'Cash';
    let taxAmount = 0;
    let discountAmount = 0;
    let receiptPartyFromLedger = '';

    for (const entry of ledgerEntries) {
      const lName = getFirstTagValue(entry.inner, ['LEDGERNAME']);
      const rawAmt = parseNumber(getFirstTagValue(entry.inner, ['AMOUNT']));
      if (!lName) continue;

      if (isRoundOffLedger(lName)) {
        // In Tally/Vyapar XML: positive credit on sales = addition to invoice, negative = subtraction
        // Normalize sign relative to invoice total below; Tally stores sales credits as positive, party debit as negative
        roundOffAmount = round2(roundOffAmount + rawAmt);
        continue;
      }

      const upperName = lName.toUpperCase();
      if (upperName.includes('DISCOUNT')) {
        discountAmount = round2(discountAmount + Math.abs(rawAmt));
        continue;
      }
      if (upperName.includes('CGST') || upperName.includes('SGST') || upperName.includes('IGST') || upperName.includes('CESS')) {
        taxAmount = round2(taxAmount + Math.abs(rawAmt));
        continue;
      }

      const mode = detectPaymentMode(lName);
      if (mode) {
        paidAmount = round2(paidAmount + Math.abs(rawAmt));
        paymentMode = mode;
        continue;
      }

      if (partyName && normalizeKey(lName) === normalizeKey(partyName)) {
        partyLedgerAmount = round2(Math.abs(rawAmt));
        continue;
      }

      if (!receiptPartyFromLedger && !isTaxOrDutyLedger(lName)) {
        receiptPartyFromLedger = lName;
        if (!partyLedgerAmount) {
          partyLedgerAmount = round2(Math.abs(rawAmt));
        }
      }
    }

    const effectivePartyName = partyName || receiptPartyFromLedger;
    const itemsSubtotal = round2(items.reduce((sum, item) => sum + item.amount, 0));
    const explicitTotal = Math.abs(parseNumber(getFirstTagValue(inner, ['TOTALAMOUNT', 'INVOICETOTAL'])));

    let grossAmount = itemsSubtotal > 0 ? round2(itemsSubtotal + taxAmount) : (partyLedgerAmount || explicitTotal || paidAmount);
    let netPayable;

    if (voucherType === 'RECEIPT' || voucherType === 'PAYMENT') {
      netPayable = round2(paidAmount || partyLedgerAmount || explicitTotal);
      grossAmount = netPayable;
    } else if (explicitTotal > 0) {
      netPayable = round2(explicitTotal);
      if (roundOffAmount === 0 && grossAmount > 0) {
        const diff = round2(netPayable - (grossAmount - discountAmount));
        if (Math.abs(diff) <= 1) {
          roundOffAmount = diff;
        }
      }
    } else if (partyLedgerAmount > 0 && itemsSubtotal > 0) {
      // Reconcile roundOffAmount sign so (grossAmount - discountAmount + roundOffAmount === partyLedgerAmount)
      const expectedWithoutRoundOff = round2(grossAmount - discountAmount);
      const exactDiff = round2(partyLedgerAmount - expectedWithoutRoundOff);
      if (Math.abs(exactDiff) <= 1 && Math.abs(roundOffAmount) > 0) {
        roundOffAmount = exactDiff;
      }
      netPayable = round2(partyLedgerAmount);
    } else {
      netPayable = round2(grossAmount - discountAmount + roundOffAmount);
    }

    // For counter sales where Cash/UPI ledger matches the full bill and no separate party debit exists
    if (voucherType === 'SALES' && paidAmount > netPayable && netPayable > 0) {
      paidAmount = netPayable;
    }

    vouchers.push({
      voucherType,
      invoiceNo,
      voucherDate: voucherDate.toISOString(),
      financialYear,
      party: effectivePartyName
        ? {
            vyaparKey: normalizeKey(partyGstin || effectivePartyName),
            vyaparName: effectivePartyName,
            gstin: partyGstin,
          }
        : null,
      items,
      grossAmount: round2(grossAmount),
      taxAmount: round2(taxAmount),
      discountAmount: round2(discountAmount),
      roundOffAmount: round2(roundOffAmount),
      netPayable: round2(netPayable),
      paidAmount: round2(voucherType === 'RECEIPT' ? netPayable : paidAmount),
      paymentMode,
      narration,
    });
  }

  return { masters, vouchers };
}

module.exports = {
  parseVyaparXml,
  parseTallyDate,
  deriveFinancialYear,
  normalizeKey,
  parseNumber,
  round2,
  mapVoucherType,
};
