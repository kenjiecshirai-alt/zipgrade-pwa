const APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbzFDH2qeCJiKBKJgvNdAP1SzMSgoLBZGH3mscRBWfoVEWhlGmtGf051BV-MFEtqRrW_CA/exec";

const STORAGE_KEYS = {
  DATA: "dranhs_zipgrade_data_v2",
  SCORES: "dranhs_zipgrade_scores_v2",
  PENDING_KEYS: "dranhs_zipgrade_pending_keys_v2",
  PENDING_GRADES: "dranhs_zipgrade_pending_grades_v2",
  PRINT_JOB: "dranhs_zipgrade_print_job_v2"
};

const CHOICES = ["A", "B", "C", "D", "E"];
const NUM_TO_LETTER = { "1": "A", "2": "B", "3": "C", "4": "D", "5": "E" };
const LETTER_TO_NUM = { "A": "1", "B": "2", "C": "3", "D": "4", "E": "5" };

let appData = { subjects: [], keys: [] };
let savedScores = [];
let pendingKeys = [];
let pendingGrades = [];

function hasAppsScriptBridge() {
  return Boolean(window.google && window.google.script && window.google.script.run);
}

function callBackend(fnName, payload) {
  if (hasAppsScriptBridge()) {
    return new Promise((resolve, reject) => {
      const runner = window.google.script.run
        .withSuccessHandler(resolve)
        .withFailureHandler(reject);

      if (fnName === "init") {
        runner.getInitialData();
      } else if (fnName === "saveAnswerKey") {
        runner.saveAnswerKey(
          payload.subject,
          payload.testType,
          payload.numItems,
          payload.answers,
          payload.keyId
        );
      } else if (fnName === "gradeStudent") {
        runner.gradeAndSaveStudent(
          payload.subject,
          payload.testType,
          payload.section,
          payload.studentName,
          payload.answers
        );
      } else {
        reject(new Error("Unsupported backend call: " + fnName));
      }
    });
  }

  if (fnName === "init") {
    return fetch(`${APPS_SCRIPT_URL}?action=init`).then(r => r.json());
  }

  return fetch(APPS_SCRIPT_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(payload)
  }).then(r => r.json());
}

function createKeyId(subject, testType, numItems) {
  let h = 2166136261;
  const raw = `${subject}|${testType}|${numItems}`;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return "K-" + (h >>> 0).toString(16).toUpperCase().padStart(8, "0");
}

function normalizeAnswersArray(rawAnswers, numItems) {
  const count = Number(numItems) || 0;
  if (Array.isArray(rawAnswers)) {
    const startsAtOne = rawAnswers.length === count + 1 && !rawAnswers[0] && rawAnswers[1];
    const slice = startsAtOne ? rawAnswers.slice(1) : rawAnswers;
    return slice.map(a => String(a || "").trim().toUpperCase());
  }
  if (rawAnswers && typeof rawAnswers === "object") {
    const out = [];
    const total = count || Math.max(0, ...Object.keys(rawAnswers).map(k => parseInt(k, 10) || 0));
    for (let q = 1; q <= total; q++) {
      out.push(String(rawAnswers[q] || rawAnswers[String(q)] || "").trim().toUpperCase());
    }
    return out;
  }
  return [];
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getColumnSizes(count) {
  if (count === 20) return [10, 10];
  if (count === 30) return [15, 15];
  if (count === 40) return [20, 20];
  if (count === 50) return [20, 20, 10];
  if (count === 60) return [20, 20, 20];
  if (count <= 40) {
    const first = Math.ceil(count / 2);
    const second = count - first;
    return second > 0 ? [first, second] : [first];
  }
  const cols = [];
  let rem = count;
  while (rem > 0) {
    const take = Math.min(20, rem);
    cols.push(take);
    rem -= take;
  }
  return cols;
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function updateNetworkIndicator() {
  const pill = document.getElementById("netStatusPill");
  if (!pill) return;
  const online = navigator.onLine;
  pill.innerText = online ? "Online" : "Offline Mode";
  pill.classList.toggle("offline", !online);
}

function updatePendingBadge() {
  const totalPending = pendingKeys.length + pendingGrades.length;
  const el = document.getElementById("pendingCountSpan");
  if (el) el.innerText = totalPending;
}

function saveLocalStore() {
  try {
    localStorage.setItem(STORAGE_KEYS.DATA, JSON.stringify(appData));
    localStorage.setItem(STORAGE_KEYS.SCORES, JSON.stringify(savedScores));
    localStorage.setItem(STORAGE_KEYS.PENDING_KEYS, JSON.stringify(pendingKeys));
    localStorage.setItem(STORAGE_KEYS.PENDING_GRADES, JSON.stringify(pendingGrades));
  } catch (e) {}
  updatePendingBadge();
}

function loadLocalStore() {
  try {
    const rawData = localStorage.getItem(STORAGE_KEYS.DATA);
    if (rawData) {
      const parsed = JSON.parse(rawData);
      appData = {
        subjects: Array.isArray(parsed.subjects) ? parsed.subjects : [],
        keys: Array.isArray(parsed.keys) ? parsed.keys.map(k => ({
          ...k,
          keyId: k.keyId || createKeyId(k.subject, k.testType, k.numItems),
          answers: normalizeAnswersArray(k.answers, k.numItems)
        })) : []
      };
    }
    const rawScores = localStorage.getItem(STORAGE_KEYS.SCORES);
    if (rawScores) savedScores = JSON.parse(rawScores) || [];

    const rawPK = localStorage.getItem(STORAGE_KEYS.PENDING_KEYS);
    if (rawPK) pendingKeys = JSON.parse(rawPK) || [];

    const rawPG = localStorage.getItem(STORAGE_KEYS.PENDING_GRADES);
    if (rawPG) pendingGrades = JSON.parse(rawPG) || [];
  } catch (e) {}
  updatePendingBadge();
}

function mergeRemoteData(remote) {
  const subjSet = new Set(appData.subjects);
  (remote.subjects || []).forEach(s => { if (s) subjSet.add(s); });

  const keyMap = new Map();
  (appData.keys || []).forEach(k => keyMap.set(`${k.subject}|||${k.testType}`, k));
  (remote.keys || []).forEach(k => {
    if (k && k.subject && k.testType) {
      const normalized = {
        ...k,
        keyId: k.keyId || createKeyId(k.subject, k.testType, k.numItems),
        answers: normalizeAnswersArray(k.answers, k.numItems)
      };
      keyMap.set(`${k.subject}|||${k.testType}`, normalized);
      subjSet.add(k.subject);
    }
  });

  appData = {
    subjects: Array.from(subjSet),
    keys: Array.from(keyMap.values())
  };
  saveLocalStore();
}

function upsertLocalAnswerKey(keyId, subject, testType, numItems, answers) {
  if (!appData.subjects.includes(subject)) {
    appData.subjects.push(subject);
  }
  const idx = appData.keys.findIndex(k => k.subject === subject && k.testType === testType);
  const keyRecord = {
    keyId,
    subject,
    testType,
    numItems,
    answers: normalizeAnswersArray(answers, numItems)
  };
  if (idx >= 0) appData.keys[idx] = keyRecord;
  else appData.keys.push(keyRecord);
  saveLocalStore();
}

function showAlert(elId, msg, ok, customClass = "") {
  const el = document.getElementById(elId);
  if (!el) return;
  el.innerText = msg;
  el.className = "alert " + (customClass || (ok ? "alert-ok" : "alert-err"));
  el.classList.remove("hidden");
}

async function syncAllPending(silent = false) {
  const alertTarget = document.getElementById("resultAlert") ? "resultAlert" : "keySaveAlert";
  if (!navigator.onLine) {
    if (!silent) {
      showAlert(alertTarget, "You are currently offline. Saved items stay safely on this device and will sync once online.", false, "alert-warn");
    }
    return;
  }

  const remainingKeys = [];
  for (const kp of pendingKeys) {
    try {
      const out = await callBackend("saveAnswerKey", kp);
      if (!out || !out.success) remainingKeys.push(kp);
    } catch (e) {
      remainingKeys.push(kp);
    }
  }
  pendingKeys = remainingKeys;

  const remainingGrades = [];
  for (const gp of pendingGrades) {
    try {
      const out = await callBackend("gradeStudent", gp.payload);
      if (out && out.success) {
        const rec = savedScores.find(s => s.localId === gp.localId);
        if (rec) rec.synced = true;
      } else {
        remainingGrades.push(gp);
      }
    } catch (e) {
      remainingGrades.push(gp);
    }
  }
  pendingGrades = remainingGrades;
  saveLocalStore();

  if (typeof renderSavedScores === "function") renderSavedScores();
  if (typeof renderSavedKeysList === "function") renderSavedKeysList();

  if (!silent) {
    const left = pendingKeys.length + pendingGrades.length;
    if (left === 0) {
      showAlert(alertTarget, "All offline answer keys and scores are now synced to Google Sheets!", true);
    } else {
      showAlert(alertTarget, `${left} item(s) still pending sync. Will retry when connection is stable.`, false, "alert-warn");
    }
  }
}

window.addEventListener("online", () => {
  updateNetworkIndicator();
  syncAllPending(true);
});
window.addEventListener("offline", updateNetworkIndicator);
