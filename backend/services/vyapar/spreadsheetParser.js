const zlib = require('zlib');
const {
  parseTallyDate,
  deriveFinancialYear,
  normalizeKey,
  parseNumber,
  round2,
  mapVoucherType,
} = require('./xmlParser');

/**
 * Zero-dependency CSV + native OOXML (.xlsx) reader & writer for Vyapar reports
 * and ERP -> Vyapar Inbox import templates.
 */

// --- CRC32 (IEEE 802.3) for valid ZIP/XLSX output ---
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function decodeXml(str) {
  return String(str || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => String.fromCharCode(parseInt(d, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

// --- RFC 4180 CSV Parser ---
function parseCsv(csvText) {
  const text = String(csvText || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell.trim());
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell.trim());
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell.trim());
  if (row.some((v) => v !== '')) rows.push(row);
  return rows;
}

// --- RFC 4180 CSV Writer (with formula-injection guard) ---
function sanitizeCsvCell(val) {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildCsvString(headers, rows) {
  const lines = [headers.map(sanitizeCsvCell).join(',')];
  for (const r of rows) {
    lines.push(r.map(sanitizeCsvCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

// --- Pure Node OOXML (.xlsx) Reader ---
function columnLettersToIndex(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function indexToColumnLetters(index) {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function extractZipEntries(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  // Locate End of Central Directory (PK\x05\x06) scanning backwards
  const minOffset = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (
      buf[i] === 0x50 &&
      buf[i + 1] === 0x4b &&
      buf[i + 2] === 0x05 &&
      buf[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid .xlsx archive: missing ZIP end-of-central-directory signature');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = new Map();

  let ptr = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error('Invalid .xlsx archive: corrupt central directory header');
    }
    const compressionMethod = buf.readUInt16LE(ptr + 10);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const fileNameLength = buf.readUInt16LE(ptr + 28);
    const extraLength = buf.readUInt16LE(ptr + 30);
    const commentLength = buf.readUInt16LE(ptr + 32);
    const localHeaderOffset = buf.readUInt32LE(ptr + 42);

    const name = buf.toString('utf8', ptr + 46, ptr + 46 + fileNameLength);
    ptr += 46 + fileNameLength + extraLength + commentLength;

    if (name.endsWith('/')) continue;

    // Read local file header to find exact data offset
    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      continue;
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const slice = buf.subarray(dataStart, dataStart + compressedSize);

    if (compressionMethod === 0) {
      entries.set(name, slice);
    } else if (compressionMethod === 8) {
      entries.set(name, zlib.inflateRawSync(slice));
    }
  }
  return entries;
}

function parseSharedStrings(xml) {
  const strings = [];
  if (!xml) return strings;
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
  let siMatch;
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const inner = siMatch[1];
    const parts = [];
    const tRegex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/gi;
    let tMatch;
    while ((tMatch = tRegex.exec(inner)) !== null) {
      parts.push(decodeXml(tMatch[1]));
    }
    strings.push(parts.join(''));
  }
  return strings;
}

function readXlsxBuffer(buffer) {
  const entries = extractZipEntries(buffer);
  const sharedStringsBuf = entries.get('xl/sharedStrings.xml');
  const sharedStrings = sharedStringsBuf ? parseSharedStrings(sharedStringsBuf.toString('utf8')) : [];

  // Find first worksheet path
  let sheetPath = 'xl/worksheets/sheet1.xml';
  if (!entries.has(sheetPath)) {
    for (const key of entries.keys()) {
      if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(key)) {
        sheetPath = key;
        break;
      }
    }
  }

  const sheetBuf = entries.get(sheetPath);
  if (!sheetBuf) {
    throw new Error('Invalid .xlsx archive: no worksheet XML found');
  }

  const sheetXml = sheetBuf.toString('utf8');
  const rows = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
  let rowMatch;

  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const rowInner = rowMatch[1];
    const rowCells = [];
    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/gi;
    let cellMatch;
    let autoColIdx = 0;

    while ((cellMatch = cellRegex.exec(rowInner)) !== null) {
      const attrs = cellMatch[1];
      const cellInner = cellMatch[2];
      const refMatch = attrs.match(/\br\s*=\s*"([A-Z]+)\d+"/i);
      const colIdx = refMatch ? columnLettersToIndex(refMatch[1].toUpperCase()) : autoColIdx;
      autoColIdx = colIdx + 1;

      const typeMatch = attrs.match(/\bt\s*=\s*"([^"]+)"/i);
      const cellType = typeMatch ? typeMatch[1] : '';

      let value = '';
      if (cellType === 'inlineStr') {
        const tMatch = cellInner.match(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/i);
        value = tMatch ? decodeXml(tMatch[1]) : '';
      } else {
        const vMatch = cellInner.match(/<v>([\s\S]*?)<\/v>/i);
        const rawVal = vMatch ? decodeXml(vMatch[1]) : '';
        if (cellType === 's') {
          value = sharedStrings[Number(rawVal)] ?? '';
        } else {
          value = rawVal;
        }
      }

      while (rowCells.length < colIdx) rowCells.push('');
      rowCells[colIdx] = String(value).trim();
    }

    if (rowCells.some((v) => v !== '')) {
      rows.push(rowCells);
    }
  }

  return rows;
}

// --- Pure Node OOXML (.xlsx) Writer ---
function buildZipBuffer(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const rawData = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8');
    const compressedData = zlib.deflateRawSync(rawData);
    const fileCrc = crc32(rawData);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4);         // Version needed
    localHeader.writeUInt16LE(0, 6);          // Flags
    localHeader.writeUInt16LE(8, 8);          // Compression: Deflate
    localHeader.writeUInt16LE(0, 10);         // Mod time
    localHeader.writeUInt16LE(0, 12);         // Mod date
    localHeader.writeUInt32LE(fileCrc, 14);
    localHeader.writeUInt32LE(compressedData.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);         // Extra length

    localParts.push(localHeader, nameBuf, compressedData);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
    centralHeader.writeUInt16LE(20, 4);         // Version made by
    centralHeader.writeUInt16LE(20, 6);         // Version needed
    centralHeader.writeUInt16LE(0, 8);          // Flags
    centralHeader.writeUInt16LE(8, 10);         // Deflate
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(fileCrc, 16);
    centralHeader.writeUInt32LE(compressedData.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);         // Extra
    centralHeader.writeUInt16LE(0, 32);         // Comment
    centralHeader.writeUInt16LE(0, 34);         // Disk
    centralHeader.writeUInt16LE(0, 36);         // Internal attrs
    centralHeader.writeUInt32LE(0, 38);         // External attrs
    centralHeader.writeUInt32LE(offset, 42);    // Local header offset

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressedData.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

function buildXlsxBuffer(sheetName, headers, rows) {
  const safeSheetName = String(sheetName || 'Sheet1').replace(/[\\/*?:[\]]/g, '').slice(0, 31) || 'Sheet1';
  const allRows = [headers, ...rows];

  const sheetRowsXml = allRows
    .map((r, rowIdx) => {
      const rowNum = rowIdx + 1;
      const cellsXml = r
        .map((val, colIdx) => {
          const ref = `${indexToColumnLetters(colIdx)}${rowNum}`;
          if (typeof val === 'number' && Number.isFinite(val)) {
            return `<c r="${ref}"><v>${val}</v></c>`;
          }
          const strVal = String(val ?? '');
          return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(strVal)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rowNum}">${cellsXml}</row>`;
    })
    .join('');

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="${escapeXml(safeSheetName)}" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`;

  const worksheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${sheetRowsXml}</sheetData>
</worksheet>`;

  return buildZipBuffer([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
    { name: 'xl/worksheets/sheet1.xml', data: worksheetXml },
  ]);
}

// --- Vyapar Tabular Report Normalizer (Sales / Purchase / Stock / Receipts CSV & XLSX) ---
function normalizeHeader(h) {
  return String(h || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

function pickField(obj, candidates) {
  for (const key of candidates) {
    if (obj[key] !== undefined && obj[key] !== '') return obj[key];
  }
  return '';
}

function normalizePaymentMode(raw) {
  const s = String(raw || '').trim().toUpperCase();
  if (s.includes('UPI') || s.includes('GPAY') || s.includes('PHONEPE') || s.includes('PAYTM')) return 'UPI';
  if (s.includes('CHEQUE') || s.includes('CHQ')) return 'Cheque';
  if (s.includes('NEFT') || s.includes('RTGS') || s.includes('IMPS')) return 'NEFT';
  if (s.includes('BANK') || s.includes('CARD')) return 'Bank Transfer';
  return 'Cash';
}

function parseVyaparTabularRows(rows, fileNameHint = '') {
  if (!Array.isArray(rows) || rows.length < 2) {
    throw new Error('Spreadsheet must contain a header row and at least one data row');
  }

  // Locate header row (skip Vyapar report banner title lines if present)
  let headerIdx = 0;
  for (let i = 0; i < Math.min(rows.length, 6); i += 1) {
    const joined = rows[i].map(normalizeHeader).join(' ');
    if (
      joined.includes('invoice') ||
      joined.includes('bill_no') ||
      joined.includes('voucher') ||
      joined.includes('item_name') ||
      joined.includes('party_name') ||
      joined.includes('stock_qty') ||
      joined.includes('closing_stock')
    ) {
      headerIdx = i;
      break;
    }
  }

  const headers = rows[headerIdx].map(normalizeHeader);
  const records = [];
  for (let i = headerIdx + 1; i < rows.length; i += 1) {
    const r = rows[i];
    if (!r || !r.some((c) => String(c || '').trim() !== '')) continue;
    const obj = {};
    for (let c = 0; c < headers.length; c += 1) {
      if (headers[c]) obj[headers[c]] = r[c] ?? '';
    }
    records.push(obj);
  }

  const masters = { skus: [], parties: [], suppliers: [] };
  const fileHintUpper = String(fileNameHint || '').toUpperCase();

  // Detect Stock Summary / Item Master report (no invoice number column)
  const hasInvoiceCol = headers.some((h) =>
    ['invoice_no', 'invoice_number', 'bill_no', 'bill_number', 'voucher_no', 'ref_no', 'receipt_no'].includes(h)
  );
  const hasStockCol = headers.some((h) =>
    ['closing_stock', 'stock_qty', 'current_stock', 'available_qty', 'stock_quantity', 'adjustment_qty'].includes(h)
  );

  if (!hasInvoiceCol && hasStockCol) {
    const dateNow = new Date();
    const fy = deriveFinancialYear(dateNow);
    const items = [];
    for (const rec of records) {
      const itemName = pickField(rec, ['item_name', 'product_name', 'name', 'item']);
      if (!itemName) continue;
      const sku = pickField(rec, ['item_code', 'sku', 'code', 'barcode']);
      const hsnCode = pickField(rec, ['hsn', 'hsn_code', 'hsn_sac']);
      const barcode = pickField(rec, ['barcode', 'item_barcode']);
      const qtyRaw = pickField(rec, ['closing_stock', 'stock_qty', 'current_stock', 'available_qty', 'stock_quantity', 'adjustment_qty']);
      const rateRaw = pickField(rec, ['purchase_price', 'sale_price', 'rate', 'unit_price']);

      const targetQty = parseNumber(qtyRaw);
      const rate = Math.abs(parseNumber(rateRaw));

      masters.skus.push({
        entityType: 'SKU',
        vyaparKey: normalizeKey(sku || itemName),
        vyaparName: itemName,
        sku: sku ? normalizeKey(sku) : '',
        hsnCode: hsnCode ? normalizeKey(hsnCode) : '',
        barcode: barcode ? String(barcode).trim() : '',
        openingStock: targetQty,
        openingRate: rate,
      });

      items.push({
        vyaparKey: normalizeKey(sku || itemName),
        itemName,
        sku: sku ? normalizeKey(sku) : '',
        hsnCode: hsnCode ? normalizeKey(hsnCode) : '',
        barcode: barcode ? String(barcode).trim() : '',
        quantity: Math.abs(targetQty),
        targetStockCount: Math.max(0, targetQty),
        isAbsoluteTarget: !headers.includes('adjustment_qty'),
        signedQuantity: targetQty,
        rate,
        discount: 0,
        amount: round2(Math.abs(targetQty) * rate),
      });
    }

    const voucher = {
      voucherType: 'STOCK_ADJUSTMENT',
      invoiceNo: `STOCK-${dateNow.toISOString().slice(0, 10)}`,
      voucherDate: dateNow.toISOString(),
      financialYear: fy,
      party: null,
      items,
      grossAmount: round2(items.reduce((s, it) => s + it.amount, 0)),
      taxAmount: 0,
      discountAmount: 0,
      roundOffAmount: 0,
      netPayable: round2(items.reduce((s, it) => s + it.amount, 0)),
      paidAmount: 0,
      paymentMode: 'Cash',
      narration: `Vyapar Stock Summary (${fileNameHint || 'spreadsheet'})`,
    };
    return { masters, vouchers: items.length > 0 ? [voucher] : [] };
  }

  // Group voucher rows by (voucherType + invoiceNo)
  const voucherMap = new Map();
  let defaultVoucherType = 'SALES';
  if (fileHintUpper.includes('PURCHASE')) defaultVoucherType = 'PURCHASE';
  else if (fileHintUpper.includes('RETURN') || fileHintUpper.includes('CREDIT')) defaultVoucherType = 'SALES_RETURN';
  else if (fileHintUpper.includes('RECEIPT') || fileHintUpper.includes('PAYMENT_IN')) defaultVoucherType = 'RECEIPT';
  else if (fileHintUpper.includes('PAYMENT_OUT')) defaultVoucherType = 'PAYMENT';

  for (let idx = 0; idx < records.length; idx += 1) {
    const rec = records[idx];
    const rawType = pickField(rec, ['transaction_type', 'voucher_type', 'type', 'txn_type']);
    const voucherType = mapVoucherType(rawType) || defaultVoucherType;
    const invoiceNo =
      pickField(rec, ['invoice_no', 'invoice_number', 'bill_no', 'bill_number', 'voucher_no', 'ref_no', 'receipt_no']) ||
      `ROW-${idx + 1}`;
    const rawDate = pickField(rec, ['date', 'invoice_date', 'bill_date', 'voucher_date', 'txn_date']);
    const voucherDate = parseTallyDate(rawDate);
    const financialYear = deriveFinancialYear(voucherDate);

    const partyName = pickField(rec, ['party_name', 'customer_name', 'supplier_name', 'retailer_name', 'party']);
    const partyGstin = normalizeKey(pickField(rec, ['party_gstin', 'gstin', 'gst_no', 'gst_number']));
    const roundOff = round2(parseNumber(pickField(rec, ['round_off', 'roundoff', 'rounding_off'])));
    const totalAmt = round2(Math.abs(parseNumber(pickField(rec, ['total', 'total_amount', 'grand_total', 'net_amount', 'invoice_amount', 'amount']))));
    const paidAmt = round2(Math.abs(parseNumber(pickField(rec, ['received', 'paid', 'paid_amount', 'received_amount']))));
    const taxAmt = round2(Math.abs(parseNumber(pickField(rec, ['tax', 'gst', 'tax_amount', 'gst_amount']))));
    const discountAmt = round2(Math.abs(parseNumber(pickField(rec, ['discount', 'discount_amount']))));
    const paymentMode = normalizePaymentMode(pickField(rec, ['payment_type', 'payment_mode', 'mode']));
    const narration = pickField(rec, ['description', 'narration', 'notes', 'remarks']);

    const groupKey = `${voucherType}|${invoiceNo}|${financialYear}`;
    let voucher = voucherMap.get(groupKey);
    if (!voucher) {
      voucher = {
        voucherType,
        invoiceNo,
        voucherDate: voucherDate.toISOString(),
        financialYear,
        party: partyName
          ? {
              vyaparKey: normalizeKey(partyGstin || partyName),
              vyaparName: partyName,
              gstin: partyGstin,
            }
          : null,
        items: [],
        grossAmount: 0,
        taxAmount: taxAmt,
        discountAmount: discountAmt,
        roundOffAmount: roundOff,
        netPayable: totalAmt,
        paidAmount: voucherType === 'RECEIPT' ? (paidAmt || totalAmt) : paidAmt,
        paymentMode,
        narration,
      };
      voucherMap.set(groupKey, voucher);
    }

    const itemName = pickField(rec, ['item_name', 'product_name', 'item', 'sku_name']);
    if (itemName) {
      const sku = pickField(rec, ['item_code', 'sku', 'product_code', 'code']);
      const hsnCode = pickField(rec, ['hsn', 'hsn_code', 'hsn_sac']);
      const barcode = pickField(rec, ['barcode', 'item_barcode']);
      const quantity = Math.abs(parseNumber(pickField(rec, ['quantity', 'qty', 'billed_qty']))) || 1;
      const rate = Math.abs(parseNumber(pickField(rec, ['unit_price', 'price', 'rate', 'price_unit'])));
      const lineTotal =
        Math.abs(parseNumber(pickField(rec, ['item_amount', 'line_total', 'sub_total', 'subtotal', 'taxable_amount']))) ||
        round2(quantity * rate);

      voucher.items.push({
        vyaparKey: normalizeKey(sku || itemName),
        itemName,
        sku: sku ? normalizeKey(sku) : '',
        hsnCode: hsnCode ? normalizeKey(hsnCode) : '',
        barcode: barcode ? String(barcode).trim() : '',
        quantity,
        signedQuantity: quantity,
        rate: rate || round2(lineTotal / quantity),
        discount: round2(Math.abs(parseNumber(pickField(rec, ['item_discount'])))),
        amount: round2(lineTotal),
      });
    }
  }

  const vouchers = [];
  for (const v of voucherMap.values()) {
    const itemsSum = round2(v.items.reduce((s, it) => s + it.amount, 0));
    if (itemsSum > 0) {
      v.grossAmount = round2(itemsSum + v.taxAmount);
      if (v.netPayable === 0) {
        v.netPayable = round2(v.grossAmount - v.discountAmount + v.roundOffAmount);
      }
    } else {
      v.grossAmount = v.netPayable;
    }
    vouchers.push(v);
  }

  return { masters, vouchers };
}

module.exports = {
  parseCsv,
  buildCsvString,
  readXlsxBuffer,
  buildXlsxBuffer,
  parseVyaparTabularRows,
};
