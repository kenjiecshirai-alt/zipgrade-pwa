const PAPER_SPECS = {
  short: {
    key: "short",
    label: "Short Bond",
    portraitSize: "8.5in 11in",
    landscapeSize: "11in 8.5in",
    pW: "201.9mm",
    pH: "265.4mm",
    lW: "265.4mm",
    lH: "201.9mm"
  },
  long: {
    key: "long",
    label: "Long Bond",
    portraitSize: "8.5in 13in",
    landscapeSize: "13in 8.5in",
    pW: "201.9mm",
    pH: "316.2mm",
    lW: "316.2mm",
    lH: "201.9mm"
  },
  a4: {
    key: "a4",
    label: "A4",
    portraitSize: "A4 portrait",
    landscapeSize: "A4 landscape",
    pW: "196mm",
    pH: "283mm",
    lW: "283mm",
    lH: "196mm"
  }
};

const LAYOUT_SPECS = {
  "2up_land": {
    key: "2up_land",
    cssClass: "2up-land",
    count: 2,
    orientation: "landscape",
    label: "2 Sheets/Page (Landscape)"
  },
  "1up": {
    key: "1up",
    cssClass: "1up",
    count: 1,
    orientation: "portrait",
    label: "1 Sheet/Page (Portrait)"
  }
};

let selectedPaperKey = "a4";
let selectedLayoutKey = "2up_land";
let newKeyAnswers = {};
let isSheetGenerated = false;
let lastGeneratedCfg = null;

function getSelectedPrintOptions() {
  const paper = PAPER_SPECS[selectedPaperKey] || PAPER_SPECS.a4;
  const layout = LAYOUT_SPECS[selectedLayoutKey] || LAYOUT_SPECS["2up_land"];
  const isLand = layout.orientation === "landscape";

  return {
    paperKey: paper.key,
    layoutKey: layout.key,
    layoutCssClass: layout.cssClass,
    paper: {
      label: `${paper.label} ${isLand ? "Landscape" : "Portrait"} • ${layout.label}`,
      pageCssSize: isLand ? paper.landscapeSize : paper.portraitSize,
      printW: isLand ? paper.lW : paper.pW,
      printH: isLand ? paper.lH : paper.pH
    },
    layout
  };
}

function syncOptionButtonStates() {
  Object.keys(PAPER_SPECS).forEach(k => {
    const btn = document.getElementById(`paperBtn_${k}`);
    if (btn) btn.classList.toggle("active", k === selectedPaperKey);
  });
  Object.keys(LAYOUT_SPECS).forEach(k => {
    const btn = document.getElementById(`layoutBtn_${k}`);
    if (btn) btn.classList.toggle("active", k === selectedLayoutKey);
  });
}

function selectPaperSize(paperKey) {
  if (!PAPER_SPECS[paperKey]) return;
  selectedPaperKey = paperKey;
  onPrintOptionsChange();
}

function selectLayoutMode(layoutKey) {
  if (!LAYOUT_SPECS[layoutKey]) return;
  selectedLayoutKey = layoutKey;
  onPrintOptionsChange();
}

function onPrintOptionsChange() {
  syncOptionButtonStates();
  const opts = getSelectedPrintOptions();
  const badge = document.getElementById("printSpecBadge");
  if (badge) {
    badge.innerText = opts.paper.label;
  }
  if (isSheetGenerated && lastGeneratedCfg) {
    renderSheetPreviewFromConfig(lastGeneratedCfg);
  }
}

function renderSubjectSuggestions() {
  const dl = document.getElementById("subjectSuggestions");
  if (!dl) return;
  dl.innerHTML = appData.subjects.map(s => `<option value="${escapeHtml(s)}">`).join("");
}

function renderSavedKeysList() {
  const listEl = document.getElementById("savedKeysList");
  const countEl = document.getElementById("savedKeysCount");
  const keys = Array.isArray(appData.keys) ? appData.keys : [];
  if (countEl) countEl.innerText = keys.length;
  if (!listEl) return;

  if (!keys.length) {
    listEl.innerHTML = `<div class="hint" style="margin:0;">No answer keys saved yet.</div>`;
    return;
  }

  listEl.innerHTML = keys.map(k => {
    const kid = k.keyId || createKeyId(k.subject, k.testType, k.numItems);
    const answeredCount = Array.isArray(k.answers) ? k.answers.filter(a => Boolean(a)).length : 0;
    const safeId = escapeHtml(kid);
    return `
      <div class="saved-key-item">
        <div class="saved-key-meta">
          <div><span class="key-id-chip">${safeId}</span><strong>${escapeHtml(k.subject)}</strong> — ${escapeHtml(k.testType)}</div>
          <div class="saved-key-sub">${Number(k.numItems) || 0} items • ${answeredCount} key answers set</div>
        </div>
        <button type="button" style="padding:7px 12px; font-size:12px;" onclick="regenerateSheetForKey('${safeId}')">Regenerate Sheet</button>
      </div>`;
  }).join("");
}

function regenerateSheetForKey(keyId) {
  const keyObj = appData.keys.find(k => (k.keyId || createKeyId(k.subject, k.testType, k.numItems)) === keyId);
  if (!keyObj) return;

  const school = document.getElementById("sheetSchoolInput").value.trim() || "Daniel R. Aguinaldo National High School";
  const count = parseInt(keyObj.numItems, 10) || (Array.isArray(keyObj.answers) ? keyObj.answers.length : 60) || 60;
  const resolvedKeyId = keyObj.keyId || createKeyId(keyObj.subject, keyObj.testType, count);

  document.getElementById("akSubjectInput").value = keyObj.subject || "";

  const testSel = document.getElementById("sheetTestTypeSelect");
  const hasOption = Array.from(testSel.options).some(o => o.value === keyObj.testType);
  if (hasOption) {
    testSel.value = keyObj.testType;
    onSheetTestTypeChange();
  } else {
    testSel.value = "Others";
    onSheetTestTypeChange();
    document.getElementById("sheetCustomTestInput").value = keyObj.testType || "";
  }

  const countSel = document.getElementById("akItemCountSelect");
  if (Array.from(countSel.options).some(o => parseInt(o.value, 10) === count)) {
    countSel.value = String(count);
  }

  newKeyAnswers = {};
  renderAnswerKeyBuilder();
  const normAns = normalizeAnswersArray(keyObj.answers, count);
  for (let i = 0; i < count; i++) {
    const ans = normAns[i] || "";
    if (CHOICES.includes(ans)) {
      setKeyAnswer(i + 1, ans);
    }
  }

  const cfg = {
    keyId: resolvedKeyId,
    school,
    subject: keyObj.subject,
    testType: keyObj.testType,
    count
  };

  const opts = getSelectedPrintOptions();
  renderSheetPreviewFromConfig(cfg);
  showAlert(
    "keySaveAlert",
    `Regenerated ${opts.paper.label} for [${resolvedKeyId}]: ${keyObj.subject} — ${keyObj.testType} (${count} items).`,
    true
  );
  document.getElementById("sheetGeneratedOutput").scrollIntoView({ behavior: "smooth", block: "start" });
}

function buildQrPayload(cfg) {
  return JSON.stringify({
    v: 2,
    kid: cfg.keyId,
    subj: cfg.subject,
    test: cfg.testType,
    items: cfg.count
  });
}

function renderQrMarkup(payloadText) {
  if (typeof qrcode === "function") {
    try {
      const qr = qrcode(0, "M");
      qr.addData(String(payloadText || "").slice(0, 140));
      qr.make();
      return qr.createSvgTag({ scalable: true, margin: 1 });
    } catch (e) {}
  }

  const size = 21;
  const c = document.createElement("canvas");
  c.width = 147;
  c.height = 147;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, c.width, c.height);

  let hash = 2166136261;
  const text = String(payloadText || "");
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  const scale = c.width / size;
  const drawFinder = (ox, oy) => {
    for (let r = 0; r < 7; r++) {
      for (let col = 0; col < 7; col++) {
        const border = r === 0 || r === 6 || col === 0 || col === 6;
        const center = r >= 2 && r <= 4 && col >= 2 && col <= 4;
        if (border || center) {
          ctx.fillStyle = "#000000";
          ctx.fillRect((ox + col) * scale, (oy + r) * scale, Math.ceil(scale), Math.ceil(scale));
        }
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(size - 7, 0);
  drawFinder(0, size - 7);

  for (let r = 0; r < size; r++) {
    for (let col = 0; col < size; col++) {
      const inTL = r < 8 && col < 8;
      const inTR = r < 8 && col >= size - 8;
      const inBL = r >= size - 8 && col < 8;
      if (inTL || inTR || inBL) continue;
      const bit = ((hash >>> ((r * size + col) % 24)) ^ (r * 7 + col * 13)) & 1;
      if (bit) {
        ctx.fillStyle = "#000000";
        ctx.fillRect(col * scale, r * scale, Math.ceil(scale), Math.ceil(scale));
      }
    }
  }

  return `<img src="${c.toDataURL("image/png")}" alt="Sheet QR" style="width:100%;height:100%;object-fit:contain;display:block;">`;
}

function focusKeyItem(targetQ, clearTarget = false) {
  const total = parseInt(document.getElementById("akItemCountSelect").value, 10) || 60;
  if (targetQ < 1 || targetQ > total) return;
  if (clearTarget) setKeyAnswer(targetQ, "");
  const inp = document.getElementById(`ak_n_q${targetQ}`);
  if (inp) {
    inp.focus({ preventScroll: true });
    inp.select();
    inp.scrollIntoView({ block: "nearest" });
  }
}

function onKeyInputKeyDown(q, event) {
  const key = event.key;
  const code = event.keyCode || event.which;

  const isNext = key === "Enter" || key === "ArrowDown" || key === "ArrowRight" ||
    code === 13 || code === 40 || code === 39;
  const isPrev = key === "ArrowUp" || key === "ArrowLeft" ||
    code === 38 || code === 37;

  if (isNext) {
    event.preventDefault();
    event.stopPropagation();
    const val = event.currentTarget.value.trim().toUpperCase();
    if (NUM_TO_LETTER[val]) setKeyAnswer(q, NUM_TO_LETTER[val]);
    else if (CHOICES.includes(val)) setKeyAnswer(q, val);
    focusKeyItem(q + 1, false);
  } else if (isPrev) {
    event.preventDefault();
    event.stopPropagation();
    focusKeyItem(q - 1, true);
  }
}

function renderAnswerKeyBuilder() {
  const total = parseInt(document.getElementById("akItemCountSelect").value, 10) || 60;
  const list = document.getElementById("akBubbleList");
  list.innerHTML = "";
  const preserved = { ...newKeyAnswers };
  newKeyAnswers = {};

  for (let q = 1; q <= total; q++) {
    const bubbles = CHOICES.map(ch =>
      `<span class="bubble" id="ak_b_q${q}_${ch}" onclick="toggleKeyBubble(${q}, '${ch}')">${ch}</span>`
    ).join("");

    const row = document.createElement("div");
    row.className = "item-row";
    row.innerHTML = `
      <div class="item-left">
        <span class="q-label">${q}.</span>
        ${bubbles}
      </div>
      <input
        type="text"
        inputmode="numeric"
        enterkeyhint="next"
        maxlength="1"
        class="num-input"
        id="ak_n_q${q}"
        placeholder="1-5"
        onfocus="this.select()"
        oninput="onKeyNumInput(${q}, this)"
      >`;

    const inp = row.querySelector(`#ak_n_q${q}`);
    inp.addEventListener("keydown", (ev) => onKeyInputKeyDown(q, ev));
    list.appendChild(row);

    if (q <= total && preserved[q]) setKeyAnswer(q, preserved[q]);
  }
}

function setKeyAnswer(q, letter) {
  CHOICES.forEach(c => {
    const el = document.getElementById(`ak_b_q${q}_${c}`);
    if (el) el.classList.toggle("shaded", c === letter);
  });
  const inp = document.getElementById(`ak_n_q${q}`);
  if (letter) {
    newKeyAnswers[q] = letter;
    if (inp) inp.value = LETTER_TO_NUM[letter] || letter;
  } else {
    delete newKeyAnswers[q];
    if (inp) inp.value = "";
  }
}

function toggleKeyBubble(q, letter) {
  setKeyAnswer(q, newKeyAnswers[q] === letter ? "" : letter);
}

function onKeyNumInput(q, inp) {
  const val = inp.value.trim().toUpperCase();
  if (NUM_TO_LETTER[val]) setKeyAnswer(q, NUM_TO_LETTER[val]);
  else if (CHOICES.includes(val)) setKeyAnswer(q, val);
  else setKeyAnswer(q, "");
}

function clearKeyBuilder() {
  newKeyAnswers = {};
  renderAnswerKeyBuilder();
}

function onSheetTestTypeChange() {
  const sel = document.getElementById("sheetTestTypeSelect").value;
  const customWrap = document.getElementById("customTestTypeWrap");
  customWrap.classList.toggle("hidden", sel !== "Others");
  if (sel !== "Others") {
    document.getElementById("sheetCustomTestInput").value = "";
  }
}

function getValidatedBuilderConfig() {
  const school = document.getElementById("sheetSchoolInput").value.trim();
  const subject = document.getElementById("akSubjectInput").value.trim();
  const selectedTest = document.getElementById("sheetTestTypeSelect").value;
  const customTest = document.getElementById("sheetCustomTestInput").value.trim();
  const count = parseInt(document.getElementById("akItemCountSelect").value, 10) || 60;

  if (!school) return { error: "Please enter the Name of School." };
  if (!subject) return { error: "Please enter the Subject." };
  if (selectedTest === "Others" && !customTest) {
    return { error: "Please enter the custom Test Type / Name under Others." };
  }

  const testType = selectedTest === "Others" ? customTest : selectedTest;
  const keyId = createKeyId(subject, testType, count);
  return { keyId, school, subject, testType, count };
}

function buildSheetSlotHtml(cfg, slotIndex, colSizes, qrMarkup) {
  let qNum = 1;
  const colsHtml = colSizes.map(rowsInCol => {
    const headTicks = CHOICES.map(c => `<span class="q-choice-tick">${c}</span>`).join("");
    let rowsHtml = `<div class="q-col-head"><span class="q-col-head-spacer"></span>${headTicks}</div>`;
    for (let r = 0; r < rowsInCol && qNum <= cfg.count; r++) {
      const currentQ = qNum++;
      rowsHtml += `<div class="q-item-row"><span class="q-num">${currentQ}.</span>` +
        CHOICES.map(c => `<span class="q-bubble">${c}</span>`).join("") + `</div>`;
    }
    return `<div class="q-col">${rowsHtml}</div>`;
  }).join("");

  return `
    <div class="quad-sheet" data-sheet-slot="${slotIndex + 1}">
      <div class="q-header">
        <div class="q-school">${escapeHtml(cfg.school)}</div>
        <div class="q-subject">${escapeHtml(cfg.subject)}</div>
        <div class="q-test-type">${escapeHtml(cfg.testType)} (${cfg.count} Items)</div>
      </div>

      <div class="q-student-grid">
        <div class="q-write-box">
          <div class="q-write-label">Student Name</div>
          <div class="q-write-line"></div>
        </div>
        <div class="q-write-box">
          <div class="q-write-label">Section</div>
          <div class="q-write-line"></div>
        </div>
      </div>

      <div class="q-note">
        <strong>SHADING GUIDE:</strong> Shade the circle completely using dark pencil or black/blue pen. Shading <strong>two or more circles</strong> on the same item automatically marks that item as a <strong>mistake (0 pts)</strong>.
      </div>

      <div class="q-grid-frame">
        <div class="corner-mark cm-tl"></div>
        <div class="corner-mark cm-tr"></div>
        <div class="qr-mark">${qrMarkup}</div>
        <div class="corner-mark cm-bl"></div>
        <div class="corner-mark cm-br"></div>
        <div class="q-cols" style="grid-template-columns: repeat(${colSizes.length}, 1fr);">${colsHtml}</div>
      </div>
    </div>`;
}

function renderSheetPreviewFromConfig(cfg) {
  const opts = getSelectedPrintOptions();
  const colSizes = getColumnSizes(cfg.count);
  const qrMarkup = renderQrMarkup(buildQrPayload(cfg));

  const container = document.getElementById("printableSheetContainer");
  container.className = `nup-sheet paper-${opts.paperKey} layout-${opts.layoutCssClass}`;

  const cutLinesHtml = opts.layout.count === 2
    ? `<div class="cut-line-v"></div><div class="cut-badge">CUT</div>`
    : "";

  const slotsHtml = Array.from({ length: opts.layout.count }, (_, i) =>
    buildSheetSlotHtml(cfg, i, colSizes, qrMarkup)
  ).join("");

  container.innerHTML = cutLinesHtml + slotsHtml;

  document.getElementById("generatedKeyIdBadge").innerText = cfg.keyId;
  document.getElementById("previewCardTitle").innerText =
    `Printable Preview — ${opts.paper.label}`;
  document.getElementById("previewCardHint").innerText = opts.layout.count === 2
    ? "Two landscape sheets side-by-side; each sheet has 4 solid black corner squares with white quiet zones, column/row anchor ticks, and a top-right QR anchor."
    : "Standardized template with 4 solid black corner squares with white quiet zones, column/row anchor ticks, and a top-right QR anchor.";

  isSheetGenerated = true;
  lastGeneratedCfg = cfg;
  document.getElementById("printZipGradeBtn").disabled = false;
  document.getElementById("sheetGeneratedOutput").classList.remove("hidden");
}

function openPrintZipGradeTab() {
  let cfg = lastGeneratedCfg;
  if (!isSheetGenerated || !cfg) {
    const built = getValidatedBuilderConfig();
    if (built.error) return showAlert("keySaveAlert", built.error, false);
    renderSheetPreviewFromConfig(built);
    cfg = built;
  }

  const opts = getSelectedPrintOptions();
  const pad = opts.layout.count === 2 ? "4.5mm" : "6mm";
  const printJob = {
    school: cfg.school,
    subject: cfg.subject,
    testType: cfg.testType,
    keyId: cfg.keyId,
    paperLabel: opts.paper.label,
    layoutLabel: opts.layout.label,
    pageCssSize: opts.paper.pageCssSize,
    printW: opts.paper.printW,
    printH: opts.paper.printH,
    pad,
    sheetHtml: document.getElementById("printableSheetContainer").outerHTML
  };

  try {
    localStorage.setItem(STORAGE_KEYS.PRINT_JOB, JSON.stringify(printJob));
  } catch (e) {}

  window.open("./print-sheet.html", "_blank");
}

async function saveKeyAndGenerateSheet() {
  const cfg = getValidatedBuilderConfig();
  if (cfg.error) return showAlert("keySaveAlert", cfg.error, false);

  const answers = [];
  let missing = 0;
  for (let q = 1; q <= cfg.count; q++) {
    const ans = newKeyAnswers[q] || "";
    if (!ans) missing++;
    answers.push(ans);
  }

  if (missing > 0) {
    const ok = confirm(`${missing} item(s) have no answer selected. Save answer key and generate sheet anyway?`);
    if (!ok) return;
  }

  const payload = {
    action: "saveAnswerKey",
    keyId: cfg.keyId,
    subject: cfg.subject,
    testType: cfg.testType,
    numItems: cfg.count,
    answers
  };

  upsertLocalAnswerKey(cfg.keyId, cfg.subject, cfg.testType, cfg.count, answers);
  renderSavedKeysList();
  renderSubjectSuggestions();

  const opts = getSelectedPrintOptions();
  renderSheetPreviewFromConfig(cfg);

  if (!navigator.onLine) {
    pendingKeys = pendingKeys.filter(p => !(p.subject === cfg.subject && p.testType === cfg.testType));
    pendingKeys.push(payload);
    saveLocalStore();
    showAlert(
      "keySaveAlert",
      `Saved offline [${cfg.keyId}] & generated ${opts.paper.label} for ${cfg.subject} — ${cfg.testType} (${cfg.count} items). Will sync when online.`,
      true,
      "alert-warn"
    );
    return;
  }

  const btn = document.getElementById("saveKeyBtn");
  btn.disabled = true;
  btn.innerText = "Saving Key & Sheet...";

  try {
    const result = await callBackend("saveAnswerKey", payload);
    if (!result.success) throw new Error(result.error || "Failed to sync answer key.");
    pendingKeys = pendingKeys.filter(p => !(p.subject === cfg.subject && p.testType === cfg.testType));
    saveLocalStore();
    showAlert(
      "keySaveAlert",
      `Saved & synced key [${cfg.keyId}] and generated ${opts.paper.label} for ${cfg.subject} — ${cfg.testType} (${cfg.count} items).`,
      true
    );
  } catch (err) {
    pendingKeys = pendingKeys.filter(p => !(p.subject === cfg.subject && p.testType === cfg.testType));
    pendingKeys.push(payload);
    saveLocalStore();
    showAlert(
      "keySaveAlert",
      `Saved locally [${cfg.keyId}] & generated ${opts.paper.label} (pending Google Sheets sync): ${cfg.subject} — ${cfg.testType}.`,
      true,
      "alert-warn"
    );
  } finally {
    btn.disabled = false;
    btn.innerText = "Save Key & Generate Answer Sheet";
  }
}

async function refreshKeysFromCloud() {
  loadLocalStore();
  renderSavedKeysList();
  renderSubjectSuggestions();
  if (!navigator.onLine) return;
  try {
    const remote = await callBackend("init", {});
    mergeRemoteData(remote);
    renderSavedKeysList();
    renderSubjectSuggestions();
    if (pendingKeys.length || pendingGrades.length) {
      await syncAllPending(true);
    }
  } catch (e) {}
}

window.addEventListener("DOMContentLoaded", () => {
  updateNetworkIndicator();
  onPrintOptionsChange();
  renderAnswerKeyBuilder();
  refreshKeysFromCloud();
});
