const WARP_W = 760;
const WARP_H = 980;

/* Master coordinate map in canonical WARP_W x WARP_H space.
 * Represents the inner bubble matrix inside the 4 corner registration markers. */
const MASTER_COORDINATE_MAP = {
  frameLeftRatio: 0.068,
  frameRightRatio: 0.952,
  frameTopRatio: 0.088,
  frameBottomRatio: 0.958,
  columnGapRatio: 0.036,
  questionLabelWidthRatio: 0.145,
  columnHeaderHeightRatio: 0.052,
  bubbleRadiusScale: 0.34,
  minBubbleRadiusPx: 6.5,
  maxBubbleRadiusPx: 14.5
};

let studentAnswers = {};
let mistakeItems = new Set();
let lastDecodedQrRaw = "";

let mediaStream = null;
let capturedWarpedCanvas = null;
let capturedOriginalCanvas = null;
let activeWarpQuad = null;
let multiSheetWarps = [];
let watchTimer = null;
let alignedStreak = 0;
let autoScanDone = false;
let diagnosticEnabled = false;
let lastBubbleDiagnostics = [];

let rawSnapshotCanvas = null;
let manualQuad = null;
let activeDragCorner = null;

const workCanvas = document.createElement("canvas");
const workCtx = workCanvas.getContext("2d", { willReadFrequently: true });

/* ==================== QR KEY AUTO-MATCHING ==================== */
function selectKeyByParsedQr(parsed) {
  const subjSel = document.getElementById("subjectSelect");
  const keySel = document.getElementById("keySelect");

  let matchedKey = null;
  if (parsed.kid) {
    matchedKey = appData.keys.find(k => k.keyId === parsed.kid) || null;
  }
  if (!matchedKey && parsed.subj && parsed.test) {
    matchedKey = appData.keys.find(k => k.subject === parsed.subj && k.testType === parsed.test) || null;
  }

  if (matchedKey) {
    const hasSubj = Array.from(subjSel.options).some(o => o.value === matchedKey.subject);
    if (hasSubj) {
      subjSel.value = matchedKey.subject;
      onSubjectChange();
      const hasTest = Array.from(keySel.options).some(o => o.value === matchedKey.testType);
      if (hasTest) {
        keySel.value = matchedKey.testType;
        onKeyChange();
        document.getElementById("scanStatus").innerText =
          `QR matched key [${matchedKey.keyId}]: ${matchedKey.subject} — ${matchedKey.testType} (${matchedKey.numItems} items).`;
        return true;
      }
    }
  }

  if (parsed.subj && parsed.test) {
    document.getElementById("scanStatus").innerText =
      `QR read "${parsed.subj} — ${parsed.test}" (${parsed.kid || "no ID"}), but no matching key was found yet.`;
  }
  return false;
}

function applyQrKeySelection(rawQrText) {
  if (!rawQrText || rawQrText === lastDecodedQrRaw) return;
  let parsed = null;
  try {
    parsed = JSON.parse(rawQrText);
  } catch (e) {
    return;
  }
  if (!parsed || (!parsed.kid && (!parsed.subj || !parsed.test))) return;

  lastDecodedQrRaw = rawQrText;
  selectKeyByParsedQr(parsed);
}

/* ==================== UI STATE & COUNTERS ==================== */
function getActiveKey() {
  const subj = document.getElementById("subjectSelect").value;
  const testType = document.getElementById("keySelect").value;
  return appData.keys.find(k => k.subject === subj && k.testType === testType) || null;
}

function updateBanner() {
  const keyObj = getActiveKey();
  const banner = document.getElementById("keyBanner");
  if (!keyObj) {
    banner.classList.add("hidden");
    return;
  }
  const sec = document.getElementById("sectionInput").value.trim() || "[Section]";
  banner.innerHTML =
    `<strong>Key [${escapeHtml(keyObj.keyId)}]:</strong> ${escapeHtml(keyObj.subject)} — ${escapeHtml(keyObj.testType)} (${keyObj.numItems} items)<br>` +
    `<strong>Sheet Tab:</strong> ${escapeHtml(keyObj.subject)} - ${escapeHtml(sec)} - ${escapeHtml(keyObj.testType)}`;
  banner.classList.remove("hidden");
}

function renderSubjectDropdown() {
  const sel = document.getElementById("subjectSelect");
  sel.innerHTML = "";
  if (!appData.subjects.length) {
    sel.innerHTML = `<option value="">-- Create Key & Sheet in Tab 2 --</option>`;
    onSubjectChange();
    return;
  }
  appData.subjects.forEach(s => {
    sel.innerHTML += `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`;
  });
  onSubjectChange();
}

function onSubjectChange() {
  const subj = document.getElementById("subjectSelect").value;
  const keySel = document.getElementById("keySelect");
  keySel.innerHTML = "";
  const matching = appData.keys.filter(k => k.subject === subj);
  if (!matching.length) {
    keySel.innerHTML = `<option value="">-- No Answer Key for Subject --</option>`;
    onKeyChange();
    return;
  }
  matching.forEach(k => {
    keySel.innerHTML += `<option value="${escapeHtml(k.testType)}">${escapeHtml(k.testType)} (${k.numItems} items)</option>`;
  });
  onKeyChange();
}

function updateScanSummaryCounts() {
  const keyObj = getActiveKey();
  const total = keyObj ? Number(keyObj.numItems) || 0 : 0;
  let detected = 0;
  let multi = 0;

  for (let q = 1; q <= total; q++) {
    if (mistakeItems.has(q)) multi++;
    else if (studentAnswers[q]) detected++;
  }
  const unanswered = Math.max(0, total - detected - multi);

  const detEl = document.getElementById("detectedCountSpan");
  const unansEl = document.getElementById("unansweredCountSpan");
  const multiEl = document.getElementById("multiCountSpan");
  if (detEl) detEl.innerText = detected;
  if (unansEl) unansEl.innerText = unanswered;
  if (multiEl) multiEl.innerText = multi;
}

function onKeyChange() {
  updateBanner();
  const keyObj = getActiveKey();
  studentAnswers = {};
  mistakeItems.clear();
  const list = document.getElementById("bubbleList");
  list.innerHTML = "";
  const total = keyObj ? Number(keyObj.numItems) || 0 : 0;
  document.getElementById("itemCountLabel").innerText = total;

  for (let q = 1; q <= total; q++) {
    const bubbles = CHOICES.map(ch =>
      `<span class="bubble" id="b_q${q}_${ch}" onclick="toggleBubble(${q}, '${ch}')">${ch}</span>`
    ).join("");
    list.innerHTML += `
      <div class="item-row" id="row_q${q}">
        <div class="item-left">
          <span class="q-label">${q}.</span>
          ${bubbles}
          <span class="mistake-tag hidden" id="tag_q${q}">MISTAKE (2+ marks)</span>
        </div>
        <input type="text" inputmode="numeric" maxlength="1" class="num-input" id="n_q${q}" placeholder="1-5" oninput="onNumInput(${q}, this)">
      </div>`;
  }

  updateScanSummaryCounts();
  if (capturedWarpedCanvas) rescanCapturedImage();
}

function setRowState(q, shadedLetters, isMistake) {
  const rowEl = document.getElementById(`row_q${q}`);
  const tagEl = document.getElementById(`tag_q${q}`);
  const inp = document.getElementById(`n_q${q}`);

  CHOICES.forEach(c => {
    const el = document.getElementById(`b_q${q}_${c}`);
    if (!el) return;
    el.classList.remove("shaded", "mistake-bubble");
    if (shadedLetters.includes(c)) {
      el.classList.add(isMistake ? "mistake-bubble" : "shaded");
    }
  });

  if (isMistake) {
    mistakeItems.add(q);
    delete studentAnswers[q];
    if (rowEl) rowEl.classList.add("multi-mistake");
    if (tagEl) tagEl.classList.remove("hidden");
    if (inp) inp.value = "ERR";
  } else {
    mistakeItems.delete(q);
    if (rowEl) rowEl.classList.remove("multi-mistake");
    if (tagEl) tagEl.classList.add("hidden");
    if (shadedLetters.length === 1) {
      studentAnswers[q] = shadedLetters[0];
      if (inp) inp.value = LETTER_TO_NUM[shadedLetters[0]] || "";
    } else {
      delete studentAnswers[q];
      if (inp) inp.value = "";
    }
  }
  updateScanSummaryCounts();
}

function clearRow(q) { setRowState(q, [], false); }
function setAnswer(q, letter) { setRowState(q, [letter], false); }

function toggleBubble(q, letter) {
  const currentShaded = CHOICES.filter(c => {
    const el = document.getElementById(`b_q${q}_${c}`);
    return el && (el.classList.contains("shaded") || el.classList.contains("mistake-bubble"));
  });
  const nextShaded = currentShaded.includes(letter)
    ? currentShaded.filter(c => c !== letter)
    : [...currentShaded, letter];
  setRowState(q, nextShaded, nextShaded.length > 1);
}

function onNumInput(q, inp) {
  const val = inp.value.trim().toUpperCase();
  if (!val || val === "ERR") return clearRow(q);
  if (NUM_TO_LETTER[val]) setAnswer(q, NUM_TO_LETTER[val]);
  else { inp.value = ""; clearRow(q); }
}

function clearAllAnswers() {
  studentAnswers = {};
  mistakeItems.clear();
  const keyObj = getActiveKey();
  const total = keyObj ? Number(keyObj.numItems) || 0 : 0;
  for (let q = 1; q <= total; q++) clearRow(q);
  updateScanSummaryCounts();
}

/* ==================== 1. FOUR-CORNER REGISTRATION & VALIDATION ==================== */
function buildLumaBuffer(imgData, w, h) {
  const luma = new Float32Array(w * h);
  let sum = 0;
  for (let i = 0, p = 0; i < imgData.length; i += 4, p++) {
    const v = 0.299 * imgData[i] + 0.587 * imgData[i + 1] + 0.114 * imgData[i + 2];
    luma[p] = v;
    sum += v;
  }
  return { luma, avgLuma: sum / (w * h) };
}

function findCornerCandidatesInRegion(luma, w, h, rx0, ry0, rx1, ry1, avgLuma) {
  const darkCutoff = Math.max(42, Math.min(135, avgLuma * 0.56));
  const visited = new Uint8Array(w * h);
  const regArea = Math.max(100, (rx1 - rx0) * (ry1 - ry0));
  const minArea = Math.max(20, Math.round(regArea * 0.00016));
  const maxArea = Math.max(minArea + 60, Math.round(regArea * 0.022));
  const candidates = [];

  for (let y0 = Math.max(2, ry0); y0 < Math.min(h - 2, ry1); y0++) {
    for (let x0 = Math.max(2, rx0); x0 < Math.min(w - 2, rx1); x0++) {
      const start = y0 * w + x0;
      if (visited[start] || luma[start] >= darkCutoff) continue;

      const queue = [start];
      visited[start] = 1;
      let head = 0;
      let area = 0, sumX = 0, sumY = 0;
      let minX = w, maxX = 0, minY = h, maxY = 0;

      while (head < queue.length) {
        const curr = queue[head++];
        const x = curr % w;
        const y = (curr - x) / w;
        area++;
        sumX += x;
        sumY += y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;

        if (area > maxArea) break;

        if (x > rx0 && !visited[curr - 1] && luma[curr - 1] < darkCutoff) { visited[curr - 1] = 1; queue.push(curr - 1); }
        if (x + 1 < rx1 && !visited[curr + 1] && luma[curr + 1] < darkCutoff) { visited[curr + 1] = 1; queue.push(curr + 1); }
        if (y > ry0 && !visited[curr - w] && luma[curr - w] < darkCutoff) { visited[curr - w] = 1; queue.push(curr - w); }
        if (y + 1 < ry1 && !visited[curr + w] && luma[curr + w] < darkCutoff) { visited[curr + w] = 1; queue.push(curr + w); }
      }

      if (area < minArea || area > maxArea) continue;
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const aspect = bw / bh;
      const fill = area / (bw * bh);

      /* Solid registration square check (rejects thin lines, text, and sparse QR patterns) */
      if (aspect >= 0.62 && aspect <= 1.58 && fill >= 0.65) {
        const pad = Math.max(3, Math.round(Math.max(bw, bh) * 0.45));
        let ringSum = 0, ringCount = 0;
        for (let ry = Math.max(0, minY - pad); ry <= Math.min(h - 1, maxY + pad); ry += 2) {
          for (let rx = Math.max(0, minX - pad); rx <= Math.min(w - 1, maxX + pad); rx += 2) {
            if (rx >= minX - 1 && rx <= maxX + 1 && ry >= minY - 1 && ry <= maxY + 1) continue;
            ringSum += luma[ry * w + rx];
            ringCount++;
          }
        }
        const ringLuma = ringCount ? ringSum / ringCount : 0;
        if (ringLuma > darkCutoff + 20) {
          candidates.push({
            x: sumX / area,
            y: sumY / area,
            area,
            size: (bw + bh) / 2
          });
        }
      }
    }
  }

  return candidates;
}

function isValidConvexQuad(tl, tr, br, bl, minW, minH) {
  const pts = [tl, tr, br, bl];
  for (const p of pts) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
  }

  /* Consistent non-zero cross-product signs around the perimeter (convexity + no self-intersection) */
  const cross = (a, b, c) => (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
  const c0 = cross(tl, tr, br);
  const c1 = cross(tr, br, bl);
  const c2 = cross(br, bl, tl);
  const c3 = cross(bl, tl, tr);
  const signs = [c0, c1, c2, c3].map(v => Math.sign(v));
  if (signs.some(s => s === 0)) return false;
  const allPos = signs.every(s => s > 0);
  const allNeg = signs.every(s => s < 0);
  if (!allPos && !allNeg) return false;

  const topW = Math.hypot(tr.x - tl.x, tr.y - tl.y);
  const botW = Math.hypot(br.x - bl.x, br.y - bl.y);
  const leftH = Math.hypot(bl.x - tl.x, bl.y - tl.y);
  const rightH = Math.hypot(br.x - tr.x, br.y - tr.y);
  const diag1 = Math.hypot(br.x - tl.x, br.y - tl.y);
  const diag2 = Math.hypot(tr.x - bl.x, tr.y - bl.y);

  const avgW = (topW + botW) / 2;
  const avgH = (leftH + rightH) / 2;
  if (avgW < minW || avgH < minH) return false;
  if (diag1 < minW * 0.8 || diag2 < minW * 0.8) return false;

  const wRatio = Math.min(topW, botW) / Math.max(topW, botW);
  const hRatio = Math.min(leftH, rightH) / Math.max(leftH, rightH);
  const aspect = avgW / avgH;

  return wRatio >= 0.65 && hRatio >= 0.65 && aspect >= 0.42 && aspect <= 1.45;
}

function orderCornersClockwiseFromTopLeft(pts) {
  /* Sort into [TL, TR, BR, BL] using centroid angle & diagonal sums */
  const cx = pts.reduce((acc, p) => acc + p.x, 0) / pts.length;
  const cy = pts.reduce((acc, p) => acc + p.y, 0) / pts.length;

  const sorted = [...pts].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  /* Clockwise from top-left: start at point with smallest (x + y) */
  let startIdx = 0;
  let bestSum = Infinity;
  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i].x + sorted[i].y;
    if (s < bestSum) {
      bestSum = s;
      startIdx = i;
    }
  }
  const ordered = [];
  for (let i = 0; i < 4; i++) {
    ordered.push(sorted[(startIdx + i) % 4]);
  }
  return {
    tl: { x: ordered[0].x, y: ordered[0].y },
    tr: { x: ordered[1].x, y: ordered[1].y },
    br: { x: ordered[2].x, y: ordered[2].y },
    bl: { x: ordered[3].x, y: ordered[3].y }
  };
}

function assembleQuadFromCandidates(candidates, minW, minH, allowThreeCorners = true) {
  if (!candidates || candidates.length < (allowThreeCorners ? 3 : 4)) return null;

  let bestQuad = null;
  let bestScore = -1;

  for (let i = 0; i < candidates.length; i++) {
    const refSize = candidates[i].size;
    const group = candidates.filter(c => Math.abs(c.size - refSize) <= refSize * 0.55);
    if (group.length < (allowThreeCorners ? 3 : 4)) continue;

    let tl = null, tr = null, bl = null, br = null;
    let minSum = Infinity, maxSum = -Infinity, minDiff = Infinity, maxDiff = -Infinity;

    group.forEach(pt => {
      const s = pt.x + pt.y;
      const d = pt.x - pt.y;
      if (s < minSum) { minSum = s; tl = pt; }
      if (s > maxSum) { maxSum = s; br = pt; }
      if (d > maxDiff) { maxDiff = d; tr = pt; }
      if (d < minDiff) { minDiff = d; bl = pt; }
    });

    const unique = new Set([tl, tr, bl, br].filter(Boolean));
    if (unique.size < (allowThreeCorners ? 3 : 4)) continue;

    let inferredCount = 0;
    if (unique.size === 3 && allowThreeCorners) {
      inferredCount = 1;
      if (!tl || tl === tr || tl === bl) {
        tl = { x: tr.x + bl.x - br.x, y: tr.y + bl.y - br.y, size: refSize };
      } else if (!tr || tr === tl || tr === br) {
        tr = { x: tl.x + br.x - bl.x, y: tl.y + br.y - bl.y, size: refSize };
      } else if (!bl || bl === tl || bl === br) {
        bl = { x: tl.x + br.x - tr.x, y: tl.y + br.y - tr.y, size: refSize };
      } else if (!br || br === tr || br === bl) {
        br = { x: tr.x + bl.x - tl.x, y: tr.y + bl.y - tl.y, size: refSize };
      }
    }

    const ordered = orderCornersClockwiseFromTopLeft([tl, tr, br, bl]);
    if (!isValidConvexQuad(ordered.tl, ordered.tr, ordered.br, ordered.bl, minW, minH)) {
      continue;
    }

    const area = Math.hypot(ordered.tr.x - ordered.tl.x, ordered.tr.y - ordered.tl.y) *
                 Math.hypot(ordered.bl.x - ordered.tl.x, ordered.bl.y - ordered.tl.y);
    const score = area * (inferredCount === 0 ? 1.25 : 0.8);
    if (score > bestScore) {
      bestScore = score;
      bestQuad = {
        ...ordered,
        inferredCount,
        valid: true
      };
    }
  }

  return bestQuad;
}

function findSheetQuadAnywhere(imgData, w, h) {
  const { luma, avgLuma } = buildLumaBuffer(imgData, w, h);
  const candidates = findCornerCandidatesInRegion(luma, w, h, 2, 2, w - 2, h - 2, avgLuma);
  return assembleQuadFromCandidates(candidates, w * 0.20, h * 0.22, true);
}

function findFourUpSheetQuads(imgData, w, h) {
  const { luma, avgLuma } = buildLumaBuffer(imgData, w, h);
  const allCandidates = findCornerCandidatesInRegion(luma, w, h, 2, 2, w - 2, h - 2, avgLuma);
  if (allCandidates.length < 12) return [];

  const midX = w * 0.5;
  const midY = h * 0.5;
  const quadrants = [
    { name: "TL", x0: 0, y0: 0, x1: midX + w * 0.08, y1: midY + h * 0.08 },
    { name: "TR", x0: midX - w * 0.08, y0: 0, x1: w, y1: midY + h * 0.08 },
    { name: "BL", x0: 0, y0: midY - h * 0.08, x1: midX + w * 0.08, y1: h },
    { name: "BR", x0: midX - w * 0.08, y0: midY - h * 0.08, x1: w, y1: h }
  ];

  const found = [];
  for (const q of quadrants) {
    const qCand = allCandidates.filter(c => c.x >= q.x0 && c.x <= q.x1 && c.y >= q.y0 && c.y <= q.y1);
    const quad = assembleQuadFromCandidates(qCand, w * 0.14, h * 0.15, true);
    if (quad) found.push({ slot: q.name, quad });
  }

  return found.length >= 3 ? found : [];
}

function decodeQrWithLocation(canvasEl) {
  if (typeof jsQR !== "function") return null;
  const w = canvasEl.width;
  const h = canvasEl.height;
  const ctx = canvasEl.getContext("2d", { willReadFrequently: true });
  const frame = ctx.getImageData(0, 0, w, h);
  const code = jsQR(frame.data, w, h, { inversionAttempts: "attemptBoth" });
  if (!code || !code.data) return null;

  const loc = code.location;
  const cx = (loc.topLeftCorner.x + loc.topRightCorner.x + loc.bottomRightCorner.x + loc.bottomLeftCorner.x) / 4;
  const cy = (loc.topLeftCorner.y + loc.topRightCorner.y + loc.bottomRightCorner.y + loc.bottomLeftCorner.y) / 4;
  return { data: code.data, center: { x: cx, y: cy } };
}

function orientQuadUsingQr(quad, qrCenter) {
  if (!quad || !qrCenter) return quad;
  const corners = [
    { key: "tl", d: Math.hypot(quad.tl.x - qrCenter.x, quad.tl.y - qrCenter.y) },
    { key: "tr", d: Math.hypot(quad.tr.x - qrCenter.x, quad.tr.y - qrCenter.y) },
    { key: "br", d: Math.hypot(quad.br.x - qrCenter.x, quad.br.y - qrCenter.y) },
    { key: "bl", d: Math.hypot(quad.bl.x - qrCenter.x, quad.bl.y - qrCenter.y) }
  ];
  corners.sort((a, b) => a.d - b.d);
  const nearest = corners[0].key;

  let rotated = null;
  if (nearest === "tr") rotated = { tl: quad.tl, tr: quad.tr, br: quad.br, bl: quad.bl };
  else if (nearest === "br") rotated = { tl: quad.tr, tr: quad.br, br: quad.bl, bl: quad.tl };
  else if (nearest === "bl") rotated = { tl: quad.br, tr: quad.bl, br: quad.tl, bl: quad.tr };
  else if (nearest === "tl") rotated = { tl: quad.bl, tr: quad.tl, br: quad.tr, bl: quad.br };

  if (rotated && isValidConvexQuad(rotated.tl, rotated.tr, rotated.br, rotated.bl, 10, 10)) {
    return { ...quad, ...rotated };
  }
  return quad;
}

/* ==================== FOUR-POINT PERSPECTIVE HOMOGRAPHY ==================== */
function computeHomographyFromCanonical(dstW, dstH, quad) {
  const src = [[0, 0], [dstW, 0], [dstW, dstH], [0, dstH]];
  const dst = [
    [quad.tl.x, quad.tl.y],
    [quad.tr.x, quad.tr.y],
    [quad.br.x, quad.br.y],
    [quad.bl.x, quad.bl.y]
  ];

  const A = [];
  const B = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = src[i];
    const [x, y] = dst[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    B.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
    B.push(y);
  }

  const n = 8;
  for (let i = 0; i < n; i++) {
    let maxRow = i;
    for (let k = i + 1; k < n; k++) {
      if (Math.abs(A[k][i]) > Math.abs(A[maxRow][i])) maxRow = k;
    }
    [A[i], A[maxRow]] = [A[maxRow], A[i]];
    [B[i], B[maxRow]] = [B[maxRow], B[i]];

    const pivot = A[i][i] || 1e-10;
    for (let j = i; j < n; j++) A[i][j] /= pivot;
    B[i] /= pivot;

    for (let k = 0; k < n; k++) {
      if (k === i) continue;
      const factor = A[k][i];
      for (let j = i; j < n; j++) A[k][j] -= factor * A[i][j];
      B[k] -= factor * B[i];
    }
  }

  return [B[0], B[1], B[2], B[3], B[4], B[5], B[6], B[7], 1];
}

function warpQuadToCanonicalCanvas(sourceCanvas, quad) {
  const srcW = sourceCanvas.width;
  const srcH = sourceCanvas.height;
  const srcCtx = sourceCanvas.getContext("2d", { willReadFrequently: true });
  const srcImg = srcCtx.getImageData(0, 0, srcW, srcH).data;

  const outCanvas = document.createElement("canvas");
  outCanvas.width = WARP_W;
  outCanvas.height = WARP_H;
  const outCtx = outCanvas.getContext("2d");
  const outImg = outCtx.createImageData(WARP_W, WARP_H);
  const outData = outImg.data;

  const H = computeHomographyFromCanonical(WARP_W, WARP_H, quad);
  const h0 = H[0], h1 = H[1], h2 = H[2];
  const h3 = H[3], h4 = H[4], h5 = H[5];
  const h6 = H[6], h7 = H[7];

  for (let v = 0; v < WARP_H; v++) {
    const rowBase = v * WARP_W * 4;
    const numXBase = h1 * v + h2;
    const numYBase = h4 * v + h5;
    const denBase = h7 * v + 1;

    for (let u = 0; u < WARP_W; u++) {
      const den = h6 * u + denBase;
      const sx = (h0 * u + numXBase) / den;
      const sy = (h3 * u + numYBase) / den;

      const ix = sx | 0;
      const iy = sy | 0;
      const dstIdx = rowBase + u * 4;

      if (ix >= 0 && ix < srcW - 1 && iy >= 0 && iy < srcH - 1) {
        const fx = sx - ix;
        const fy = sy - iy;
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;

        const p00 = (iy * srcW + ix) * 4;
        const p10 = p00 + 4;
        const p01 = p00 + srcW * 4;
        const p11 = p01 + 4;

        outData[dstIdx] = srcImg[p00] * w00 + srcImg[p10] * w10 + srcImg[p01] * w01 + srcImg[p11] * w11;
        outData[dstIdx + 1] = srcImg[p00 + 1] * w00 + srcImg[p10 + 1] * w10 + srcImg[p01 + 1] * w01 + srcImg[p11 + 1] * w11;
        outData[dstIdx + 2] = srcImg[p00 + 2] * w00 + srcImg[p10 + 2] * w10 + srcImg[p01 + 2] * w01 + srcImg[p11 + 2] * w11;
        outData[dstIdx + 3] = 255;
      } else {
        outData[dstIdx] = 255;
        outData[dstIdx + 1] = 255;
        outData[dstIdx + 2] = 255;
        outData[dstIdx + 3] = 255;
      }
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  return outCanvas;
}

/* ==================== CAMERA STREAM & AUTO ALIGNMENT ==================== */
async function startCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return alert("Camera access is not supported in this browser context.");
  }
  try {
    stopCamera();
    mediaStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1600 },
        height: { ideal: 1200 }
      },
      audio: false
    });
    const video = document.getElementById("cameraVideo");
    video.srcObject = mediaStream;
    await video.play();

    autoScanDone = false;
    alignedStreak = 0;
    lastDecodedQrRaw = "";
    hideManualFallback();
    document.getElementById("manualSnapBtn").disabled = false;
    document.getElementById("rearmAutoBtn").disabled = false;
    document.getElementById("stopCamBtn").disabled = false;
    document.getElementById("autoBadge").innerText = "Scanning frame for 4 corner markers + QR...";
    document.getElementById("scanStatus").innerText =
      "Perspective auto-scanner active: supports single sheets and 4-up sheets at any tilt or angle.";

    watchTimer = setInterval(checkCornersAndAutoScan, 180);
  } catch (err) {
    alert("Unable to open camera: " + err.message + ". Check browser camera permissions and HTTPS.");
  }
}

function rearmAutoScan() {
  autoScanDone = false;
  alignedStreak = 0;
  lastDecodedQrRaw = "";
  multiSheetWarps = [];
  hideManualFallback();
  clearLiveOverlay();
  document.getElementById("autoBadge").innerText = "Scanning frame for 4 corner markers + QR...";
}

function stopCamera() {
  if (watchTimer) { clearInterval(watchTimer); watchTimer = null; }
  if (mediaStream) { mediaStream.getTracks().forEach(t => t.stop()); mediaStream = null; }
  alignedStreak = 0;
  clearLiveOverlay();
  document.getElementById("manualSnapBtn").disabled = true;
  document.getElementById("rearmAutoBtn").disabled = true;
  document.getElementById("stopCamBtn").disabled = true;
  document.getElementById("autoBadge").innerText = "Camera stopped";
}

function clearLiveOverlay() {
  const oc = document.getElementById("liveOverlayCanvas");
  if (!oc) return;
  oc.getContext("2d").clearRect(0, 0, oc.width, oc.height);
}

function drawLiveDetectionOverlay(quad, locked) {
  const oc = document.getElementById("liveOverlayCanvas");
  const video = document.getElementById("cameraVideo");
  if (!oc || !video.videoWidth) return;

  const rect = video.getBoundingClientRect();
  oc.width = Math.max(1, Math.round(rect.width));
  oc.height = Math.max(1, Math.round(rect.height));
  const ctx = oc.getContext("2d");
  ctx.clearRect(0, 0, oc.width, oc.height);
  if (!quad) return;

  const videoAspect = video.videoWidth / video.videoHeight;
  const boxAspect = oc.width / oc.height;
  let renderW, renderH, offsetX, offsetY;
  if (videoAspect > boxAspect) {
    renderH = oc.height;
    renderW = renderH * videoAspect;
    offsetX = (oc.width - renderW) / 2;
    offsetY = 0;
  } else {
    renderW = oc.width;
    renderH = renderW / videoAspect;
    offsetX = 0;
    offsetY = (oc.height - renderH) / 2;
  }

  const mapPt = (pt) => ({
    x: (pt.x / workCanvas.width) * renderW + offsetX,
    y: (pt.y / workCanvas.height) * renderH + offsetY
  });

  const tl = mapPt(quad.tl);
  const tr = mapPt(quad.tr);
  const br = mapPt(quad.br);
  const bl = mapPt(quad.bl);

  ctx.strokeStyle = locked ? "#22c55e" : "#38bdf8";
  ctx.lineWidth = locked ? 3.5 : 2.5;
  ctx.fillStyle = locked ? "rgba(34, 197, 94, 0.14)" : "rgba(56, 189, 248, 0.10)";
  ctx.beginPath();
  ctx.moveTo(tl.x, tl.y);
  ctx.lineTo(tr.x, tr.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(bl.x, bl.y);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  [tl, tr, br, bl].forEach(pt => {
    ctx.fillStyle = locked ? "#16a34a" : "#0284c7";
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2;
    ctx.stroke();
  });
}

function checkCornersAndAutoScan() {
  if (autoScanDone || !mediaStream) return;
  const video = document.getElementById("cameraVideo");
  if (!video.videoWidth || !video.videoHeight) return;

  workCanvas.width = 768;
  workCanvas.height = Math.round(768 * (video.videoHeight / video.videoWidth));
  workCtx.drawImage(video, 0, 0, workCanvas.width, workCanvas.height);

  const qrHit = decodeQrWithLocation(workCanvas);
  if (qrHit && qrHit.data) applyQrKeySelection(qrHit.data);

  const imgData = workCtx.getImageData(0, 0, workCanvas.width, workCanvas.height).data;
  const fourUpQuads = findFourUpSheetQuads(imgData, workCanvas.width, workCanvas.height);
  let quad = findSheetQuadAnywhere(imgData, workCanvas.width, workCanvas.height);
  if (quad && qrHit && qrHit.center) {
    quad = orientQuadUsingQr(quad, qrHit.center);
  }

  const badge = document.getElementById("autoBadge");
  const keyObj = getActiveKey();

  if (fourUpQuads.length >= 3 && keyObj) {
    alignedStreak++;
    drawLiveDetectionOverlay(fourUpQuads[0].quad, alignedStreak >= 2);
    badge.innerText = `4-Up (${fourUpQuads.length} sheets) locked (${alignedStreak}/3)...`;
    if (alignedStreak >= 3) {
      autoScanDone = true;
      badge.innerText = "Warping & grading...";
      captureAndWarpFrame(video, quad, fourUpQuads);
    }
  } else if (quad && keyObj) {
    alignedStreak++;
    drawLiveDetectionOverlay(quad, alignedStreak >= 2);
    badge.innerText = `4 corners locked (${alignedStreak}/3) — holding steady...`;

    if (alignedStreak >= 3) {
      autoScanDone = true;
      badge.innerText = "Perspective-warping & grading...";
      captureAndWarpFrame(video, quad, []);
    }
  } else if (quad && !keyObj) {
    alignedStreak = 0;
    drawLiveDetectionOverlay(quad, false);
    badge.innerText = "4 corners found — select or scan QR for Subject & Key";
  } else {
    alignedStreak = 0;
    drawLiveDetectionOverlay(null, false);
    badge.innerText = qrHit
      ? "QR detected — bring all 4 black corner squares into view"
      : "Keep all 4 black corner squares in view (or tap Capture & Auto-Find)";
  }
}

function captureAndWarpFrame(video, detectedWorkQuad, fourUpQuads = []) {
  const snap = document.createElement("canvas");
  snap.width = Math.min(1440, video.videoWidth);
  snap.height = Math.round(snap.width * (video.videoHeight / video.videoWidth));
  snap.getContext("2d").drawImage(video, 0, 0, snap.width, snap.height);

  const scale = snap.width / workCanvas.width;
  const scaledQuad = detectedWorkQuad ? {
    tl: { x: detectedWorkQuad.tl.x * scale, y: detectedWorkQuad.tl.y * scale },
    tr: { x: detectedWorkQuad.tr.x * scale, y: detectedWorkQuad.tr.y * scale },
    bl: { x: detectedWorkQuad.bl.x * scale, y: detectedWorkQuad.bl.y * scale },
    br: { x: detectedWorkQuad.br.x * scale, y: detectedWorkQuad.br.y * scale }
  } : null;

  rawSnapshotCanvas = snap;
  capturedOriginalCanvas = snap;
  manualQuad = scaledQuad;
  activeWarpQuad = scaledQuad;
  multiSheetWarps = [];

  if (fourUpQuads && fourUpQuads.length >= 3) {
    multiSheetWarps = fourUpQuads.map(entry => ({
      slot: entry.slot,
      quad: {
        tl: { x: entry.quad.tl.x * scale, y: entry.quad.tl.y * scale },
        tr: { x: entry.quad.tr.x * scale, y: entry.quad.tr.y * scale },
        bl: { x: entry.quad.bl.x * scale, y: entry.quad.bl.y * scale },
        br: { x: entry.quad.br.x * scale, y: entry.quad.br.y * scale }
      },
      canvas: warpQuadToCanonicalCanvas(snap, {
        tl: { x: entry.quad.tl.x * scale, y: entry.quad.tl.y * scale },
        tr: { x: entry.quad.tr.x * scale, y: entry.quad.tr.y * scale },
        bl: { x: entry.quad.bl.x * scale, y: entry.quad.bl.y * scale },
        br: { x: entry.quad.br.x * scale, y: entry.quad.br.y * scale }
      })
    }));
  }

  const primaryCanvas = multiSheetWarps.length
    ? multiSheetWarps[0].canvas
    : warpQuadToCanonicalCanvas(snap, scaledQuad);

  if (multiSheetWarps.length) {
    activeWarpQuad = multiSheetWarps[0].quad;
  }

  capturedWarpedCanvas = primaryCanvas;
  rescanCapturedImage();
  document.getElementById("autoBadge").innerText = multiSheetWarps.length
    ? `Scanned 4-Up (${multiSheetWarps.length} sheets)! Tap 'Scan Another Sheet' next.`
    : "Scanned! Tap 'Scan Another Sheet' for next paper";
}

/* ==================== MANUAL / GUIDED FALLBACK CAPTURE ==================== */
function captureManualFallback() {
  const video = document.getElementById("cameraVideo");
  if (!video || !video.videoWidth) return;

  autoScanDone = true;
  const snap = document.createElement("canvas");
  snap.width = Math.min(1440, video.videoWidth);
  snap.height = Math.round(snap.width * (video.videoHeight / video.videoWidth));
  const sCtx = snap.getContext("2d", { willReadFrequently: true });
  sCtx.drawImage(video, 0, 0, snap.width, snap.height);

  rawSnapshotCanvas = snap;
  capturedOriginalCanvas = snap;

  const qrHit = decodeQrWithLocation(snap);
  if (qrHit && qrHit.data) applyQrKeySelection(qrHit.data);

  const imgData = sCtx.getImageData(0, 0, snap.width, snap.height).data;
  const fourUpQuads = findFourUpSheetQuads(imgData, snap.width, snap.height);
  if (fourUpQuads.length >= 3) {
    multiSheetWarps = fourUpQuads.map(entry => ({
      slot: entry.slot,
      quad: entry.quad,
      canvas: warpQuadToCanonicalCanvas(snap, entry.quad)
    }));
  } else {
    multiSheetWarps = [];
  }

  let detected = findSheetQuadAnywhere(imgData, snap.width, snap.height);
  if (detected && qrHit && qrHit.center) {
    detected = orientQuadUsingQr(detected, qrHit.center);
  }

  manualQuad = detected
    ? { tl: detected.tl, tr: detected.tr, br: detected.br, bl: detected.bl }
    : {
        tl: { x: snap.width * 0.10, y: snap.height * 0.12 },
        tr: { x: snap.width * 0.90, y: snap.height * 0.12 },
        br: { x: snap.width * 0.90, y: snap.height * 0.88 },
        bl: { x: snap.width * 0.10, y: snap.height * 0.88 }
      };

  showManualFallbackEditor();
  applyManualQuadWarp();

  if (!detected) {
    document.getElementById("scanStatus").innerText =
      "Alignment warning: automatic 4-corner detection was uncertain. Drag the 4 corner markers onto the black squares and tap Re-Warp & Grade.";
  }
  document.getElementById("autoBadge").innerText = detected
    ? "Captured & auto-warped! Adjust corners below if needed."
    : "Alignment warning — drag the 4 corner circles onto the black squares.";
}

function showManualFallbackEditor() {
  document.getElementById("manualFallbackSection").classList.remove("hidden");
  renderManualQuadCanvas();
}

function hideManualFallback() {
  document.getElementById("manualFallbackSection").classList.add("hidden");
}

function renderManualQuadCanvas() {
  const mc = document.getElementById("manualQuadCanvas");
  if (!mc || !rawSnapshotCanvas || !manualQuad) return;
  mc.width = rawSnapshotCanvas.width;
  mc.height = rawSnapshotCanvas.height;
  const ctx = mc.getContext("2d");
  ctx.drawImage(rawSnapshotCanvas, 0, 0);

  const { tl, tr, br, bl } = manualQuad;
  const valid = isValidConvexQuad(tl, tr, br, bl, 10, 10);

  ctx.strokeStyle = valid ? "#22c55e" : "#ef4444";
  ctx.lineWidth = Math.max(3, mc.width * 0.004);
  ctx.fillStyle = valid ? "rgba(34, 197, 94, 0.12)" : "rgba(239, 68, 68, 0.14)";
  ctx.beginPath();
  ctx.moveTo(tl.x, tl.y);
  ctx.lineTo(tr.x, tr.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(bl.x, bl.y);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  const radius = Math.max(18, Math.round(mc.width * 0.025));
  [
    { key: "tl", pt: tl, label: "TL" },
    { key: "tr", pt: tr, label: "TR" },
    { key: "br", pt: br, label: "BR" },
    { key: "bl", pt: bl, label: "BL" }
  ].forEach(c => {
    ctx.fillStyle = activeDragCorner === c.key ? "#f59e0b" : "#2563eb";
    ctx.beginPath();
    ctx.arc(c.pt.x, c.pt.y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.font = `bold ${Math.round(radius * 0.72)}px Arial`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(c.label, c.pt.x, c.pt.y);
  });
}

function applyManualQuadWarp() {
  if (!rawSnapshotCanvas || !manualQuad) return;
  renderManualQuadCanvas();

  if (!isValidConvexQuad(manualQuad.tl, manualQuad.tr, manualQuad.br, manualQuad.bl, 20, 20)) {
    document.getElementById("scanStatus").innerText =
      "Alignment warning: the 4 corner markers form an invalid or collapsed shape. Spread TL, TR, BR, and BL around the sheet corners.";
    return;
  }

  activeWarpQuad = {
    tl: { ...manualQuad.tl },
    tr: { ...manualQuad.tr },
    br: { ...manualQuad.br },
    bl: { ...manualQuad.bl }
  };
  capturedOriginalCanvas = rawSnapshotCanvas;
  const warpedCanvas = warpQuadToCanonicalCanvas(rawSnapshotCanvas, activeWarpQuad);

  const qrHit = decodeQrWithLocation(warpedCanvas);
  if (qrHit && qrHit.data) applyQrKeySelection(qrHit.data);

  capturedWarpedCanvas = warpedCanvas;
  rescanCapturedImage();
}

function initManualQuadDragHandlers() {
  const mc = document.getElementById("manualQuadCanvas");
  if (!mc) return;

  const getCanvasPos = (ev) => {
    const rect = mc.getBoundingClientRect();
    const clientX = ev.touches ? ev.touches[0].clientX : ev.clientX;
    const clientY = ev.touches ? ev.touches[0].clientY : ev.clientY;
    return {
      x: ((clientX - rect.left) / rect.width) * mc.width,
      y: ((clientY - rect.top) / rect.height) * mc.height
    };
  };

  const onDown = (ev) => {
    if (!manualQuad) return;
    const pos = getCanvasPos(ev);
    const hitDist = Math.max(36, mc.width * 0.06);
    let closest = null;
    let minD = Infinity;
    ["tl", "tr", "br", "bl"].forEach(k => {
      const d = Math.hypot(manualQuad[k].x - pos.x, manualQuad[k].y - pos.y);
      if (d < hitDist && d < minD) {
        minD = d;
        closest = k;
      }
    });
    if (closest) {
      activeDragCorner = closest;
      ev.preventDefault();
      renderManualQuadCanvas();
    }
  };

  const onMove = (ev) => {
    if (!activeDragCorner || !manualQuad) return;
    ev.preventDefault();
    const pos = getCanvasPos(ev);
    manualQuad[activeDragCorner] = {
      x: Math.max(0, Math.min(mc.width, pos.x)),
      y: Math.max(0, Math.min(mc.height, pos.y))
    };
    renderManualQuadCanvas();
  };

  const onUp = () => {
    if (activeDragCorner) {
      activeDragCorner = null;
      renderManualQuadCanvas();
    }
  };

  mc.addEventListener("mousedown", onDown);
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
  mc.addEventListener("touchstart", onDown, { passive: false });
  window.addEventListener("touchmove", onMove, { passive: false });
  window.addEventListener("touchend", onUp);
}

/* ==================== 2. MASTER COORDINATE MAP & BUBBLE RECOGNITION ==================== */
function buildMasterBubbleMap(numItems, width = WARP_W, height = WARP_H) {
  const colSizes = getColumnSizes(numItems);
  const numCols = colSizes.length;
  const maxRows = Math.max(...colSizes, 1);

  const gridLeft = width * MASTER_COORDINATE_MAP.frameLeftRatio;
  const gridRight = width * MASTER_COORDINATE_MAP.frameRightRatio;
  const gridTop = height * MASTER_COORDINATE_MAP.frameTopRatio;
  const gridBottom = height * MASTER_COORDINATE_MAP.frameBottomRatio;

  const colGap = numCols > 1 ? width * MASTER_COORDINATE_MAP.columnGapRatio : 0;
  const totalColW = (gridRight - gridLeft - colGap * (numCols - 1)) / numCols;

  const numLabelW = totalColW * MASTER_COORDINATE_MAP.questionLabelWidthRatio;
  const choicesW = totalColW - numLabelW;
  const choicePitch = choicesW / 5;

  const headerH = (gridBottom - gridTop) * MASTER_COORDINATE_MAP.columnHeaderHeightRatio;
  const bodyTop = gridTop + headerH;
  const rowPitch = (gridBottom - bodyTop) / maxRows;

  const rawR = Math.min(choicePitch, rowPitch) * MASTER_COORDINATE_MAP.bubbleRadiusScale;
  const bubbleRadius = Math.max(
    MASTER_COORDINATE_MAP.minBubbleRadiusPx,
    Math.min(MASTER_COORDINATE_MAP.maxBubbleRadiusPx, rawR)
  );

  const itemsMap = new Map();
  let qNum = 1;

  for (let c = 0; c < numCols; c++) {
    const colLeft = gridLeft + c * (totalColW + colGap);
    const choicesStartX = colLeft + numLabelW + choicePitch * 0.5;
    const rowsInCol = colSizes[c];

    for (let r = 0; r < rowsInCol && qNum <= numItems; r++) {
      const currentQ = qNum++;
      const cy = bodyTop + (r + 0.5) * rowPitch;
      const bubbles = CHOICES.map((letter, idx) => ({
        question: currentQ,
        letter,
        choiceIndex: idx,
        cx: choicesStartX + idx * choicePitch,
        cy,
        r: bubbleRadius,
        interiorR: Math.max(3.5, bubbleRadius * 0.46),
        ringInnerR: bubbleRadius * 0.88,
        ringOuterR: bubbleRadius * 1.28
      }));
      itemsMap.set(currentQ, bubbles);
    }
  }

  return {
    width,
    height,
    numItems,
    bubbleRadius,
    itemsMap
  };
}

function buildAdaptiveLuma(imgData, w, h) {
  const raw = new Float32Array(w * h);
  for (let i = 0, p = 0; i < imgData.length; i += 4, p++) {
    raw[p] = 0.299 * imgData[i] + 0.587 * imgData[i + 1] + 0.114 * imgData[i + 2];
  }

  const blockSize = 24;
  const bw = Math.max(1, Math.ceil(w / blockSize));
  const bh = Math.max(1, Math.ceil(h / blockSize));
  const blockMax = new Float32Array(bw * bh).fill(255);

  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      let maxVal = 0;
      const yStart = by * blockSize;
      const yEnd = Math.min(h, yStart + blockSize);
      const xStart = bx * blockSize;
      const xEnd = Math.min(w, xStart + blockSize);
      for (let y = yStart; y < yEnd; y += 2) {
        const rowOff = y * w;
        for (let x = xStart; x < xEnd; x += 2) {
          const v = raw[rowOff + x];
          if (v > maxVal) maxVal = v;
        }
      }
      blockMax[by * bw + bx] = maxVal || 255;
    }
  }

  const norm = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const by = Math.min(bh - 1, Math.floor(y / blockSize));
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const bx = Math.min(bw - 1, Math.floor(x / blockSize));
      const bg = blockMax[by * bw + bx];
      const scale = bg > 40 ? 240 / bg : 1;
      norm[rowOff + x] = Math.max(0, Math.min(255, raw[rowOff + x] * scale));
    }
  }

  return norm;
}

function sampleInteriorMetrics(luma, w, h, cx, cy, interiorR, darkCutoff) {
  const x0 = Math.max(0, Math.floor(cx - interiorR));
  const x1 = Math.min(w - 1, Math.ceil(cx + interiorR));
  const y0 = Math.max(0, Math.floor(cy - interiorR));
  const y1 = Math.min(h - 1, Math.ceil(cy + interiorR));
  const r2 = interiorR * interiorR;

  let sum = 0;
  let totalPixels = 0;
  let darkPixels = 0;

  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const rowOff = y * w;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= r2) {
        const val = luma[rowOff + x];
        sum += val;
        totalPixels++;
        if (val < darkCutoff) darkPixels++;
      }
    }
  }

  const meanLuma = totalPixels > 0 ? sum / totalPixels : 240;
  const fillDensity = totalPixels > 0 ? darkPixels / totalPixels : 0;
  return { meanLuma, fillDensity };
}

function sampleAnnulusLuma(luma, w, h, cx, cy, innerR, outerR) {
  const x0 = Math.max(0, Math.floor(cx - outerR));
  const x1 = Math.min(w - 1, Math.ceil(cx + outerR));
  const y0 = Math.max(0, Math.floor(cy - outerR));
  const y1 = Math.min(h - 1, Math.ceil(cy + outerR));
  const in2 = innerR * innerR;
  const out2 = outerR * outerR;

  let sum = 0;
  let count = 0;
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const rowOff = y * w;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const d2 = dx * dx + dy * dy;
      if (d2 >= in2 && d2 <= out2) {
        sum += luma[rowOff + x];
        count++;
      }
    }
  }
  return count > 0 ? sum / count : 240;
}

function drawMasterOverlayOnCanvas(ctx, coordMap, shadedMap, mistakeSet) {
  const { itemsMap, bubbleRadius } = coordMap;
  for (const [q, rowBubbles] of itemsMap.entries()) {
    const isMistake = mistakeSet.has(q);
    const chosenLetter = shadedMap[q] || "";

    rowBubbles.forEach(b => {
      const markMistake = isMistake && b.activeMistake;
      const markSingle = !isMistake && chosenLetter === b.letter;
      if (!markMistake && !markSingle) return;

      ctx.fillStyle = markMistake ? "rgba(220, 38, 38, 0.30)" : "rgba(22, 163, 74, 0.28)";
      ctx.strokeStyle = markMistake ? "#dc2626" : "#16a34a";
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(b.cx, b.cy, Math.max(4.5, bubbleRadius * 0.72), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    });
  }
}

function rescanCapturedImage() {
  const keyObj = getActiveKey();
  if (!capturedWarpedCanvas || !keyObj) return;

  const canvas = document.getElementById("scanCanvas");
  canvas.width = capturedWarpedCanvas.width;
  canvas.height = capturedWarpedCanvas.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(capturedWarpedCanvas, 0, 0);

  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const w = canvas.width;
  const h = canvas.height;

  const luma = buildAdaptiveLuma(imgData, w, h);
  const sensitivity = Math.max(25, Math.min(90, parseInt(document.getElementById("contrastInput").value, 10) || 48));

  /* Adaptive thresholds scaled by user sensitivity (25..90) */
  const shadeDeltaReq = Math.max(16, sensitivity * 0.56);
  const minFillDensityReq = Math.max(0.24, Math.min(0.62, 0.72 - sensitivity * 0.0045));
  const darkPixelCutoff = Math.max(110, 215 - sensitivity * 0.8);

  clearAllAnswers();

  const coordMap = buildMasterBubbleMap(keyObj.numItems, w, h);
  const { itemsMap } = coordMap;

  let validCount = 0;
  let mistakeCount = 0;
  const overlayShaded = {};
  const overlayMistakes = new Set();
  const diagnostics = [];

  for (let q = 1; q <= keyObj.numItems; q++) {
    const rowBubbles = itemsMap.get(q);
    if (!rowBubbles) continue;

    const sampled = rowBubbles.map(b => {
      const interior = sampleInteriorMetrics(luma, w, h, b.cx, b.cy, b.interiorR, darkPixelCutoff);
      const surroundLuma = sampleAnnulusLuma(luma, w, h, b.cx, b.cy, b.ringInnerR, b.ringOuterR);
      const darknessDelta = surroundLuma - interior.meanLuma;
      return {
        ...b,
        interiorMeanLuma: interior.meanLuma,
        fillDensity: interior.fillDensity,
        surroundLuma,
        darknessDelta,
        activeMistake: false
      };
    });

    const rowMedianDelta = median(sampled.map(s => s.darknessDelta));
    const rowMedianDensity = median(sampled.map(s => s.fillDensity));

    const candidates = sampled.map(s => {
      const aboveRowDelta = s.darknessDelta - rowMedianDelta;
      const aboveRowDensity = s.fillDensity - rowMedianDensity;
      const isCandidate =
        s.fillDensity >= minFillDensityReq &&
        s.darknessDelta >= shadeDeltaReq &&
        (aboveRowDelta >= Math.max(10, shadeDeltaReq * 0.42) || aboveRowDensity >= 0.16);
      return { ...s, isCandidate };
    });

    const shadedList = candidates.filter(c => c.isCandidate);

    /* Filter out stray pencil marks if one bubble is overwhelmingly darker/denser than others */
    let finalShaded = shadedList;
    if (shadedList.length > 1) {
      const sorted = [...shadedList].sort((a, b) => (b.fillDensity + b.darknessDelta * 0.01) - (a.fillDensity + a.darknessDelta * 0.01));
      const top = sorted[0];
      const second = sorted[1];
      if (top.fillDensity >= 0.65 && second.fillDensity < minFillDensityReq + 0.10 && (top.darknessDelta - second.darknessDelta) > 28) {
        finalShaded = [top];
      }
    }

    let detectedAnswer = "";
    if (finalShaded.length > 1) {
      finalShaded.forEach(fs => {
        const target = sampled.find(item => item.letter === fs.letter);
        if (target) target.activeMistake = true;
      });
      setRowState(q, finalShaded.map(s => s.letter), true);
      overlayMistakes.add(q);
      mistakeCount++;
      detectedAnswer = "MISTAKE";
    } else if (finalShaded.length === 1) {
      const hit = finalShaded[0];
      setAnswer(q, hit.letter);
      overlayShaded[q] = hit.letter;
      validCount++;
      detectedAnswer = hit.letter;
    } else {
      detectedAnswer = "UNANSWERED";
    }

    diagnostics.push({
      question: q,
      detectedAnswer,
      keyAnswer: (keyObj.answers && keyObj.answers[q - 1]) || "",
      choices: sampled
    });
  }

  lastBubbleDiagnostics = diagnostics;
  drawMasterOverlayOnCanvas(ctx, coordMap, overlayShaded, overlayMistakes);

  const unansweredCount = Math.max(0, keyObj.numItems - validCount - mistakeCount);
  document.getElementById("scanStatus").innerText =
    `Scan complete: ${validCount} detected (green), ${unansweredCount} unanswered, ${mistakeCount} multi-shaded (red) out of ${keyObj.numItems} items.`;

  if (diagnosticEnabled) {
    renderDiagnosticReport(keyObj, coordMap, diagnostics);
  }
}

/* ==================== 3. DEBUGGING & VALIDATION MODE ==================== */
function toggleDiagnosticMode() {
  diagnosticEnabled = !diagnosticEnabled;
  const btn = document.getElementById("diagToggleBtn");
  const panel = document.getElementById("diagnosticPanel");
  if (btn) btn.innerText = `Diagnostic Mode: ${diagnosticEnabled ? "ON" : "OFF"}`;
  if (panel) panel.classList.toggle("hidden", !diagnosticEnabled);

  if (diagnosticEnabled) {
    const keyObj = getActiveKey();
    if (capturedWarpedCanvas && keyObj) {
      const coordMap = buildMasterBubbleMap(keyObj.numItems, capturedWarpedCanvas.width, capturedWarpedCanvas.height);
      renderDiagnosticReport(keyObj, coordMap, lastBubbleDiagnostics);
    }
  }
}

function renderDiagnosticReport(keyObj, coordMap, diagnostics) {
  const origCanvas = document.getElementById("diagOriginalCanvas");
  const gridCanvas = document.getElementById("diagGridCanvas");
  const tableBox = document.getElementById("diagScoresTable");
  const warpInfo = document.getElementById("diagWarpInfo");

  if (warpInfo && activeWarpQuad) {
    const fmtPt = (p) => p ? `(${Math.round(p.x)},${Math.round(p.y)})` : "(n/a)";
    warpInfo.innerText =
      `Canonical ${coordMap.width}×${coordMap.height} • TL${fmtPt(activeWarpQuad.tl)} TR${fmtPt(activeWarpQuad.tr)} BR${fmtPt(activeWarpQuad.br)} BL${fmtPt(activeWarpQuad.bl)}`;
  }

  if (origCanvas && capturedOriginalCanvas) {
    origCanvas.width = capturedOriginalCanvas.width;
    origCanvas.height = capturedOriginalCanvas.height;
    const oCtx = origCanvas.getContext("2d");
    oCtx.drawImage(capturedOriginalCanvas, 0, 0);

    if (activeWarpQuad) {
      const { tl, tr, br, bl } = activeWarpQuad;
      oCtx.strokeStyle = "#2563eb";
      oCtx.lineWidth = Math.max(3, origCanvas.width * 0.004);
      oCtx.beginPath();
      oCtx.moveTo(tl.x, tl.y);
      oCtx.lineTo(tr.x, tr.y);
      oCtx.lineTo(br.x, br.y);
      oCtx.lineTo(bl.x, bl.y);
      oCtx.closePath();
      oCtx.stroke();

      [
        { label: "TL", pt: tl },
        { label: "TR", pt: tr },
        { label: "BR", pt: br },
        { label: "BL", pt: bl }
      ].forEach(m => {
        if (!m.pt) return;
        oCtx.fillStyle = "#16a34a";
        oCtx.beginPath();
        oCtx.arc(m.pt.x, m.pt.y, Math.max(10, origCanvas.width * 0.015), 0, Math.PI * 2);
        oCtx.fill();
        oCtx.fillStyle = "#fff";
        oCtx.font = `bold ${Math.max(11, Math.round(origCanvas.width * 0.014))}px Arial`;
        oCtx.fillText(m.label, m.pt.x + 12, m.pt.y);
      });
    }
  }

  if (gridCanvas && capturedWarpedCanvas) {
    gridCanvas.width = capturedWarpedCanvas.width;
    gridCanvas.height = capturedWarpedCanvas.height;
    const gCtx = gridCanvas.getContext("2d");
    gCtx.drawImage(capturedWarpedCanvas, 0, 0);

    for (const [, rowBubbles] of coordMap.itemsMap.entries()) {
      rowBubbles.forEach(b => {
        /* Outer bubble ring */
        gCtx.strokeStyle = "rgba(37, 99, 235, 0.7)";
        gCtx.lineWidth = 1.2;
        gCtx.beginPath();
        gCtx.arc(b.cx, b.cy, b.r, 0, Math.PI * 2);
        gCtx.stroke();

        /* Interior ROI disk */
        gCtx.strokeStyle = "rgba(22, 163, 74, 0.9)";
        gCtx.lineWidth = 1.2;
        gCtx.beginPath();
        gCtx.arc(b.cx, b.cy, b.interiorR, 0, Math.PI * 2);
        gCtx.stroke();
      });
    }
  }

  if (tableBox && Array.isArray(diagnostics) && diagnostics.length) {
    const rowsHtml = diagnostics.map(d => {
      const cells = d.choices.map(c => {
        const pct = Math.round(c.fillDensity * 100);
        const delta = Math.round(c.darknessDelta);
        const mark = c.activeMistake ? " [ERR]" : (d.detectedAnswer === c.letter ? " *" : "");
        return `<td>${c.letter}: <strong>${pct}%</strong> (Δ${delta})${mark}</td>`;
      }).join("");
      const matchBadge = d.keyAnswer
        ? (d.detectedAnswer === d.keyAnswer ? "MATCH" : "DIFF")
        : "—";
      return `<tr><td><strong>Q${d.question}</strong></td>${cells}<td><strong>${escapeHtml(d.detectedAnswer)}</strong></td><td>Key: ${escapeHtml(d.keyAnswer || "—")} (${matchBadge})</td></tr>`;
    }).join("");

    tableBox.innerHTML = `
      <table class="score-table">
        <thead>
          <tr><th>Item</th><th>A</th><th>B</th><th>C</th><th>D</th><th>E</th><th>Detected</th><th>Key Check</th></tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>`;
  }
}

/* ==================== SCORING, STORAGE & EXPORT ==================== */
function computeLocalScore(keyObj, answers) {
  const total = Number(keyObj.numItems) || 0;
  const keyArr = normalizeAnswersArray(keyObj.answers, total);
  let score = 0;
  for (let i = 0; i < total; i++) {
    const expected = String(keyArr[i] || "").trim().toUpperCase();
    const given = String(answers[i] || "").trim().toUpperCase();
    if (expected && given && expected === given) score++;
  }
  return { score, total };
}

function renderSavedScores() {
  const box = document.getElementById("savedScoresBox");
  const countEl = document.getElementById("savedScoresCount");
  if (countEl) countEl.innerText = savedScores.length;
  if (!savedScores.length) {
    box.innerHTML = "No scores recorded yet.";
    return;
  }
  const rows = savedScores.slice(0, 30).map(r => {
    const badge = r.synced
      ? `<span class="badge-synced">Synced</span>`
      : `<span class="badge-pending">Offline / Pending</span>`;
    return `
      <tr>
        <td>${escapeHtml(r.studentName)}</td>
        <td>${escapeHtml(r.section)}</td>
        <td>${escapeHtml(r.subject)} — ${escapeHtml(r.testType)}</td>
        <td><strong>${r.score} / ${r.total}</strong></td>
        <td>${badge}</td>
      </tr>`;
  }).join("");

  box.innerHTML = `
    <table class="score-table">
      <thead>
        <tr><th>Student</th><th>Section</th><th>Subject & Test</th><th>Score</th><th>Sync</th></tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function exportScoresCsv() {
  if (!savedScores.length) return alert("No saved scores to export.");
  const header = ["Timestamp", "Student Name", "Section", "Key ID", "Subject", "Test Type", "Score", "Total", "Synced"];
  const lines = [header.join(",")];
  savedScores.forEach(r => {
    const cols = [
      r.timestamp || "",
      r.studentName || "",
      r.section || "",
      r.keyId || "",
      r.subject || "",
      r.testType || "",
      r.score ?? "",
      r.total ?? "",
      r.synced ? "Yes" : "No"
    ].map(v => `"${String(v).replace(/"/g, '""')}"`);
    lines.push(cols.join(","));
  });
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "zipgrade-scores.csv";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function submitGrade() {
  const keyObj = getActiveKey();
  if (!keyObj) return alert("Select or create a Subject and Answer Key first.");

  const section = document.getElementById("sectionInput").value.trim();
  const studentName = document.getElementById("studentNameInput").value.trim();
  if (!section || !studentName) return alert("Enter both Section and Student Name.");

  if (mistakeItems.size > 0) {
    const listStr = Array.from(mistakeItems).sort((a, b) => a - b).join(", ");
    const proceed = confirm(
      `Items with 2+ shaded bubbles are marked as mistakes (0 pts): ${listStr}.\n\nSave score?`
    );
    if (!proceed) return;
  }

  const answers = [];
  for (let q = 1; q <= keyObj.numItems; q++) {
    answers.push(mistakeItems.has(q) ? "" : (studentAnswers[q] || ""));
  }

  const { score, total } = computeLocalScore(keyObj, answers);
  const localId = `sc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const sheetName = `${keyObj.subject} - ${section} - ${keyObj.testType}`;

  const scoreRecord = {
    localId,
    timestamp: new Date().toISOString(),
    studentName,
    section,
    keyId: keyObj.keyId,
    subject: keyObj.subject,
    testType: keyObj.testType,
    score,
    total,
    synced: false
  };

  const payload = {
    action: "gradeStudent",
    keyId: keyObj.keyId,
    subject: keyObj.subject,
    testType: keyObj.testType,
    section,
    studentName,
    answers
  };

  savedScores.unshift(scoreRecord);
  if (!navigator.onLine) {
    pendingGrades.push({ localId, payload });
    saveLocalStore();
    renderSavedScores();
    showAlert(
      "resultAlert",
      `Checked offline! ${studentName} (${section}) scored ${score} / ${total}. Saved locally and queued for Google Sheets sync.`,
      true,
      "alert-warn"
    );
    document.getElementById("studentNameInput").value = "";
    clearAllAnswers();
    return;
  }

  const btn = document.getElementById("saveGradeBtn");
  btn.disabled = true;
  btn.innerText = "Saving & Syncing...";

  try {
    const result = await callBackend("gradeStudent", payload);
    if (!result || !result.success) throw new Error((result && result.error) || "Failed to sync score.");

    scoreRecord.synced = true;
    scoreRecord.score = typeof result.score === "number" ? result.score : score;
    scoreRecord.total = typeof result.total === "number" ? result.total : total;
    saveLocalStore();
    renderSavedScores();

    showAlert(
      "resultAlert",
      `Saved & synced! ${studentName} (${section}) scored ${scoreRecord.score} / ${scoreRecord.total} in "${result.sheetName || sheetName}".`,
      true
    );
    document.getElementById("studentNameInput").value = "";
    clearAllAnswers();
  } catch (err) {
    pendingGrades.push({ localId, payload });
    saveLocalStore();
    renderSavedScores();
    showAlert(
      "resultAlert",
      `Checked & saved on device (${studentName}: ${score} / ${total}), queued to sync to Google Sheets later.`,
      true,
      "alert-warn"
    );
    document.getElementById("studentNameInput").value = "";
    clearAllAnswers();
  } finally {
    btn.disabled = false;
    btn.innerText = "Check & Save Score";
  }
}

async function initScannerPage() {
  updateNetworkIndicator();
  loadLocalStore();
  renderSubjectDropdown();
  renderSavedScores();
  initManualQuadDragHandlers();

  if (!navigator.onLine) return;
  try {
    const remote = await callBackend("init", {});
    mergeRemoteData(remote);
    const prevSubj = document.getElementById("subjectSelect").value;
    const prevKey = document.getElementById("keySelect").value;
    renderSubjectDropdown();
    if (prevSubj && Array.from(document.getElementById("subjectSelect").options).some(o => o.value === prevSubj)) {
      document.getElementById("subjectSelect").value = prevSubj;
      onSubjectChange();
      if (prevKey && Array.from(document.getElementById("keySelect").options).some(o => o.value === prevKey)) {
        document.getElementById("keySelect").value = prevKey;
        onKeyChange();
      }
    }
    if (pendingKeys.length || pendingGrades.length) {
      await syncAllPending(true);
    }
  } catch (e) {}
}

window.addEventListener("beforeunload", stopCamera);
window.addEventListener("DOMContentLoaded", initScannerPage);
