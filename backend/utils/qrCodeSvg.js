/**
 * Pure-JS ISO/IEC 18004 QR Code Generator (SVG output) + UPI Payment URI Builder.
 * Zero external npm dependencies and zero third-party API calls.
 *
 * Supports Byte mode, Error Correction Level M, Versions 1..10 (up to 213 UTF-8 bytes),
 * which comfortably encodes full Indian UPI payment URIs:
 *   upi://pay?pa=<vpa>&pn=<name>&am=<amount>&cu=INR&tn=<note>&tr=<ref>
 */

// GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeRemainder(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return Array.from(rem);
}

// EC Level M specs for Versions 1..10 (ISO/IEC 18004 Table 9)
// Each entry: { version, totalDataCodewords, ecPerBlock, blocks: [[count, dataCodewords], ...] }
const VERSION_SPECS_M = [
  { version: 1, totalData: 16, ecPerBlock: 10, blocks: [[1, 16]] },
  { version: 2, totalData: 28, ecPerBlock: 16, blocks: [[1, 28]] },
  { version: 3, totalData: 44, ecPerBlock: 26, blocks: [[1, 44]] },
  { version: 4, totalData: 64, ecPerBlock: 18, blocks: [[2, 32]] },
  { version: 5, totalData: 86, ecPerBlock: 24, blocks: [[2, 43]] },
  { version: 6, totalData: 108, ecPerBlock: 16, blocks: [[4, 27]] },
  { version: 7, totalData: 124, ecPerBlock: 18, blocks: [[4, 31]] },
  { version: 8, totalData: 154, ecPerBlock: 22, blocks: [[2, 38], [2, 39]] },
  { version: 9, totalData: 182, ecPerBlock: 22, blocks: [[3, 36], [2, 37]] },
  { version: 10, totalData: 216, ecPerBlock: 26, blocks: [[4, 43], [1, 44]] },
];

// Alignment pattern center positions per version (ISO/IEC 18004 Annex E)
const ALIGNMENT_CENTERS = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
};

// Precomputed BCH(18,6) version info strings for versions 7..10
const VERSION_INFO_BITS = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
};

// Precomputed BCH(15,5) format info strings for EC Level M (indicator 00) & masks 0..7
// Format bits = (ecBits << 3) | mask, BCH remainder, XOR 0x5412
const FORMAT_INFO_M = [
  0x5412, // mask 0
  0x5125, // mask 1
  0x5e7c, // mask 2
  0x5b4b, // mask 3
  0x45f9, // mask 4
  0x40ce, // mask 5
  0x4f97, // mask 6
  0x4aa0, // mask 7
];

function selectVersionSpec(byteLength) {
  for (const spec of VERSION_SPECS_M) {
    const countBits = spec.version <= 9 ? 8 : 16;
    const overheadBits = 4 + countBits; // 4-bit Byte mode indicator + length bits
    const capacityBytes = Math.floor((spec.totalData * 8 - overheadBits) / 8);
    if (byteLength <= capacityBytes) {
      return spec;
    }
  }
  throw new Error(`QR payload length (${byteLength} bytes) exceeds maximum supported capacity (213 bytes).`);
}

function encodeDataCodewords(bytes, spec) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte mode indicator (0100)
  pushBits(0b0100, 4);
  // Character count indicator
  const countBits = spec.version <= 9 ? 8 : 16;
  pushBits(bytes.length, countBits);
  // Payload bytes
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bytes[i], 8);
  }

  const maxBits = spec.totalData * 8;
  // Terminator (up to 4 zero bits)
  const terminatorLen = Math.min(4, maxBits - bits.length);
  pushBits(0, terminatorLen);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) b = (b << 1) | bits[i + j];
    codewords.push(b);
  }

  // Alternating pad bytes 0xEC, 0x11
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (codewords.length < spec.totalData) {
    codewords.push(padBytes[padIdx % 2]);
    padIdx += 1;
  }

  return codewords;
}

function buildFinalBitStream(dataCodewords, spec) {
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;

  for (const [blockCount, dataLen] of spec.blocks) {
    for (let b = 0; b < blockCount; b += 1) {
      const slice = dataCodewords.slice(offset, offset + dataLen);
      offset += dataLen;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeRemainder(slice, spec.ecPerBlock));
    }
  }

  const interleaved = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) interleaved.push(block[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const ec of ecBlocks) {
      interleaved.push(ec[i]);
    }
  }

  const bits = [];
  for (const cw of interleaved) {
    for (let bit = 7; bit >= 0; bit -= 1) {
      bits.push((cw >>> bit) & 1);
    }
  }
  return bits;
}

function createMatrix(size) {
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunction = Array.from({ length: size }, () => new Uint8Array(size));
  return { size, modules, isFunction };
}

function setFunctionModule(grid, r, c, isDark) {
  if (r < 0 || c < 0 || r >= grid.size || c >= grid.size) return;
  grid.modules[r][c] = isDark ? 1 : 0;
  grid.isFunction[r][c] = 1;
}

function drawFinderPattern(grid, topRow, leftCol) {
  for (let dr = -1; dr <= 7; dr += 1) {
    for (let dc = -1; dc <= 7; dc += 1) {
      const r = topRow + dr;
      const c = leftCol + dc;
      if (r < 0 || c < 0 || r >= grid.size || c >= grid.size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const isDark =
        inOuter &&
        (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
      setFunctionModule(grid, r, c, isDark);
    }
  }
}

function drawAlignmentPattern(grid, centerR, centerC) {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setFunctionModule(grid, centerR + dr, centerC + dc, dist !== 1);
    }
  }
}

function drawFunctionPatterns(grid, version) {
  const n = grid.size;
  // Timing patterns
  for (let i = 0; i < n; i += 1) {
    setFunctionModule(grid, 6, i, i % 2 === 0);
    setFunctionModule(grid, i, 6, i % 2 === 0);
  }

  // Three finder patterns
  drawFinderPattern(grid, 0, 0);
  drawFinderPattern(grid, 0, n - 7);
  drawFinderPattern(grid, n - 7, 0);

  // Alignment patterns
  const centers = ALIGNMENT_CENTERS[version] || [];
  for (let i = 0; i < centers.length; i += 1) {
    for (let j = 0; j < centers.length; j += 1) {
      const isCornerOverlap =
        (i === 0 && j === 0) ||
        (i === 0 && j === centers.length - 1) ||
        (i === centers.length - 1 && j === 0);
      if (!isCornerOverlap) {
        drawAlignmentPattern(grid, centers[i], centers[j]);
      }
    }
  }

  // Reserve format info areas (will be written after masking)
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunctionModule(grid, 8, i, false);
      setFunctionModule(grid, i, 8, false);
    }
  }
  for (let i = n - 8; i < n; i += 1) {
    setFunctionModule(grid, 8, i, false);
    setFunctionModule(grid, i, 8, false);
  }

  // Dark module
  setFunctionModule(grid, 4 * version + 9, 8, true);

  // Version info for Version >= 7
  if (version >= 7 && VERSION_INFO_BITS[version] !== undefined) {
    const vBits = VERSION_INFO_BITS[version];
    for (let i = 0; i < 18; i += 1) {
      const bit = Boolean((vBits >>> i) & 1);
      const a = n - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunctionModule(grid, a, b, bit);
      setFunctionModule(grid, b, a, bit);
    }
  }
}

function drawFormatBits(grid, maskIdx) {
  const n = grid.size;
  const bits = FORMAT_INFO_M[maskIdx];

  // Around top-left finder
  for (let i = 0; i <= 5; i += 1) setFunctionModule(grid, 8, i, Boolean((bits >>> (14 - i)) & 1));
  setFunctionModule(grid, 8, 7, Boolean((bits >>> 8) & 1));
  setFunctionModule(grid, 8, 8, Boolean((bits >>> 7) & 1));
  setFunctionModule(grid, 7, 8, Boolean((bits >>> 6) & 1));
  for (let i = 9; i < 15; i += 1) setFunctionModule(grid, 14 - i, 8, Boolean((bits >>> (14 - i)) & 1));

  // Bottom-left & top-right
  for (let i = 0; i < 8; i += 1) setFunctionModule(grid, 8, n - 1 - i, Boolean((bits >>> i) & 1));
  for (let i = 8; i < 15; i += 1) setFunctionModule(grid, n - 15 + i, 8, Boolean((bits >>> i) & 1));
  // Dark module always stays dark
  setFunctionModule(grid, n - 8, 8, true);
}

function placeDataBits(grid, bits) {
  const n = grid.size;
  let bitIdx = 0;
  let upward = true;

  for (let rightCol = n - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5; // Skip vertical timing column
    for (let step = 0; step < n; step += 1) {
      const r = upward ? n - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const c = rightCol - dc;
        if (grid.isFunction[r][c]) continue;
        const bit = bitIdx < bits.length ? bits[bitIdx] : 0;
        grid.modules[r][c] = bit;
        bitIdx += 1;
      }
    }
    upward = !upward;
  }
}

function shouldInvertMask(maskIdx, r, c) {
  switch (maskIdx) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function applyMask(grid, maskIdx) {
  const n = grid.size;
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (!grid.isFunction[r][c] && shouldInvertMask(maskIdx, r, c)) {
        grid.modules[r][c] ^= 1;
      }
    }
  }
}

function scoreMaskPenalty(grid) {
  const n = grid.size;
  const m = grid.modules;
  let penalty = 0;

  // Rule 1: Adjacent modules in row/column of same color (>= 5)
  for (let r = 0; r < n; r += 1) {
    let runColor = m[r][0];
    let runLen = 1;
    for (let c = 1; c < n; c += 1) {
      if (m[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = m[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < n; c += 1) {
    let runColor = m[0][c];
    let runLen = 1;
    for (let r = 1; r < n; r += 1) {
      if (m[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = m[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = m[r][c];
      if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 4: Balance of dark/light modules
  let darkCount = 0;
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      darkCount += m[r][c];
    }
  }
  const total = n * n;
  const pct = (darkCount * 100) / total;
  const deviation = Math.floor(Math.abs(pct - 50) / 5);
  penalty += deviation * 10;

  return penalty;
}

/**
 * Generates an ISO/IEC 18004 QR Code matrix for the given UTF-8 string.
 * @param {string} text
 * @returns {{ version: number, size: number, modules: Uint8Array[] }}
 */
function generateQrMatrix(text) {
  const str = String(text || '');
  if (!str) {
    throw new Error('QR payload cannot be empty.');
  }
  const bytes = Buffer.from(str, 'utf8');
  const spec = selectVersionSpec(bytes.length);
  const dataCodewords = encodeDataCodewords(bytes, spec);
  const bitStream = buildFinalBitStream(dataCodewords, spec);

  const size = spec.version * 4 + 17;
  const grid = createMatrix(size);
  drawFunctionPatterns(grid, spec.version);
  placeDataBits(grid, bitStream);

  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  for (let maskIdx = 0; maskIdx < 8; maskIdx += 1) {
    applyMask(grid, maskIdx);
    drawFormatBits(grid, maskIdx);
    const p = scoreMaskPenalty(grid);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestMask = maskIdx;
    }
    applyMask(grid, maskIdx); // XOR is self-inverse
  }

  applyMask(grid, bestMask);
  drawFormatBits(grid, bestMask);

  return { version: spec.version, size, modules: grid.modules };
}

/**
 * Renders a scannable SVG QR Code string (compact single-path SVG with 4-module quiet zone).
 * @param {string} text
 * @param {{ quietZone?: number, sizePx?: number, darkColor?: string, lightColor?: string }} [options]
 * @returns {string}
 */
function generateQrSvg(text, options = {}) {
  const quietZone = Number.isInteger(options.quietZone) && options.quietZone >= 0 ? options.quietZone : 4;
  const sizePx = Number.isFinite(Number(options.sizePx)) && Number(options.sizePx) > 0 ? Number(options.sizePx) : 180;
  const darkColor = options.darkColor || '#0f172a';
  const lightColor = options.lightColor || '#ffffff';

  const { size, modules } = generateQrMatrix(text);
  const viewBoxSize = size + quietZone * 2;
  const pathParts = [];

  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) {
        pathParts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
      }
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewBoxSize} ${viewBoxSize}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges" role="img" aria-label="UPI Payment QR Code">`,
    `<rect width="${viewBoxSize}" height="${viewBoxSize}" fill="${lightColor}"/>`,
    `<path d="${pathParts.join('')}" fill="${darkColor}"/>`,
    '</svg>',
  ].join('');
}

/**
 * Builds a standards-compliant NPCI UPI Payment URI (`upi://pay?...`).
 * @param {{ upiId: string, payeeName?: string, amount?: number, note?: string, refId?: string }} params
 * @returns {string}
 */
function buildUpiPaymentUri({ upiId, payeeName = 'Noor Marketing', amount = 0, note = '', refId = '' }) {
  const cleanUpi = String(upiId || '').trim();
  if (!cleanUpi) return '';

  const cleanName = String(payeeName || 'Noor Marketing').trim().slice(0, 60);
  const numericAmount = Math.round((Number(amount) || 0) * 100) / 100;
  const params = new URLSearchParams();
  params.set('pa', cleanUpi);
  params.set('pn', cleanName);
  if (numericAmount > 0) {
    params.set('am', numericAmount.toFixed(2));
  }
  params.set('cu', 'INR');
  if (note) {
    params.set('tn', String(note).trim().slice(0, 50));
  }
  if (refId) {
    params.set('tr', String(refId).trim().slice(0, 35));
  }

  return `upi://pay?${params.toString()}`;
}

/**
 * Generates full UPI QR payload (URI + SVG + metadata) when upiId is configured and amount > 0.
 * Returns null cleanly when COMPANY_UPI_ID is not configured.
 */
function generateUpiQrPayload({ upiId, payeeName, amount, note, refId, sizePx = 168 }) {
  const cleanUpi = String(upiId || '').trim();
  const numericAmount = Math.round((Number(amount) || 0) * 100) / 100;
  if (!cleanUpi || numericAmount <= 0) {
    return null;
  }

  const uri = buildUpiPaymentUri({ upiId: cleanUpi, payeeName, amount: numericAmount, note, refId });
  const svg = generateQrSvg(uri, { sizePx });
  return {
    upiId: cleanUpi,
    payeeName: String(payeeName || 'Noor Marketing').trim(),
    amount: numericAmount,
    uri,
    svg,
  };
}

module.exports = {
  generateQrMatrix,
  generateQrSvg,
  buildUpiPaymentUri,
  generateUpiQrPayload,
};
