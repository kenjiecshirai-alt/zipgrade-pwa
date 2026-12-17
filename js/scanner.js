const WARP_W = 760;
const WARP_H = 980;
const SELECTED_CHECK_KEY_STORAGE = "dranhs_selected_check_key";

let studentAnswers = {};
let mistakeItems = new Set();
let reviewItems = new Set();
let lastDecodedQrRaw = "";

let mediaStream = null;
let capturedWarpedCanvas = null;
let capturedOriginalCanvas = null;
let activeWarpQuad = null;
let activePaperBoundary = null;
let currentDetectionModel = null;
let watchTimer = null;
let alignedStreak = 0;
let autoScanDone = false;
let diagnosticEnabled = false;

let rawSnapshotCanvas = null;
let manualQuad = null;
let activeDragCorner = null;

const workCanvas = document.createElement("canvas");
const workCtx = workCanvas.getContext("2d", { willReadFrequently: true });

/* ==================== OPENCV RUNTIME HELPER ==================== */
function isOpenCvReady() {
  return Boolean(window.__cvReady && typeof cv !== "undefined" && typeof cv.Mat === "function");
}

document.addEventListener("dranhs-cv-ready", () => {
  const badge = document.getElementById("autoBadge");
  if (badge && !mediaStream) {
    badge.innerText = "OpenCV.js ready — tap Open Rear Camera to scan";
  }
  if (capturedWarpedCanvas && getActiveKey()) {
    rescanCapturedImage();
  }
});

/* ==================== QR & BUILDER KEY AUTO-MATCHING ==================== */
function selectKeyByParsedQr(parsed) {
  const subjSel = document.getElementById("subjectSelect");
  const keySel = document.getElementById("keySelect");
  if (!subjSel || !keySel) return false;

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
        const statusEl = document.getElementById("scanStatus");
        if (statusEl) {
          statusEl.innerText =
            `Active key [${matchedKey.keyId}]: ${matchedKey.subject} — ${matchedKey.testType} (${matchedKey.numItems} items).`;
        }
        return true;
      }
    }
  }

  if (parsed.subj && parsed.test) {
    const statusEl = document.getElementById("scanStatus");
    if (statusEl) {
      statusEl.innerText =
        `Selected "${parsed.subj} — ${parsed.test}" (${parsed.kid || "no ID"}), but no matching key was found yet.`;
    }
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

function consumeSelectedKeyFromBuilder() {
  try {
    const raw = localStorage.getItem(SELECTED_CHECK_KEY_STORAGE);
    if (!raw) return false;
    localStorage.removeItem(SELECTED_CHECK_KEY_STORAGE);
    const parsed = JSON.parse(raw);
    if (!parsed) return false;
    return selectKeyByParsedQr({
      kid: parsed.keyId || "",
      subj: parsed.subject || "",
      test: parsed.testType || ""
    });
  } catch (e) {
    return false;
  }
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
  if (!keyObj || !banner) {
    if (banner) banner.classList.add("hidden");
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
  if (!sel) return;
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
  if (!keySel) return;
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
  const revEl = document.getElementById("reviewCountSpan");
  if (detEl) detEl.innerText = detected;
  if (unansEl) unansEl.innerText = unanswered;
  if (multiEl) multiEl.innerText = multi;
  if (revEl) revEl.innerText = reviewItems.size;
}

function focusAnswerNumInput(q) {
  const keyObj = getActiveKey();
  const total = keyObj ? Number(keyObj.numItems) || 0 : 0;
  if (total <= 0) return;
  const clampedQ = Math.max(1, Math.min(total, q));
  const target = document.getElementById(`n_q${clampedQ}`);
  if (target) {
    target.focus();
    target.select();
  }
}

function onKeyChange() {
  updateBanner();
  const keyObj = getActiveKey();
  studentAnswers = {};
  mistakeItems.clear();
  reviewItems.clear();
  const list = document.getElementById("bubbleList");
  if (!list) return;
  list.innerHTML = "";
  const total = keyObj ? Number(keyObj.numItems) || 0 : 0;
  const countLabel = document.getElementById("itemCountLabel");
  if (countLabel) countLabel.innerText = total;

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
          <span class="mistake-tag hidden" id="rev_q${q}" style="background:#fef3c7; color:#92400e;">MANUAL REVIEW</span>
        </div>
        <input type="text" inputmode="numeric" maxlength="1" class="num-input" id="n_q${q}" placeholder="1-5" oninput="onNumInput(${q}, this)" onkeydown="onNumKeyDown(${q}, event)">
      </div>`;
  }

  updateScanSummaryCounts();
  if (capturedWarpedCanvas) rescanCapturedImage();
}

function setRowState(q, shadedLetters, isMistake, needsReview = false) {
  const rowEl = document.getElementById(`row_q${q}`);
  const tagEl = document.getElementById(`tag_q${q}`);
  const revEl = document.getElementById(`rev_q${q}`);
  const inp = document.getElementById(`n_q${q}`);

  CHOICES.forEach(c => {
    const el = document.getElementById(`b_q${q}_${c}`);
    if (!el) return;
    el.classList.remove("shaded", "mistake-bubble");
    if (shadedLetters.includes(c)) {
      el.classList.add(isMistake ? "mistake-bubble" : "shaded");
    }
  });

  if (needsReview) reviewItems.add(q);
  else reviewItems.delete(q);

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
      if (inp && document.activeElement !== inp) {
        inp.value = LETTER_TO_NUM[shadedLetters[0]] || "";
      }
    } else {
      delete studentAnswers[q];
      if (inp && document.activeElement !== inp) {
        inp.value = "";
      }
    }
  }

  if (revEl) revEl.classList.toggle("hidden", !needsReview);
  updateScanSummaryCounts();
}

function clearRow(q) { setRowState(q, [], false, false); }
function setAnswer(q, letter, needsReview = false) { setRowState(q, [letter], false, needsReview); }

function toggleBubble(q, letter) {
  const currentShaded = CHOICES.filter(c => {
    const el = document.getElementById(`b_q${q}_${c}`);
    return el && (el.classList.contains("shaded") || el.classList.contains("mistake-bubble"));
  });
  const nextShaded = currentShaded.includes(letter)
    ? currentShaded.filter(c => c !== letter)
    : [...currentShaded, letter];
  setRowState(q, nextShaded, nextShaded.length > 1, false);
}

function onNumInput(q, inp) {
  const val = inp.value.trim().toUpperCase();
  if (!val || val === "ERR") return clearRow(q);
  if (NUM_TO_LETTER[val]) setAnswer(q, NUM_TO_LETTER[val], false);
  else { inp.value = ""; clearRow(q); }
}

function onNumKeyDown(q, ev) {
  if (ev.key === "Enter" || ev.key === "ArrowDown" || ev.key === "ArrowRight") {
    ev.preventDefault();
    focusAnswerNumInput(q + 1);
  } else if (ev.key === "ArrowUp" || ev.key === "ArrowLeft") {
    ev.preventDefault();
    focusAnswerNumInput(q - 1);
  }
}

function clearAllAnswers() {
  studentAnswers = {};
  mistakeItems.clear();
  reviewItems.clear();
  const keyObj = getActiveKey();
  const total = keyObj ? Number(keyObj.numItems) || 0 : 0;
  for (let q = 1; q <= total; q++) clearRow(q);
  updateScanSummaryCounts();
}

/* ==================== GEOMETRY & QUAD VALIDATION ==================== */
function isValidConvexQuad(tl, tr, br, bl, minW, minH) {
  const pts = [tl, tr, br, bl];
  for (const p of pts) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
  }

  const cross = (a, b, c) => (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
  const signs = [
    Math.sign(cross(tl, tr, br)),
    Math.sign(cross(tr, br, bl)),
    Math.sign(cross(br, bl, tl)),
    Math.sign(cross(bl, tl, tr))
  ];
  if (signs.some(s => s === 0)) return false;
  if (!signs.every(s => s > 0) && !signs.every(s => s < 0)) return false;

  const topW = Math.hypot(tr.x - tl.x, tr.y - tl.y);
  const botW = Math.hypot(br.x - bl.x, br.y - bl.y);
  const leftH = Math.hypot(bl.x - tl.x, bl.y - tl.y);
  const rightH = Math.hypot(br.x - tr.x, br.y - tr.y);
  const diag1 = Math.hypot(br.x - tl.x, br.y - tl.y);
  const diag2 = Math.hypot(tr.x - bl.x, tr.y - bl.y);

  const avgW = (topW + botW) / 2;
  const avgH = (leftH + rightH) / 2;
  if (avgW < minW || avgH < minH) return false;
  if (diag1 < minW * 0.75 || diag2 < minW * 0.75) return false;

  const wRatio = Math.min(topW, botW) / Math.max(topW, botW);
  const hRatio = Math.min(leftH, rightH) / Math.max(leftH, rightH);
  const aspect = avgW / avgH;

  return wRatio >= 0.62 && hRatio >= 0.62 && aspect >= 0.40 && aspect <= 1.50;
}

function orderCornersClockwiseFromTopLeft(pts) {
  const cx = pts.reduce((acc, p) => acc + p.x, 0) / pts.length;
  const cy = pts.reduce((acc, p) => acc + p.y, 0) / pts.length;

  const sorted = [...pts].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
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

/* ==================== 1. OPENCV.JS PAPER & CORNER MARKER DETECTION ==================== */
function detectPaperAndMarkersWithOpenCv(canvasEl) {
  const w = canvasEl.width;
  const h = canvasEl.height;
  const markers = [];
  let paperBoundary = null;

  const src = cv.imread(canvasEl);
  const gray = new cv.Mat();
  const blurred = new cv.Mat();
  const thresh = new cv.Mat();
  const paperEdges = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  const paperContours = new cv.MatVector();
  const paperHierarchy = new cv.Mat();

  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0);

    cv.Canny(blurred, paperEdges, 45, 135);
    cv.findContours(paperEdges, paperContours, paperHierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    let bestPaperArea = w * h * 0.14;
    for (let i = 0; i < paperContours.size(); i++) {
      const cnt = paperContours.get(i);
      const area = cv.contourArea(cnt, false);
      if (area > bestPaperArea) {
        const peri = cv.arcLength(cnt, true);
        const approx = new cv.Mat();
        cv.approxPolyDP(cnt, approx, 0.02 * peri, true);
        if (approx.rows === 4 && cv.isContourConvex(approx)) {
          const pts = [];
          for (let r = 0; r < 4; r++) {
            pts.push({ x: approx.data32S[r * 2], y: approx.data32S[r * 2 + 1] });
          }
          const ordered = orderCornersClockwiseFromTopLeft(pts);
          if (isValidConvexQuad(ordered.tl, ordered.tr, ordered.br, ordered.bl, w * 0.25, h * 0.25)) {
            bestPaperArea = area;
            paperBoundary = { ...ordered, area };
          }
        }
        approx.delete();
      }
      cnt.delete();
    }

    cv.adaptiveThreshold(
      blurred,
      thresh,
      255,
      cv.ADAPTIVE_THRESH_GAUSSIAN_C,
      cv.THRESH_BINARY_INV,
      31,
      10
    );
    cv.findContours(thresh, contours, hierarchy, cv.RETR_CCOMP, cv.CHAIN_APPROX_SIMPLE);

    const frameArea = w * h;
    const minArea = Math.max(24, frameArea * 0.00018);
    const maxArea = Math.max(minArea + 50, frameArea * 0.022);

    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt, false);
      if (area < minArea || area > maxArea) {
        cnt.delete();
        continue;
      }

      const rect = cv.boundingRect(cnt);
      const aspect = rect.width / Math.max(1, rect.height);
      const fillRatio = area / Math.max(1, rect.width * rect.height);
      const peri = cv.arcLength(cnt, true);
      const approx = new cv.Mat();
      cv.approxPolyDP(cnt, approx, 0.045 * peri, true);

      if (aspect >= 0.62 && aspect <= 1.58 && fillRatio >= 0.66 && approx.rows >= 4 && approx.rows <= 7) {
        const mom = cv.moments(cnt, false);
        const cx = mom.m00 !== 0 ? mom.m10 / mom.m00 : rect.x + rect.width / 2;
        const cy = mom.m00 !== 0 ? mom.m01 / mom.m00 : rect.y + rect.height / 2;

        const pad = Math.max(3, Math.round(Math.max(rect.width, rect.height) * 0.45));
        const qx0 = Math.max(0, rect.x - pad);
        const qy0 = Math.max(0, rect.y - pad);
        const qx1 = Math.min(w, rect.x + rect.width + pad);
        const qy1 = Math.min(h, rect.y + rect.height + pad);

        let outerSum = 0;
        let outerCount = 0;
        const gData = gray.data;
        for (let py = qy0; py < qy1; py += 2) {
          const rowOff = py * w;
          for (let px = qx0; px < qx1; px += 2) {
            if (px >= rect.x - 1 && px <= rect.x + rect.width + 1 && py >= rect.y - 1 && py <= rect.y + rect.height + 1) {
              continue;
            }
            outerSum += gData[rowOff + px];
            outerCount++;
          }
        }
        const outerMean = outerCount > 0 ? outerSum / outerCount : 0;

        if (outerMean > 110) {
          markers.push({
            x: cx,
            y: cy,
            area,
            size: (rect.width + rect.height) / 2,
            boundingBox: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            fillRatio,
            quietZoneLuma: Math.round(outerMean)
          });
        }
      }

      approx.delete();
      cnt.delete();
    }
  } finally {
    src.delete();
    gray.delete();
    blurred.delete();
    thresh.delete();
    paperEdges.delete();
    contours.delete();
    hierarchy.delete();
    paperContours.delete();
    paperHierarchy.delete();
  }

  return { paperBoundary, markers };
}

function detectPaperAndMarkersFallback(canvasEl) {
  const w = canvasEl.width;
  const h = canvasEl.height;
  const ctx = canvasEl.getContext("2d", { willReadFrequently: true });
  const imgData = ctx.getImageData(0, 0, w, h).data;
  const luma = new Float32Array(w * h);
  let sum = 0;
  for (let i = 0, p = 0; i < imgData.length; i += 4, p++) {
    const v = 0.299 * imgData[i] + 0.587 * imgData[i + 1] + 0.114 * imgData[i + 2];
    luma[p] = v;
    sum += v;
  }
  const avgLuma = sum / (w * h);
  const darkCutoff = Math.max(42, Math.min(135, avgLuma * 0.56));
  const visited = new Uint8Array(w * h);
  const minArea = Math.max(20, Math.round(w * h * 0.00016));
  const maxArea = Math.max(minArea + 60, Math.round(w * h * 0.022));
  const markers = [];

  for (let y0 = 2; y0 < h - 2; y0++) {
    for (let x0 = 2; x0 < w - 2; x0++) {
      const start = y0 * w + x0;
      if (visited[start] || luma[start] >= darkCutoff) continue;
      const queue = [start];
      visited[start] = 1;
      let head = 0, area = 0, sumX = 0, sumY = 0;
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

        if (x > 1 && !visited[curr - 1] && luma[curr - 1] < darkCutoff) { visited[curr - 1] = 1; queue.push(curr - 1); }
        if (x + 1 < w - 1 && !visited[curr + 1] && luma[curr + 1] < darkCutoff) { visited[curr + 1] = 1; queue.push(curr + 1); }
        if (y > 1 && !visited[curr - w] && luma[curr - w] < darkCutoff) { visited[curr - w] = 1; queue.push(curr - w); }
        if (y + 1 < h - 1 && !visited[curr + w] && luma[curr + w] < darkCutoff) { visited[curr + w] = 1; queue.push(curr + w); }
      }

      if (area < minArea || area > maxArea) continue;
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const aspect = bw / bh;
      const fill = area / (bw * bh);
      if (aspect >= 0.62 && aspect <= 1.58 && fill >= 0.65) {
        markers.push({
          x: sumX / area,
          y: sumY / area,
          area,
          size: (bw + bh) / 2,
          boundingBox: { x: minX, y: minY, width: bw, height: bh },
          fillRatio: fill,
          quietZoneLuma: Math.round(avgLuma)
        });
      }
    }
  }

  return { paperBoundary: null, markers };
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

/* ==================== PERSPECTIVE WARP (OPENCV.JS + HOMOGRAPHY FALLBACK) ==================== */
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
  const outCanvas = document.createElement("canvas");
  outCanvas.width = WARP_W;
  outCanvas.height = WARP_H;

  if (isOpenCvReady()) {
    const src = cv.imread(sourceCanvas);
    const dst = new cv.Mat();
    const srcPts = cv.matFromArray(4, 1, cv.CV_32FC2, [
      quad.tl.x, quad.tl.y,
      quad.tr.x, quad.tr.y,
      quad.br.x, quad.br.y,
      quad.bl.x, quad.bl.y
    ]);
    const dstPts = cv.matFromArray(4, 1, cv.CV_32FC2, [
      0, 0,
      WARP_W, 0,
      WARP_W, WARP_H,
      0, WARP_H
    ]);
    const M = cv.getPerspectiveTransform(srcPts, dstPts);
    try {
      cv.warpPerspective(
        src,
        dst,
        M,
        new cv.Size(WARP_W, WARP_H),
        cv.INTER_LINEAR,
        cv.BORDER_CONSTANT,
        new cv.Scalar(255, 255, 255, 255)
      );
      cv.imshow(outCanvas, dst);
      return outCanvas;
    } finally {
      src.delete();
      dst.delete();
      srcPts.delete();
      dstPts.delete();
      M.delete();
    }
  }

  const srcW = sourceCanvas.width;
  const srcH = sourceCanvas.height;
  const srcCtx = sourceCanvas.getContext("2d", { willReadFrequently: true });
  const srcImg = srcCtx.getImageData(0, 0, srcW, srcH).data;
  const outCtx = outCanvas.getContext("2d");
  const outImg = outCtx.createImageData(WARP_W, WARP_H);
  const outData = outImg.data;
  const H = computeHomographyFromCanonical(WARP_W, WARP_H, quad);

  for (let v = 0; v < WARP_H; v++) {
    const rowBase = v * WARP_W * 4;
    const numXBase = H[1] * v + H[2];
    const numYBase = H[4] * v + H[5];
    const denBase = H[7] * v + 1;
    for (let u = 0; u < WARP_W; u++) {
      const den = H[6] * u + denBase;
      const sx = (H[0] * u + numXBase) / den;
      const sy = (H[3] * u + numYBase) / den;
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

/* ==================== 2. MARKER-FIRST ROW & COLUMN ANCHORING ==================== */
function extractMarkersFromWarpedCanvas(warpedCanvas) {
  const w = warpedCanvas.width;
  const h = warpedCanvas.height;
  const rawRowMarkers = [];
  const rawColMarkers = [];

  if (isOpenCvReady()) {
    const src = cv.imread(warpedCanvas);
    const gray = new cv.Mat();
    const blurred = new cv.Mat();
    const bw = new cv.Mat();
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();

    try {
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      cv.GaussianBlur(gray, blurred, new cv.Size(3, 3), 0);
      cv.adaptiveThreshold(
        blurred,
        bw,
        255,
        cv.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv.THRESH_BINARY_INV,
        21,
        8
      );
      cv.findContours(bw, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

      for (let i = 0; i < contours.size(); i++) {
        const cnt = contours.get(i);
        const area = cv.contourArea(cnt, false);
        const rect = cv.boundingRect(cnt);
        if (area < 12 || area > 950) {
          cnt.delete();
          continue;
        }

        const aspect = rect.width / Math.max(1, rect.height);
        const mom = cv.moments(cnt, false);
        const cx = mom.m00 !== 0 ? mom.m10 / mom.m00 : rect.x + rect.width / 2;
        const cy = mom.m00 !== 0 ? mom.m01 / mom.m00 : rect.y + rect.height / 2;

        // Horizontal row bar on left of row
        if (
          aspect >= 1.5 &&
          rect.width >= 8 && rect.width <= 42 &&
          rect.height >= 3 && rect.height <= 16 &&
          cy > h * 0.12 && cy < h * 0.97 &&
          cx < w * 0.65
        ) {
          rawRowMarkers.push({
            x: cx,
            y: cy,
            width: rect.width,
            height: rect.height,
            area,
            boundingBox: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
          });
        }

        // Vertical column bar above column A..E
        if (
          aspect <= 0.68 &&
          rect.height >= 8 && rect.height <= 42 &&
          rect.width >= 3 && rect.width <= 16 &&
          cy > h * 0.08 && cy < h * 0.92
        ) {
          rawColMarkers.push({
            x: cx,
            y: cy,
            width: rect.width,
            height: rect.height,
            area,
            boundingBox: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
          });
        }

        cnt.delete();
      }
    } finally {
      src.delete();
      gray.delete();
      blurred.delete();
      bw.delete();
      contours.delete();
      hierarchy.delete();
    }
  }

  rawRowMarkers.sort((a, b) => a.y - b.y);
  const rowMarkers = [];
  for (const rm of rawRowMarkers) {
    if (!rowMarkers.some(u => Math.abs(u.y - rm.y) < 7 && Math.abs(u.x - rm.x) < 45)) {
      rowMarkers.push(rm);
    }
  }

  rawColMarkers.sort((a, b) => a.x - b.x);
  const colMarkers = [];
  for (const cm of rawColMarkers) {
    if (!colMarkers.some(u => Math.abs(u.x - cm.x) < 7 && Math.abs(u.y - cm.y) < 50)) {
      colMarkers.push(cm);
    }
  }

  return { rowMarkers, colMarkers };
}

function groupColumnMarkersIntoSets(colMarkers, w) {
  if (!colMarkers.length) return [];
  const sorted = [...colMarkers].sort((a, b) => a.x - b.x);
  const sets = [];
  let curr = [sorted[0]];

  for (let i = 1; i < sorted.length; i++) {
    const prev = curr[curr.length - 1];
    // Separate column sets across multi-column sheets when gap jumps significantly
    if (sorted[i].x - prev.x > w * 0.14 && curr.length >= 3) {
      sets.push(curr);
      curr = [sorted[i]];
    } else {
      curr.push(sorted[i]);
    }
  }
  if (curr.length) sets.push(curr);
  return sets;
}

function buildFiveColumnAnchorsForRow(rowMarker, colSets, allColMarkers, w) {
  // Prefer the column marker set horizontally aligned to the right of this row marker
  let bestSet = null;
  let bestScore = -Infinity;

  for (const grp of colSets) {
    const minX = grp[0].x;
    const maxX = grp[grp.length - 1].x;
    const meanY = grp.reduce((s, m) => s + m.y, 0) / grp.length;
    const rightOfRowBonus = minX > rowMarker.x - 6 ? 120 : -120;
    const countBonus = grp.length === 5 ? 80 : grp.length * 14;
    const verticalProximity = -Math.abs(meanY - rowMarker.y) * 0.15;
    const score = rightOfRowBonus + countBonus + verticalProximity;
    if (score > bestScore) {
      bestScore = score;
      bestSet = grp;
    }
  }

  if (bestSet && bestSet.length === 5) {
    const orderedCols = [...bestSet].sort((a, b) => a.x - b.x);
    return {
      cols: orderedCols,
      isCompleteFiveCols: true,
      anchorMode: "marker-5col"
    };
  }

  // Fallback: interpolate A..E columns from partial column markers or row marker offset
  const pool = (bestSet && bestSet.length >= 2)
    ? [...bestSet].sort((a, b) => a.x - b.x)
    : allColMarkers.filter(c => c.x > rowMarker.x).sort((a, b) => a.x - b.x).slice(0, 5);

  let firstX, step;
  if (pool.length >= 2) {
    const span = Math.max(36, pool[pool.length - 1].x - pool[0].x);
    step = span / Math.max(1, pool.length - 1);
    firstX = pool[0].x;
    if (pool.length < 5) {
      step = Math.max(12, span / 4);
    }
  } else if (pool.length === 1) {
    step = Math.max(14, w * 0.055);
    firstX = pool[0].x;
  } else {
    firstX = rowMarker.x + Math.max(26, w * 0.045);
    step = Math.max(14, w * 0.055);
  }

  const synthesizedCols = CHOICES.map((_, idx) => ({
    x: firstX + idx * step,
    y: rowMarker.y,
    synthesized: true
  }));

  return {
    cols: synthesizedCols,
    isCompleteFiveCols: false,
    anchorMode: pool.length > 0 ? "marker-interpolated" : "row-marker-fallback"
  };
}

function detectDynamicBubblesAndRows(warpedCanvas, expectedItemCount) {
  const w = warpedCanvas.width;
  const h = warpedCanvas.height;

  // Step 1: Recognize row markers (left horizontal bars) and column markers (A-E vertical bars) first
  const { rowMarkers, colMarkers } = extractMarkersFromWarpedCanvas(warpedCanvas);
  const colSets = groupColumnMarkersIntoSets(colMarkers, w);

  if (rowMarkers.length > 0) {
    const questionRows = [];
    const rowsToBuild = Math.min(expectedItemCount || rowMarkers.length, rowMarkers.length);

    for (let idx = 0; idx < rowsToBuild; idx++) {
      const rMark = rowMarkers[idx];
      const qNum = idx + 1;
      const colAnchor = buildFiveColumnAnchorsForRow(rMark, colSets, colMarkers, w);
      const colSpan = Math.max(32, colAnchor.cols[4].x - colAnchor.cols[0].x);
      const step = colSpan / 4;
      const r = Math.max(6.5, Math.min(14, step * 0.35));

      const choices = CHOICES.map((letter, cIdx) => {
        const cx = colAnchor.cols[cIdx].x;
        const cy = rMark.y;
        return {
          question: qNum,
          letter,
          choiceIndex: cIdx,
          cx,
          cy,
          r,
          interiorR: Math.max(3.0, r * 0.46),
          ringInnerR: r * 0.88,
          ringOuterR: r * 1.28,
          rowMarker: rMark,
          colMarker: colAnchor.cols[cIdx],
          markerMatched: colAnchor.isCompleteFiveCols && !colAnchor.cols[cIdx].synthesized
        };
      });

      questionRows.push({
        questionNumber: qNum,
        yCenter: rMark.y,
        rowMarker: rMark,
        colMarkers: colAnchor.cols,
        hasFiveCols: colAnchor.isCompleteFiveCols,
        anchorMode: colAnchor.anchorMode,
        boundingBox: {
          x: Math.round(choices[0].cx - r),
          y: Math.round(rMark.y - r),
          width: Math.round((choices[4].cx + r) - (choices[0].cx - r)),
          height: Math.round(r * 2)
        },
        detectedBubbleCount: colAnchor.isCompleteFiveCols ? 5 : colSets.reduce((s, g) => Math.max(s, g.length), 0),
        choices
      });
    }

    return {
      questionRows,
      rowMarkers,
      colMarkers,
      detectedCandidateCount: rowMarkers.length + colMarkers.length,
      source: "marker-anchored-grid"
    };
  }

  // Fallback only if no row markers are visible in the frame
  const rawBlobs = [];
  if (isOpenCvReady()) {
    const src = cv.imread(warpedCanvas);
    const gray = new cv.Mat();
    const blurred = new cv.Mat();
    const bw = new cv.Mat();
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();

    try {
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      cv.GaussianBlur(gray, blurred, new cv.Size(3, 3), 0);
      cv.adaptiveThreshold(blurred, bw, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY_INV, 25, 8);
      cv.findContours(bw, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

      const minDim = Math.max(7, w * 0.011);
      const maxDim = Math.min(34, w * 0.042);

      for (let i = 0; i < contours.size(); i++) {
        const cnt = contours.get(i);
        const area = cv.contourArea(cnt, false);
        const rect = cv.boundingRect(cnt);
        const aspect = rect.width / Math.max(1, rect.height);
        const peri = cv.arcLength(cnt, true);
        const circularity = peri > 0 ? (4 * Math.PI * area) / (peri * peri) : 0;

        if (
          rect.width >= minDim && rect.width <= maxDim &&
          rect.height >= minDim && rect.height <= maxDim &&
          aspect >= 0.68 && aspect <= 1.48 &&
          circularity >= 0.45 &&
          rect.y > h * 0.09 && rect.y < h * 0.97 &&
          rect.x > w * 0.06 && rect.x < w * 0.96
        ) {
          const mom = cv.moments(cnt, false);
          const cx = mom.m00 !== 0 ? mom.m10 / mom.m00 : rect.x + rect.width / 2;
          const cy = mom.m00 !== 0 ? mom.m01 / mom.m00 : rect.y + rect.height / 2;
          const r = Math.max(4.5, (rect.width + rect.height) / 4);
          rawBlobs.push({ cx, cy, r, boundingBox: rect });
        }
        cnt.delete();
      }
    } finally {
      src.delete();
      gray.delete();
      blurred.delete();
      bw.delete();
      contours.delete();
      hierarchy.delete();
    }
  }

  rawBlobs.sort((a, b) => a.cy - b.cy);
  const rowBands = [];
  const rowTol = Math.max(8, h * 0.014);

  for (const blob of rawBlobs) {
    const band = rowBands.find(b => Math.abs(b.meanY - blob.cy) <= rowTol);
    if (!band) {
      rowBands.push({ meanY: blob.cy, items: [blob] });
    } else {
      band.items.push(blob);
      band.meanY = band.items.reduce((s, item) => s + item.cy, 0) / band.items.length;
    }
  }

  const questionRows = [];
  let qCounter = 1;

  for (const band of rowBands) {
    band.items.sort((a, b) => a.cx - b.cx);
    const groups = [];
    let currGroup = [];
    for (const item of band.items) {
      if (!currGroup.length) {
        currGroup.push(item);
      } else {
        const prev = currGroup[currGroup.length - 1];
        if (item.cx - prev.cx > w * 0.085 && currGroup.length >= 3) {
          groups.push(currGroup);
          currGroup = [item];
        } else {
          currGroup.push(item);
        }
      }
    }
    if (currGroup.length) groups.push(currGroup);

    for (const grp of groups) {
      if (qCounter > expectedItemCount || grp.length < 3) continue;
      const firstX = grp[0].cx;
      const lastX = grp[grp.length - 1].cx;
      const step = Math.max(24, lastX - firstX) / 4;
      const avgY = grp.reduce((s, g) => s + g.cy, 0) / grp.length;
      const avgR = grp.reduce((s, g) => s + g.r, 0) / grp.length;

      const choices = CHOICES.map((letter, idx) => {
        const estX = grp.length === 5 ? grp[idx].cx : firstX + idx * step;
        const matchedBlob = grp.find(g => Math.abs(g.cx - estX) <= step * 0.45);
        const cx = matchedBlob ? matchedBlob.cx : estX;
        const cy = matchedBlob ? matchedBlob.cy : avgY;
        const r = matchedBlob ? matchedBlob.r : avgR;
        return {
          question: qCounter,
          letter,
          choiceIndex: idx,
          cx,
          cy,
          r,
          interiorR: Math.max(3.2, r * 0.46),
          ringInnerR: r * 0.88,
          ringOuterR: r * 1.28,
          markerMatched: false
        };
      });

      questionRows.push({
        questionNumber: qCounter++,
        yCenter: avgY,
        hasFiveCols: grp.length === 5,
        anchorMode: "bubble-contour-fallback",
        boundingBox: {
          x: Math.round(choices[0].cx - avgR),
          y: Math.round(avgY - avgR),
          width: Math.round((choices[4].cx + avgR) - (choices[0].cx - avgR)),
          height: Math.round(avgR * 2)
        },
        detectedBubbleCount: grp.length,
        choices
      });
    }
  }

  return {
    questionRows,
    rowMarkers,
    colMarkers,
    detectedCandidateCount: rawBlobs.length,
    source: "bubble-contours"
  };
}

/* ==================== 3. SHADING MEASUREMENTS & ANSWER EXTRACTION ==================== */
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

  let sum = 0, totalPixels = 0, darkPixels = 0;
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
  return {
    meanLuma: totalPixels > 0 ? sum / totalPixels : 240,
    fillDensity: totalPixels > 0 ? darkPixels / totalPixels : 0
  };
}

function sampleAnnulusLuma(luma, w, h, cx, cy, innerR, outerR) {
  const x0 = Math.max(0, Math.floor(cx - outerR));
  const x1 = Math.min(w - 1, Math.ceil(cx + outerR));
  const y0 = Math.max(0, Math.floor(cy - outerR));
  const y1 = Math.min(h - 1, Math.ceil(cy + outerR));
  const in2 = innerR * innerR;
  const out2 = outerR * outerR;

  let sum = 0, count = 0;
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

/* ==================== 4. UNIFIED FRAME DETECTION DATA MODEL & VALIDATION ==================== */
function extractFrameDetectionData(originalCanvas, warpedCanvas, warpQuad, paperBoundary, keyObj) {
  const expectedItems = keyObj ? Number(keyObj.numItems) || 0 : 0;
  const w = warpedCanvas.width;
  const h = warpedCanvas.height;

  const ctx = warpedCanvas.getContext("2d", { willReadFrequently: true });
  const imgData = ctx.getImageData(0, 0, w, h).data;
  const luma = buildAdaptiveLuma(imgData, w, h);

  const contrastEl = document.getElementById("contrastInput");
  const sensitivity = Math.max(25, Math.min(90, parseInt(contrastEl ? contrastEl.value : "48", 10) || 48));
  const shadeDeltaReq = Math.max(16, sensitivity * 0.56);
  const minFillDensityReq = Math.max(0.24, Math.min(0.62, 0.72 - sensitivity * 0.0045));
  const darkPixelCutoff = Math.max(110, 215 - sensitivity * 0.8);

  const dynamicGrid = detectDynamicBubblesAndRows(warpedCanvas, expectedItems);
  const rowByQ = new Map(dynamicGrid.questionRows.map(r => [r.questionNumber, r]));

  const questionRows = [];
  let validCount = 0;
  let mistakeCount = 0;

  for (let q = 1; q <= expectedItems; q++) {
    const foundRow = rowByQ.get(q);
    const lowConfidenceRow = !foundRow || !foundRow.rowMarker || !foundRow.hasFiveCols;

    const baseChoices = foundRow
      ? foundRow.choices
      : CHOICES.map((letter, idx) => ({
          question: q,
          letter,
          choiceIndex: idx,
          cx: w * (0.18 + idx * 0.14),
          cy: h * (0.14 + (q / Math.max(1, expectedItems)) * 0.78),
          r: 10,
          interiorR: 4.6,
          ringInnerR: 8.8,
          ringOuterR: 12.8,
          markerMatched: false
        }));

    const measuredChoices = baseChoices.map(b => {
      const interior = sampleInteriorMetrics(luma, w, h, b.cx, b.cy, b.interiorR, darkPixelCutoff);
      const surroundLuma = sampleAnnulusLuma(luma, w, h, b.cx, b.cy, b.ringInnerR, b.ringOuterR);
      const darknessDelta = surroundLuma - interior.meanLuma;
      return {
        ...b,
        interiorMeanLuma: Math.round(interior.meanLuma * 10) / 10,
        fillDensity: Math.round(interior.fillDensity * 1000) / 1000,
        surroundLuma: Math.round(surroundLuma * 10) / 10,
        darknessDelta: Math.round(darknessDelta * 10) / 10,
        isShaded: false,
        activeMistake: false
      };
    });

    const rowMedianDelta = median(measuredChoices.map(s => s.darknessDelta));
    const rowMedianDensity = median(measuredChoices.map(s => s.fillDensity));

    let shadedCandidates = measuredChoices.filter(s => {
      const aboveRowDelta = s.darknessDelta - rowMedianDelta;
      const aboveRowDensity = s.fillDensity - rowMedianDensity;
      return (
        s.fillDensity >= minFillDensityReq &&
        s.darknessDelta >= shadeDeltaReq &&
        (aboveRowDelta >= Math.max(10, shadeDeltaReq * 0.42) || aboveRowDensity >= 0.16)
      );
    });

    if (shadedCandidates.length > 1) {
      const sorted = [...shadedCandidates].sort(
        (a, b) => (b.fillDensity + b.darknessDelta * 0.01) - (a.fillDensity + a.darknessDelta * 0.01)
      );
      if (
        sorted[0].fillDensity >= 0.65 &&
        sorted[1].fillDensity < minFillDensityReq + 0.10 &&
        (sorted[0].darknessDelta - sorted[1].darknessDelta) > 28
      ) {
        shadedCandidates = [sorted[0]];
      }
    }

    let selectedAnswer = "";
    let isMistake = false;
    const rowFlags = [];

    if (lowConfidenceRow) {
      rowFlags.push("UNCONFIRMED_ROW_OR_COL_MARKERS");
    }

    if (shadedCandidates.length > 1) {
      isMistake = true;
      mistakeCount++;
      rowFlags.push("MULTIPLE_SHADED");
      shadedCandidates.forEach(sc => {
        const target = measuredChoices.find(m => m.letter === sc.letter);
        if (target) {
          target.isShaded = true;
          target.activeMistake = true;
        }
      });
    } else if (shadedCandidates.length === 1) {
      const hit = shadedCandidates[0];
      const target = measuredChoices.find(m => m.letter === hit.letter);
      if (target) target.isShaded = true;

      if (hit.fillDensity < minFillDensityReq + 0.08 || hit.darknessDelta < shadeDeltaReq + 8) {
        rowFlags.push("LIGHT_OR_PARTIAL_SHADING");
      }
      selectedAnswer = hit.letter;
      validCount++;
    }

    questionRows.push({
      questionNumber: q,
      boundingBox: foundRow ? foundRow.boundingBox : null,
      detectedBubbleCount: foundRow ? foundRow.detectedBubbleCount : 0,
      selectedAnswer,
      isMistake,
      needsManualReview: rowFlags.length > 0,
      validationFlags: rowFlags,
      choices: measuredChoices
    });
  }

  const quadValid = Boolean(warpQuad && isValidConvexQuad(warpQuad.tl, warpQuad.tr, warpQuad.br, warpQuad.bl, 20, 20));
  const model = {
    timestamp: new Date().toISOString(),
    engine: isOpenCvReady() ? "OpenCV.js + Canvas API" : "Canvas API Fallback",
    detectionSource: dynamicGrid.source,
    canonicalSize: { width: w, height: h },
    paperBoundary,
    registrationMarkers: quadValid ? warpQuad : null,
    rowMarkers: dynamicGrid.rowMarkers,
    colMarkers: dynamicGrid.colMarkers,
    quadValid,
    detectedCandidateCount: dynamicGrid.detectedCandidateCount,
    detectedRowsCount: dynamicGrid.questionRows.length,
    expectedItems,
    validCount,
    mistakeCount,
    questionRows,
    globalValidationFlags: []
  };

  validateDetectionModel(model, originalCanvas);
  return model;
}

function validateDetectionModel(model, originalCanvas) {
  const flags = [];
  if (!model.quadValid) flags.push("FOUR_CORNER_ALIGNMENT_UNCERTAIN");
  if (!model.rowMarkers || model.rowMarkers.length === 0) flags.push("ROW_MARKERS_NOT_FOUND");
  if (!model.colMarkers || model.colMarkers.length < 5) flags.push("COLUMN_MARKERS_INCOMPLETE");
  if (!model.paperBoundary && originalCanvas) flags.push("PAPER_BOUNDARY_ESTIMATED");
  if (model.expectedItems > 0 && model.detectedRowsCount < Math.max(1, Math.floor(model.expectedItems * 0.5))) {
    flags.push("LOW_ROW_DETECTION_CONFIDENCE");
  }
  const flaggedRows = model.questionRows.filter(r => r.needsManualReview).length;
  if (flaggedRows > 0) flags.push(`${flaggedRows}_ITEM(S)_FLAGGED_FOR_REVIEW`);
  model.globalValidationFlags = flags;
  return model;
}

/* ==================== OVERLAY RENDERING FROM DETECTION MODEL ==================== */
function renderOverlaysFromModel(model, warpedCanvas) {
  const canvas = document.getElementById("scanCanvas");
  if (!canvas || !warpedCanvas) return;
  canvas.width = warpedCanvas.width;
  canvas.height = warpedCanvas.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(warpedCanvas, 0, 0);

  if (!model) return;

  for (const row of model.questionRows) {
    for (const choice of row.choices) {
      if (row.isMistake && choice.activeMistake) {
        ctx.fillStyle = "rgba(220, 38, 38, 0.30)";
        ctx.strokeStyle = "#dc2626";
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(choice.cx, choice.cy, Math.max(4.5, choice.r * 0.72), 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (!row.isMistake && row.selectedAnswer === choice.letter) {
        ctx.fillStyle = "rgba(22, 163, 74, 0.28)";
        ctx.strokeStyle = "#16a34a";
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(choice.cx, choice.cy, Math.max(4.5, choice.r * 0.72), 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      if (row.needsManualReview && !row.isMistake && row.selectedAnswer !== choice.letter && choice.markerMatched) {
        ctx.strokeStyle = "#d97706";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(choice.cx, choice.cy, choice.r * 0.85, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }
}

function applyDetectionModelToForm(model, keyObj) {
  clearAllAnswers();
  const warnBox = document.getElementById("reviewWarningBox");

  if (!model || !model.quadValid) {
    if (warnBox) {
      warnBox.innerText =
        "Alignment warning: 4 corner markers were not reliably validated. Use Manual / Guided 4-Corner Adjust below before saving grades.";
      warnBox.classList.remove("hidden");
    }
    updateScanSummaryCounts();
    return;
  }

  for (const row of model.questionRows) {
    const q = row.questionNumber;
    if (row.isMistake) {
      const errs = row.choices.filter(c => c.activeMistake).map(c => c.letter);
      setRowState(q, errs, true, row.needsManualReview);
    } else if (row.selectedAnswer) {
      setAnswer(q, row.selectedAnswer, row.needsManualReview);
    } else if (row.needsManualReview) {
      setRowState(q, [], false, true);
    }
  }

  if (warnBox) {
    if (model.globalValidationFlags.length > 0) {
      warnBox.innerText =
        `Manual review recommended (${model.globalValidationFlags.join(", ")}). Verify highlighted rows before saving.`;
      warnBox.classList.remove("hidden");
    } else {
      warnBox.classList.add("hidden");
    }
  }

  const unansweredCount = Math.max(0, keyObj.numItems - model.validCount - model.mistakeCount);
  const statusEl = document.getElementById("scanStatus");
  if (statusEl) {
    const rmCount = (model.rowMarkers || []).length;
    const cmCount = (model.colMarkers || []).length;
    statusEl.innerText =
      `[${model.engine} • ${model.detectionSource}] Markers: ${rmCount} row / ${cmCount} col • Rows: ${model.detectedRowsCount}/${keyObj.numItems} • ` +
      `${model.validCount} shaded (green) • ${unansweredCount} unanswered • ${model.mistakeCount} multi-shaded (red) • ${reviewItems.size} review flagged.`;
  }
}

function rescanCapturedImage() {
  const keyObj = getActiveKey();
  if (!capturedWarpedCanvas || !keyObj) return;

  const model = extractFrameDetectionData(
    capturedOriginalCanvas,
    capturedWarpedCanvas,
    activeWarpQuad,
    activePaperBoundary,
    keyObj
  );
  currentDetectionModel = model;
  applyDetectionModelToForm(model, keyObj);
  renderOverlaysFromModel(model, capturedWarpedCanvas);

  if (diagnosticEnabled) {
    renderDiagnosticReport(keyObj, model);
  }
}

/* ==================== LIVE CAMERA STREAM & FRAME PROCESSING ==================== */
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
    document.getElementById("autoBadge").innerText = "Scanning live frame via OpenCV.js...";
    document.getElementById("scanStatus").innerText =
      "Live image-to-code loop active: extracts paper boundary, 4 corner markers, and QR key dynamically.";

    watchTimer = setInterval(checkCornersAndAutoScan, 180);
  } catch (err) {
    alert("Unable to open camera: " + err.message + ". Check browser camera permissions and HTTPS.");
  }
}

function rearmAutoScan() {
  autoScanDone = false;
  alignedStreak = 0;
  lastDecodedQrRaw = "";
  hideManualFallback();
  clearLiveOverlay();
  document.getElementById("autoBadge").innerText = "Scanning live frame via OpenCV.js...";
}

function stopCamera() {
  if (watchTimer) { clearInterval(watchTimer); watchTimer = null; }
  if (mediaStream) { mediaStream.getTracks().forEach(t => t.stop()); mediaStream = null; }
  alignedStreak = 0;
  clearLiveOverlay();
  const snapBtn = document.getElementById("manualSnapBtn");
  const rearmBtn = document.getElementById("rearmAutoBtn");
  const stopBtn = document.getElementById("stopCamBtn");
  const badge = document.getElementById("autoBadge");
  if (snapBtn) snapBtn.disabled = true;
  if (rearmBtn) rearmBtn.disabled = true;
  if (stopBtn) stopBtn.disabled = true;
  if (badge) badge.innerText = "Camera stopped";
}

function clearLiveOverlay() {
  const oc = document.getElementById("liveOverlayCanvas");
  if (!oc) return;
  oc.getContext("2d").clearRect(0, 0, oc.width, oc.height);
}

function drawLiveDetectionOverlay(quad, paperBoundary, locked) {
  const oc = document.getElementById("liveOverlayCanvas");
  const video = document.getElementById("cameraVideo");
  if (!oc || !video.videoWidth) return;

  const rect = video.getBoundingClientRect();
  oc.width = Math.max(1, Math.round(rect.width));
  oc.height = Math.max(1, Math.round(rect.height));
  const ctx = oc.getContext("2d");
  ctx.clearRect(0, 0, oc.width, oc.height);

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

  if (paperBoundary) {
    const pTL = mapPt(paperBoundary.tl);
    const pTR = mapPt(paperBoundary.tr);
    const pBR = mapPt(paperBoundary.br);
    const pBL = mapPt(paperBoundary.bl);
    ctx.strokeStyle = "rgba(250, 204, 21, 0.75)";
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(pTL.x, pTL.y);
    ctx.lineTo(pTR.x, pTR.y);
    ctx.lineTo(pBR.x, pBR.y);
    ctx.lineTo(pBL.x, pBL.y);
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
  }

  if (!quad) return;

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

  const detected = isOpenCvReady()
    ? detectPaperAndMarkersWithOpenCv(workCanvas)
    : detectPaperAndMarkersFallback(workCanvas);

  let quad = assembleQuadFromCandidates(
    detected.markers,
    workCanvas.width * 0.20,
    workCanvas.height * 0.22,
    true
  );
  if (quad && qrHit && qrHit.center) {
    quad = orientQuadUsingQr(quad, qrHit.center);
  }

  const badge = document.getElementById("autoBadge");
  const keyObj = getActiveKey();

  drawLiveDetectionOverlay(quad, detected.paperBoundary, Boolean(quad && alignedStreak >= 2));

  if (quad && keyObj) {
    alignedStreak++;
    badge.innerText = `4 markers locked (${alignedStreak}/3) — holding steady...`;
    if (alignedStreak >= 3) {
      autoScanDone = true;
      badge.innerText = "Warping & converting frame to structured OMR data...";
      captureAndWarpFrame(video, quad, detected.paperBoundary);
    }
  } else if (quad && !keyObj) {
    alignedStreak = 0;
    badge.innerText = "4 markers found — select or scan QR for Subject & Key";
  } else {
    alignedStreak = 0;
    badge.innerText = qrHit
      ? "QR detected — bring all 4 black corner squares into view"
      : "Keep all 4 black corner squares in view (or tap Capture & Auto-Find)";
  }
}

function captureAndWarpFrame(video, detectedWorkQuad, workPaperBoundary) {
  const snap = document.createElement("canvas");
  snap.width = Math.min(1440, video.videoWidth);
  snap.height = Math.round(snap.width * (video.videoHeight / video.videoWidth));
  snap.getContext("2d").drawImage(video, 0, 0, snap.width, snap.height);

  const scale = snap.width / workCanvas.width;
  const scaledQuad = detectedWorkQuad ? {
    tl: { x: detectedWorkQuad.tl.x * scale, y: detectedWorkQuad.tl.y * scale },
    tr: { x: detectedWorkQuad.tr.x * scale, y: detectedWorkQuad.tr.y * scale },
    br: { x: detectedWorkQuad.br.x * scale, y: detectedWorkQuad.br.y * scale },
    bl: { x: detectedWorkQuad.bl.x * scale, y: detectedWorkQuad.bl.y * scale }
  } : null;

  const scaledPaper = workPaperBoundary ? {
    tl: { x: workPaperBoundary.tl.x * scale, y: workPaperBoundary.tl.y * scale },
    tr: { x: workPaperBoundary.tr.x * scale, y: workPaperBoundary.tr.y * scale },
    br: { x: workPaperBoundary.br.x * scale, y: workPaperBoundary.br.y * scale },
    bl: { x: workPaperBoundary.bl.x * scale, y: workPaperBoundary.bl.y * scale }
  } : null;

  rawSnapshotCanvas = snap;
  capturedOriginalCanvas = snap;
  manualQuad = scaledQuad;
  activeWarpQuad = scaledQuad;
  activePaperBoundary = scaledPaper;
  capturedWarpedCanvas = warpQuadToCanonicalCanvas(snap, scaledQuad);

  rescanCapturedImage();
  document.getElementById("autoBadge").innerText = "Scanned! Tap 'Scan Another Sheet' for next paper";
}

/* ==================== MANUAL / GUIDED FALLBACK CAPTURE ==================== */
function captureManualFallback() {
  const video = document.getElementById("cameraVideo");
  if (!video || !video.videoWidth) return;

  autoScanDone = true;
  const snap = document.createElement("canvas");
  snap.width = Math.min(1440, video.videoWidth);
  snap.height = Math.round(snap.width * (video.videoHeight / video.videoWidth));
  snap.getContext("2d", { willReadFrequently: true }).drawImage(video, 0, 0, snap.width, snap.height);

  rawSnapshotCanvas = snap;
  capturedOriginalCanvas = snap;

  const qrHit = decodeQrWithLocation(snap);
  if (qrHit && qrHit.data) applyQrKeySelection(qrHit.data);

  const cvDet = isOpenCvReady()
    ? detectPaperAndMarkersWithOpenCv(snap)
    : detectPaperAndMarkersFallback(snap);

  activePaperBoundary = cvDet.paperBoundary;
  let detected = assembleQuadFromCandidates(cvDet.markers, snap.width * 0.20, snap.height * 0.22, true);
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
      "Alignment warning: automatic 4-corner registration was uncertain. Drag TL, TR, BR, and BL onto the black squares and tap Re-Warp & Grade.";
  }
  document.getElementById("autoBadge").innerText = detected
    ? "Captured & auto-warped! Adjust corners below if needed."
    : "Alignment warning — drag the 4 corner circles onto the black squares.";
}

function showManualFallbackEditor() {
  const sec = document.getElementById("manualFallbackSection");
  if (sec) sec.classList.remove("hidden");
  renderManualQuadCanvas();
}

function hideManualFallback() {
  const sec = document.getElementById("manualFallbackSection");
  if (sec) sec.classList.add("hidden");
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

/* ==================== 5. DIAGNOSTIC & VALIDATION INSPECTOR ==================== */
function toggleDiagnosticMode() {
  diagnosticEnabled = !diagnosticEnabled;
  const btn = document.getElementById("diagToggleBtn");
  const panel = document.getElementById("diagnosticPanel");
  if (btn) btn.innerText = `Diagnostic Mode: ${diagnosticEnabled ? "ON" : "OFF"}`;
  if (panel) panel.classList.toggle("hidden", !diagnosticEnabled);

  if (diagnosticEnabled && currentDetectionModel) {
    renderDiagnosticReport(getActiveKey(), currentDetectionModel);
  }
}

function renderDiagnosticReport(keyObj, model) {
  const origCanvas = document.getElementById("diagOriginalCanvas");
  const gridCanvas = document.getElementById("diagGridCanvas");
  const tableBox = document.getElementById("diagScoresTable");
  const warpInfo = document.getElementById("diagWarpInfo");

  if (warpInfo) {
    const quad = model.registrationMarkers;
    const fmtPt = (p) => p ? `(${Math.round(p.x)},${Math.round(p.y)})` : "(n/a)";
    warpInfo.innerText = quad
      ? `${model.engine} • TL${fmtPt(quad.tl)} TR${fmtPt(quad.tr)} BR${fmtPt(quad.br)} BL${fmtPt(quad.bl)}`
      : `${model.engine} • Unvalidated Quad`;
  }

  if (origCanvas && capturedOriginalCanvas) {
    origCanvas.width = capturedOriginalCanvas.width;
    origCanvas.height = capturedOriginalCanvas.height;
    const oCtx = origCanvas.getContext("2d");
    oCtx.drawImage(capturedOriginalCanvas, 0, 0);

    if (model.paperBoundary) {
      const pb = model.paperBoundary;
      oCtx.strokeStyle = "#eab308";
      oCtx.lineWidth = Math.max(2, origCanvas.width * 0.003);
      oCtx.beginPath();
      oCtx.moveTo(pb.tl.x, pb.tl.y);
      oCtx.lineTo(pb.tr.x, pb.tr.y);
      oCtx.lineTo(pb.br.x, pb.br.y);
      oCtx.lineTo(pb.bl.x, pb.bl.y);
      oCtx.closePath();
      oCtx.stroke();
    }

    if (model.registrationMarkers) {
      const { tl, tr, br, bl } = model.registrationMarkers;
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

    // Highlight detected row markers (cyan) and column markers (purple)
    (model.rowMarkers || []).forEach(rm => {
      gCtx.strokeStyle = "#06b6d4";
      gCtx.lineWidth = 1.6;
      gCtx.strokeRect(rm.x - rm.width / 2, rm.y - rm.height / 2, rm.width, rm.height);
    });
    (model.colMarkers || []).forEach(cm => {
      gCtx.strokeStyle = "#a855f7";
      gCtx.lineWidth = 1.6;
      gCtx.strokeRect(cm.x - cm.width / 2, cm.y - cm.height / 2, cm.width, cm.height);
    });

    for (const row of model.questionRows) {
      if (row.boundingBox) {
        gCtx.strokeStyle = row.needsManualReview ? "rgba(217, 119, 6, 0.55)" : "rgba(100, 116, 139, 0.35)";
        gCtx.lineWidth = 1;
        gCtx.strokeRect(row.boundingBox.x, row.boundingBox.y, row.boundingBox.width, row.boundingBox.height);
      }
      for (const b of row.choices) {
        gCtx.strokeStyle = "rgba(37, 99, 235, 0.75)";
        gCtx.lineWidth = 1.2;
        gCtx.beginPath();
        gCtx.arc(b.cx, b.cy, b.r, 0, Math.PI * 2);
        gCtx.stroke();

        gCtx.strokeStyle = "rgba(22, 163, 74, 0.9)";
        gCtx.lineWidth = 1.1;
        gCtx.beginPath();
        gCtx.arc(b.cx, b.cy, b.interiorR, 0, Math.PI * 2);
        gCtx.stroke();
      }
    }
  }

  if (tableBox && model.questionRows.length) {
    const keyArr = keyObj ? normalizeAnswersArray(keyObj.answers, keyObj.numItems) : [];
    const rowsHtml = model.questionRows.map(r => {
      const cells = r.choices.map(c => {
        const pct = Math.round(c.fillDensity * 100);
        const delta = Math.round(c.darknessDelta);
        const mark = c.activeMistake ? " [ERR]" : (r.selectedAnswer === c.letter ? " *" : "");
        return `<td>${c.letter}: <strong>${pct}%</strong> (Δ${delta})${mark}</td>`;
      }).join("");
      const detectedLabel = r.isMistake ? "MISTAKE" : (r.selectedAnswer || "UNANSWERED");
      const expected = keyArr[r.questionNumber - 1] || "";
      const keyStatus = expected ? (detectedLabel === expected ? "MATCH" : "DIFF") : "—";
      const flagText = r.validationFlags.length ? ` [${r.validationFlags.join(", ")}]` : "";
      return `<tr><td><strong>Q${r.questionNumber}</strong></td>${cells}<td><strong>${escapeHtml(detectedLabel)}</strong>${escapeHtml(flagText)}</td><td>Key: ${escapeHtml(expected || "—")} (${keyStatus})</td></tr>`;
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
  if (!box) return;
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

  if (reviewItems.size > 0) {
    const revStr = Array.from(reviewItems).sort((a, b) => a - b).join(", ");
    const proceedReview = confirm(
      `Some items were flagged for manual review (${revStr}). Have you verified them?\n\nContinue saving score?`
    );
    if (!proceedReview) return;
  }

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
  consumeSelectedKeyFromBuilder();
  renderSavedScores();
  initManualQuadDragHandlers();

  if (!navigator.onLine) return;
  try {
    const remote = await callBackend("init", {});
    mergeRemoteData(remote);
    const prevSubj = document.getElementById("subjectSelect").value;
    const prevKey = document.getElementById("keySelect").value;
    renderSubjectDropdown();
    if (!consumeSelectedKeyFromBuilder() && prevSubj && Array.from(document.getElementById("subjectSelect").options).some(o => o.value === prevSubj)) {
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
