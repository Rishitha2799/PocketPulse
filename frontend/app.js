const API_BASE = "https://pocketpulse-fx89.onrender.com/api/v1";
const THREAD_ID = "pulse-main";
const TOKEN_KEY = "pocketpulse_token";
const AUTOLOCK_STORAGE_KEY = "pocketpulse_goal_autolock_v1";

const COACH_SUGGESTION_CHIPS = [
  {
    label: "Safe to spend today?",
    prompt: "How much am I safe to spend today and how is my month pacing?",
  },
  {
    label: "Savings & cushion tips",
    prompt: "Give me practical tips to grow my emergency cushion and hit my goals faster.",
  },
  {
    label: "Can I afford ₹500?",
    prompt: "Can I afford a ₹500 spend right now without hurting my daily pace or goals?",
  },
  {
    label: "Cut top spending",
    prompt: "Where am I spending the most right now and how can I trim it gently?",
  },
];

let isSignupMode = false;
let activeTab = "dashboard";
let lockedTab = null;
let tabGuardUntil = 0;
let isMenuOpen = true;
let latestSnapshot = null;
let latestTransactions = [];
const dismissedAlertKeys = new Set();
const celebratedGoalIds = new Set();

// Voice input & natural spoken reply state
let recognitionInstance = null;
let isListeningVoice = false;
let lastInputWasVoice = false;
let preferredVoice = null;

const formatINR = (num) =>
  `₹${Number(num || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

function setToken(token) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

function formatApiError(detail, fallback = "Request failed.") {
  if (!detail) return fallback;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    const msgs = detail
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item.msg === "string") {
          const field = Array.isArray(item.loc) ? item.loc.slice(-1)[0] : "";
          return field ? `${field}: ${item.msg}` : item.msg;
        }
        return JSON.stringify(item);
      })
      .filter(Boolean);
    return msgs.join("\n") || fallback;
  }
  if (typeof detail === "object") {
    return detail.msg || detail.error || JSON.stringify(detail);
  }
  return String(detail);
}

function computeTargetDateISO(targetRupees, lockedMonthlyRupees) {
  const now = new Date();
  const monthsNeeded =
    lockedMonthlyRupees > 0
      ? Math.max(1, Math.ceil(targetRupees / lockedMonthlyRupees))
      : 1;
  const target = new Date(now.getFullYear(), now.getMonth() + monthsNeeded, now.getDate());
  const yyyy = target.getFullYear();
  const mm = String(target.getMonth() + 1).padStart(2, "0");
  const dd = String(target.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function getEffectiveTab() {
  if (lockedTab) return lockedTab;
  if (Date.now() < tabGuardUntil) return activeTab;
  return activeTab || "dashboard";
}

function lockCurrentTab(durationMs = 1500) {
  lockedTab = activeTab || "dashboard";
  tabGuardUntil = Date.now() + durationMs;
  return lockedTab;
}

function releaseTabLock() {
  lockedTab = null;
}

function captureScrollState() {
  const chatBox = document.getElementById("chatMessages");
  return {
    windowY: window.scrollY,
    chatScrollTop: chatBox ? chatBox.scrollTop : null,
  };
}

function restoreScroll(scrollState) {
  if (!scrollState || typeof scrollState.windowY !== "number") return;
  const applyNow = () => {
    window.scrollTo({ top: scrollState.windowY, behavior: "instant" });
    const chatBox = document.getElementById("chatMessages");
    if (chatBox && typeof scrollState.chatScrollTop === "number") {
      chatBox.scrollTop = scrollState.chatScrollTop;
    }
  };
  applyNow();
  requestAnimationFrame(() => {
    applyNow();
    setTimeout(applyNow, 80);
  });
}

function applyMenuState() {
  const shell = document.getElementById("appShell");
  const toggleBtn = document.getElementById("menuToggleBtn");
  if (shell) {
    shell.classList.toggle("menu-collapsed", !isMenuOpen);
  }
  if (toggleBtn) {
    toggleBtn.setAttribute("aria-expanded", String(isMenuOpen));
  }
}

async function apiFetch(path, options = {}) {
  const token = getToken();
  const headers = {
    ...(options.headers || {}),
  };
  if (options.body && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  if (res.status === 401) {
    stopVoiceReply();
    setToken(null);
    showAuthView();
    throw new Error("Session expired. Please log in again.");
  }
  return res;
}

const THEME_STORAGE_KEY = "pocketpulse_theme";

function applyDisplayTheme(themeName) {
  const nextTheme = themeName === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", nextTheme);
  localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
  const btn = document.getElementById("themeToggleBtn");
  if (btn) {
    btn.textContent = nextTheme === "dark" ? "☀️ Light" : "🌙 Dark";
  }
}

function ensureThemeToggleButton() {
  const topbarActions = document.querySelector(".topbar-actions");
  if (!topbarActions || document.getElementById("themeToggleBtn")) return;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.id = "themeToggleBtn";
  btn.className = "btn secondary small";

  const savedTheme = localStorage.getItem(THEME_STORAGE_KEY) || "light";
  applyDisplayTheme(savedTheme);

  btn.addEventListener("click", () => {
    const scrollState = captureScrollState();
    const current = document.documentElement.getAttribute("data-theme") || "light";
    applyDisplayTheme(current === "dark" ? "light" : "dark");
    restoreScroll(scrollState);
  });

  topbarActions.prepend(btn);
}

ensureThemeToggleButton();

function applyTabVisibility(tabName) {
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-tab") === tabName);
  });

  document.querySelectorAll(".tab-panel").forEach((panel) => {
    const isMatch = panel.id === `tab-${tabName}`;
    panel.style.display = isMatch ? "block" : "none";
    panel.classList.toggle("active", isMatch);
  });
}

function setActiveTab(tabName, closeMobileMenu = false) {
  const target = getEffectiveTab() || tabName || "dashboard";
  if (!lockedTab && Date.now() >= tabGuardUntil && tabName) {
    activeTab = tabName;
  }
  const finalTab = lockedTab || activeTab || "dashboard";
  activeTab = finalTab;
  applyTabVisibility(finalTab);

  requestAnimationFrame(() => {
    applyTabVisibility(lockedTab || activeTab);
  });

  if (closeMobileMenu && window.innerWidth <= 860 && isMenuOpen) {
    isMenuOpen = false;
    applyMenuState();
  }
}

function hideAllMainViews() {
  document.getElementById("authSection").style.display = "none";
  document.getElementById("incomeSetupSection").style.display = "none";
  document.getElementById("dashboardApp").style.display = "none";
}

function showAuthView() {
  hideAllMainViews();
  document.getElementById("authSection").style.display = "block";
  document.getElementById("menuToggleBtn").style.display = "none";
  document.getElementById("ageStageLabel").style.display = "none";
  document.getElementById("logoutBtn").style.display = "none";
  document.getElementById("editIncomeBtn").style.display = "none";
  document.getElementById("cycleLabel").textContent = "Sign In Required";
}

function showIncomeSetupView(currentIncome = "", allowBack = false) {
  hideAllMainViews();
  document.getElementById("incomeSetupSection").style.display = "block";
  document.getElementById("menuToggleBtn").style.display = "none";
  document.getElementById("logoutBtn").style.display = "inline-block";
  document.getElementById("editIncomeBtn").style.display = "none";
  document.getElementById("incomeStatus").textContent = "";

  const hasExisting = currentIncome !== "" && currentIncome !== null && Number(currentIncome) > 0;
  document.getElementById("backToDashboardBtn").style.display =
    allowBack || hasExisting ? "inline-block" : "none";

  document.getElementById("incomeSetupTitle").textContent = hasExisting
    ? "Update Monthly Income / Allowance"
    : "What is your monthly income or allowance?";
  document.getElementById("incomeSubmitBtn").textContent = hasExisting
    ? "Update Income"
    : "Continue to Dashboard";

  const input = document.getElementById("monthlyIncomeInput");
  input.value = hasExisting ? String(currentIncome) : "";
  input.focus({ preventScroll: true });
}

function showDashboardView(preserveTab = true) {
  hideAllMainViews();
  document.getElementById("dashboardApp").style.display = "block";
  document.getElementById("menuToggleBtn").style.display = "inline-flex";
  document.getElementById("logoutBtn").style.display = "inline-block";
  document.getElementById("editIncomeBtn").style.display = "inline-block";
  applyMenuState();
  setActiveTab(preserveTab ? activeTab : "dashboard", false);
}

document.getElementById("menuToggleBtn").addEventListener("click", () => {
  isMenuOpen = !isMenuOpen;
  applyMenuState();
});

document.querySelectorAll(".nav-item").forEach((btn) => {
  btn.addEventListener("click", () => {
    const chosen = btn.getAttribute("data-tab");
    releaseTabLock();
    tabGuardUntil = 0;
    activeTab = chosen;
    setActiveTab(chosen, true);
  });
});

document.getElementById("backToDashboardBtn").addEventListener("click", () => {
  showDashboardView(true);
  if (latestSnapshot) {
    renderSnapshot(latestSnapshot);
  }
});

document.querySelectorAll(".eye-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const targetId = btn.getAttribute("data-target");
    const input = document.getElementById(targetId);
    if (!input) return;
    input.type = input.type === "password" ? "text" : "password";
  });
});

document.querySelectorAll(".chip-btn").forEach((chip) => {
  chip.addEventListener("click", () => {
    const amt = chip.getAttribute("data-emergency");
    const input = document.getElementById("emergencyDepositInput");
    if (input && amt) {
      input.value = amt;
    }
  });
});

function closeSimulatorPreview(clearInput = true) {
  const resultBox = document.getElementById("simResultBox");
  const amountInput = document.getElementById("simAmountInput");
  if (resultBox) {
    resultBox.style.display = "none";
    resultBox.innerHTML = "";
  }
  if (clearInput && amountInput) {
    amountInput.value = "";
  }
}

function ensureSimulatorCard() {
  const dashTab = document.getElementById("tab-dashboard");
  if (!dashTab || document.getElementById("whatIfSimulatorCard")) return;

  const card = document.createElement("div");
  card.id = "whatIfSimulatorCard";
  card.className = "card";
  card.style.marginTop = "18px";
  card.innerHTML = `
    <h3>Purchase What-If Simulator</h3>
    <p class="hint" style="margin-bottom: 10px;">
      Preview how a planned spend affects your daily Safe-to-Spend before you buy.
    </p>
    <form id="whatIfForm" class="row" style="align-items: end;">
      <div class="field">
        <label for="simAmountInput">Planned Spend (₹)</label>
        <input type="number" id="simAmountInput" step="0.01" min="1" placeholder="e.g., 500" required />
      </div>
      <button type="submit" class="btn secondary">Preview Impact</button>
    </form>
    <div id="simResultBox" class="sim-result-box" style="display: none;"></div>
  `;
  dashTab.appendChild(card);

  document.getElementById("whatIfForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const scrollState = captureScrollState();
    const amount_rupees = parseFloat(document.getElementById("simAmountInput").value);
    const resultBox = document.getElementById("simResultBox");
    if (!amount_rupees || amount_rupees <= 0 || !latestSnapshot) return;

    const currentBalance = Number(latestSnapshot.current_balance_rupees || 0);
    const currentSafeDaily = Number(latestSnapshot.safe_to_spend_today_rupees || 0);
    const projectedBalance = currentBalance - amount_rupees;

    let projectedDaily = 0;
    if (projectedBalance > 0 && currentBalance > 0) {
      projectedDaily = currentSafeDaily * (projectedBalance / currentBalance);
    }

    resultBox.style.display = "flex";
    resultBox.innerHTML = `
      <div class="sim-header">
        <span class="hint" style="font-weight: 600;">Preview for ${formatINR(amount_rupees)}</span>
        <button type="button" id="closeSimPreviewBtn" class="btn secondary goal-btn">Close</button>
      </div>
      <div class="sim-row">
        <span>New Safe to Spend Today</span>
        <strong>${formatINR(projectedDaily)} / day</strong>
      </div>
      <div class="sim-row">
        <span>Projected Freedom Left</span>
        <strong>${formatINR(projectedBalance)}</strong>
      </div>
    `;

    document.getElementById("closeSimPreviewBtn").addEventListener("click", () => {
      closeSimulatorPreview(true);
      restoreScroll(scrollState);
    });

    restoreScroll(scrollState);
  });
}

// --- Dashboard Enhancements: Milestones & Readiness Strip ---

function ensureDashboardHighlights(snap) {
  const dashTab = document.getElementById("tab-dashboard");
  if (!dashTab) return;

  let strip = document.getElementById("dashboardMilestoneStrip");
  if (!strip) {
    strip = document.createElement("div");
    strip.id = "dashboardMilestoneStrip";
    strip.className = "card";
    strip.style.marginBottom = "18px";
    dashTab.insertBefore(strip, dashTab.firstChild);
  }

  const goals = Array.isArray(snap?.goals) ? snap.goals : [];
  const completedCount = goals.filter(
    (g) =>
      Boolean(g.is_completed) ||
      Math.round((Number(g.saved_rupees || 0) / Math.max(1, Number(g.target_rupees || 1))) * 100) >= 100
  ).length;
  const cushion = Number(snap?.emergency_savings_rupees || 0);
  const freedom = Number(snap?.current_balance_rupees || 0);
  const daysLeft = Math.max(1, Number(snap?.days_left_in_cycle || 1));
  const dailyAvgFreedom = freedom / daysLeft;

  strip.innerHTML = `
    <div class="card-head-row">
      <h3>Independence &amp; Goal Milestones</h3>
      <span class="badge">${completedCount} / ${goals.length} Goals Unlocked</span>
    </div>
    <div class="stat-lines top-gap">
      <div class="stat-row">
        <span>Completed Goals</span>
        <strong>${completedCount} unlocked</strong>
      </div>
      <div class="stat-row">
        <span>Emergency Cushion Strength</span>
        <strong>${formatINR(cushion)}</strong>
      </div>
      <div class="stat-row">
        <span>Remaining Daily Freedom Pace</span>
        <strong>${formatINR(dailyAvgFreedom)} / day</strong>
      </div>
    </div>
  `;
}

// --- Goal Completion Sparkle Visuals ---

function triggerGoalSparkleBurst(cardEl) {
  if (!cardEl || cardEl.querySelector(".goal-sparkle-layer")) return;

  const layer = document.createElement("div");
  layer.className = "goal-sparkle-layer";
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText =
    "position:relative;display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;pointer-events:none;";

  const icons = ["🎉", "✨", "🏆", "⭐", "🎊"];
  icons.forEach((icon, idx) => {
    const chip = document.createElement("span");
    chip.textContent = icon;
    chip.style.cssText = `
      display:inline-block;
      font-size:1.05rem;
      transition:transform 450ms ease,opacity 700ms ease;
      transform:translateY(${idx % 2 === 0 ? "-3px" : "0px"}) scale(1.15);
    `;
    layer.appendChild(chip);
    setTimeout(() => {
      chip.style.transform = "translateY(0px) scale(1)";
      chip.style.opacity = "0.75";
    }, 550 + idx * 80);
  });

  cardEl.appendChild(layer);
}

// --- Voice Question -> Text + Natural Spoken Chat Reply ---

function pickNaturalVoice() {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  if (!voices.length) return null;

  const scoreVoice = (v) => {
    const lang = (v.lang || "").toLowerCase();
    const name = (v.name || "").toLowerCase();
    let score = 0;
    if (lang.startsWith("en-in")) score += 50;
    else if (lang.startsWith("en-gb") || lang.startsWith("en-us")) score += 30;
    else if (lang.startsWith("en")) score += 15;

    if (name.includes("natural") || name.includes("neural") || name.includes("online")) score += 35;
    if (name.includes("google")) score += 25;
    if (
      name.includes("neerja") ||
      name.includes("rishi") ||
      name.includes("aria") ||
      name.includes("samantha")
    ) {
      score += 20;
    }
    if (v.localService) score += 5;
    return score;
  };

  const sorted = [...voices].sort((a, b) => scoreVoice(b) - scoreVoice(a));
  preferredVoice = sorted[0] || null;
  return preferredVoice;
}

if (typeof window !== "undefined" && "speechSynthesis" in window) {
  pickNaturalVoice();
  window.speechSynthesis.addEventListener("voiceschanged", () => {
    pickNaturalVoice();
  });
}

function stopVoiceReply() {
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore speechSynthesis errors
    }
  }
}

function speakCoachReply(text) {
  const cleanText = String(text || "").replace(/\s+/g, " ").trim();
  if (!cleanText) return;
  if (
    typeof window === "undefined" ||
    !("speechSynthesis" in window) ||
    typeof SpeechSynthesisUtterance === "undefined"
  ) {
    return;
  }

  const voice = preferredVoice || pickNaturalVoice();
  const segments = cleanText.match(/[^.!?]+[.!?]*|[^.!?]+$/g) || [cleanText];

  try {
    window.speechSynthesis.cancel();
    segments.forEach((rawSeg) => {
      const seg = rawSeg.trim();
      if (!seg) return;
      const utterance = new SpeechSynthesisUtterance(seg);
      utterance.lang = voice?.lang || "en-IN";
      if (voice) {
        utterance.voice = voice;
      }
      utterance.rate = 0.96;
      utterance.pitch = 1.03;
      window.speechSynthesis.speak(utterance);
    });
  } catch {
    // Ignore speech playback errors
  }
}

function ensureVoiceInputButton() {
  const chatForm = document.getElementById("chatForm");
  const input = document.getElementById("chatInput");
  if (!chatForm || !input || document.getElementById("voiceInputBtn")) return;

  input.addEventListener("input", () => {
    if (!isListeningVoice) {
      lastInputWasVoice = false;
    }
  });

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const micBtn = document.createElement("button");
  micBtn.type = "button";
  micBtn.id = "voiceInputBtn";
  micBtn.className = "btn secondary small";
  micBtn.textContent = SpeechRec ? "🎤 Voice" : "🎤 N/A";
  micBtn.title = SpeechRec
    ? "Ask by voice to get both text and a spoken reply"
    : "Voice input not supported in this browser; type your question below.";

  const statusSpan = document.createElement("span");
  statusSpan.id = "voiceStatusHint";
  statusSpan.className = "hint";
  statusSpan.style.marginLeft = "6px";

  chatForm.insertBefore(micBtn, input);
  chatForm.parentElement.appendChild(statusSpan);

  if (!SpeechRec) {
    micBtn.disabled = true;
    statusSpan.textContent = "Voice recognition unavailable here—type your prompt anytime.";
    return;
  }

  micBtn.addEventListener("click", () => {
    const scrollState = captureScrollState();
    const kept = lockCurrentTab(1600);

    if (isListeningVoice && recognitionInstance) {
      isListeningVoice = false;
      try {
        recognitionInstance.stop();
      } catch {
        // Ignore
      }
      micBtn.textContent = "🎤 Voice";
      statusSpan.textContent = "";
      setActiveTab(kept, false);
      restoreScroll(scrollState);
      releaseTabLock();
      return;
    }

    stopVoiceReply();
    const rec = new SpeechRec();
    recognitionInstance = rec;
    rec.lang = "en-IN";
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    isListeningVoice = true;
    lastInputWasVoice = true;
    micBtn.textContent = "⏹ Stop";
    statusSpan.textContent = "Listening... ask your question";

    rec.onresult = (event) => {
      let transcript = "";
      for (let i = 0; i < event.results.length; i += 1) {
        transcript += event.results[i][0].transcript;
      }
      const clean = transcript.trim();
      input.value = clean;
      if (clean) {
        lastInputWasVoice = true;
        statusSpan.textContent = `Heard: "${clean}"`;
      } else {
        statusSpan.textContent = "Listening...";
      }
    };

    rec.onerror = (event) => {
      isListeningVoice = false;
      lastInputWasVoice = false;
      micBtn.textContent = "🎤 Voice";
      statusSpan.textContent =
        event.error === "not-allowed"
          ? "Microphone permission blocked—type your question instead."
          : "Could not capture voice—try again or type below.";
    };

    rec.onend = () => {
      isListeningVoice = false;
      micBtn.textContent = "🎤 Voice";
      const finalText = input.value.trim();
      if (finalText) {
        lastInputWasVoice = true;
        statusSpan.textContent = "Voice captured—sending...";
        chatForm.requestSubmit();
      } else {
        lastInputWasVoice = false;
        statusSpan.textContent = "";
      }
    };

    try {
      rec.start();
    } catch {
      isListeningVoice = false;
      lastInputWasVoice = false;
      micBtn.textContent = "🎤 Voice";
      statusSpan.textContent = "Could not start microphone.";
    }

    setActiveTab(kept, false);
    restoreScroll(scrollState);
    releaseTabLock();
  });
}

function ensureCoachSuggestionChips() {
  const chatForm = document.getElementById("chatForm");
  if (!chatForm) return;

  ensureVoiceInputButton();

  if (document.getElementById("coachSuggestionChips")) return;

  const chipsBar = document.createElement("div");
  chipsBar.id = "coachSuggestionChips";
  chipsBar.className = "coach-chips-bar";

  COACH_SUGGESTION_CHIPS.forEach((item) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip-btn";
    btn.textContent = item.label;
    btn.addEventListener("click", () => {
      const input = document.getElementById("chatInput");
      if (!input) return;
      lastInputWasVoice = false;
      stopVoiceReply();
      input.value = item.prompt;
      chatForm.requestSubmit();
    });
    chipsBar.appendChild(btn);
  });

  chatForm.parentElement.insertBefore(chipsBar, chatForm);
}

// --- History & Auto-Lock Tab: Monthly History & Export + Smart Goal Auto-Lock ---

function getAutoLockConfig() {
  try {
    const raw = localStorage.getItem(AUTOLOCK_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      dayOfMonth: Math.min(28, Math.max(1, Number(parsed.dayOfMonth || 5))),
      enabledGoalIds: Array.isArray(parsed.enabledGoalIds) ? parsed.enabledGoalIds.map(String) : [],
    };
  } catch {
    return { dayOfMonth: 5, enabledGoalIds: [] };
  }
}

function saveAutoLockConfig(cfg) {
  localStorage.setItem(AUTOLOCK_STORAGE_KEY, JSON.stringify(cfg));
}

function exportPocketPulseCSV() {
  const snap = latestSnapshot || {};
  const txs = Array.isArray(latestTransactions) ? latestTransactions : [];
  const cycleName = snap.cycle_label || "Current Month";

  const rows = [
    ["Record Type", "ID / Label", "Category / Metric", "Note / Details", "Amount (INR)"],
    ["Summary", "Cycle", cycleName, "Active Budget Cycle", ""],
    ["Summary", "Monthly Income", "Allowance", "Starting monthly fuel", Number(snap.total_income_rupees || 0).toFixed(2)],
    ["Summary", "Total Expenses", "Spending", "Logged expenses in cycle", Number(snap.total_expenses_rupees || 0).toFixed(2)],
    ["Summary", "Freedom Left", "Balance", "Remaining unspent balance", Number(snap.current_balance_rupees || 0).toFixed(2)],
    ["Summary", "Safe to Spend Today", "Daily Pace", "Recommended daily limit", Number(snap.safe_to_spend_today_rupees || 0).toFixed(2)],
    ["Summary", "Emergency Cushion", "Savings", "Protected safety buffer", Number(snap.emergency_savings_rupees || 0).toFixed(2)],
  ];

  txs.forEach((tx) => {
    rows.push([
      tx.tx_type || "transaction",
      tx.id ?? "",
      tx.category || "Other",
      String(tx.note || "").replaceAll('"', '""'),
      Number(tx.amount_rupees || 0).toFixed(2),
    ]);
  });

  const csvContent = rows
    .map((r) => r.map((cell) => `"${String(cell ?? "")}"`).join(","))
    .join("\n");

  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "pocketpulse-summary.csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function ensureUpcomingTabStructure() {
  const upcomingTab = document.getElementById("tab-upcoming");
  if (!upcomingTab || document.getElementById("monthlyHistoryExportCard")) return;

  upcomingTab.innerHTML = `
    <div class="two-col-grid">
      <div class="card" id="monthlyHistoryExportCard">
        <div class="card-head-row">
          <h3>Monthly History &amp; CSV Export</h3>
          <button type="button" class="btn primary small" id="exportCsvBtn">Download CSV</button>
        </div>
        <p class="hint" style="margin-top: 6px; margin-bottom: 12px;">
          Review your current cycle metrics and export a clean CSV file of your summary and transactions.
        </p>
        <div class="stat-lines" id="monthlyHistoryStats"></div>
      </div>

      <div class="card" id="smartGoalAutoLockCard">
        <h3>Smart Goal Auto-Lock</h3>
        <p class="hint" style="margin-bottom: 12px;">
          Pick your monthly lock day and choose which active goals should receive their monthly lock when triggered.
        </p>
        <div class="stack-form">
          <div class="row" style="align-items: end;">
            <div class="field">
              <label for="autoLockDayInput">Monthly Lock Day (1–28)</label>
              <input type="number" id="autoLockDayInput" min="1" max="28" value="5" />
            </div>
            <button type="button" class="btn secondary" id="saveAutoLockDayBtn">Save Schedule</button>
          </div>
          <div id="autoLockGoalsChecklist" class="goals-list"></div>
          <div class="goal-actions">
            <button type="button" class="btn primary goal-btn" id="runAutoLockNowBtn">Apply Enabled Locks Now</button>
          </div>
          <p class="status-text" id="autoLockStatus"></p>
        </div>
      </div>
    </div>
  `;

  document.getElementById("exportCsvBtn").addEventListener("click", () => {
    const scrollState = captureScrollState();
    const kept = lockCurrentTab(1500);
    exportPocketPulseCSV();
    setActiveTab(kept, false);
    restoreScroll(scrollState);
    releaseTabLock();
  });

  document.getElementById("saveAutoLockDayBtn").addEventListener("click", () => {
    const scrollState = captureScrollState();
    const kept = lockCurrentTab(1500);
    const dayInput = document.getElementById("autoLockDayInput");
    const nextDay = Math.min(28, Math.max(1, parseInt(dayInput.value, 10) || 5));
    dayInput.value = String(nextDay);
    const currentCfg = getAutoLockConfig();
    saveAutoLockConfig({ ...currentCfg, dayOfMonth: nextDay });
    document.getElementById("autoLockStatus").textContent = `Auto-lock scheduled for day ${nextDay} of each month.`;
    setActiveTab(kept, false);
    restoreScroll(scrollState);
    releaseTabLock();
  });

  document.getElementById("runAutoLockNowBtn").addEventListener("click", async () => {
    const scrollState = captureScrollState();
    const kept = lockCurrentTab(1500);
    const statusEl = document.getElementById("autoLockStatus");
    statusEl.textContent = "";

    const activeCfg = getAutoLockConfig();
    const goalsList = Array.isArray(latestSnapshot?.goals) ? latestSnapshot.goals : [];
    const targets = goalsList.filter(
      (g) =>
        activeCfg.enabledGoalIds.includes(String(g.id)) &&
        Number(g.locked_monthly_rupees || 0) > 0 &&
        !g.is_completed
    );

    if (targets.length === 0) {
      statusEl.textContent = "Select at least one active goal with a monthly lock amount.";
      setActiveTab(kept, false);
      restoreScroll(scrollState);
      releaseTabLock();
      return;
    }

    try {
      for (const g of targets) {
        const res = await apiFetch(`/goals/${g.id}`, {
          method: "PUT",
          body: JSON.stringify({ add_saved_rupees: Number(g.locked_monthly_rupees) }),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(formatApiError(errData.detail, `Failed auto-lock for ${g.title}`));
        }
      }
      await loadSnapshot();
      statusEl.textContent = `Applied monthly auto-lock to ${targets.length} goal(s).`;
    } catch (err) {
      statusEl.textContent = err.message || "Auto-lock failed.";
    } finally {
      setActiveTab(kept, false);
      restoreScroll(scrollState);
      releaseTabLock();
    }
  });
}

function renderUpcomingTabFeatures(snap) {
  ensureUpcomingTabStructure();

  const cfg = getAutoLockConfig();
  const dayInput = document.getElementById("autoLockDayInput");
  if (dayInput && document.activeElement !== dayInput) {
    dayInput.value = String(cfg.dayOfMonth);
  }

  const income = Number(snap?.total_income_rupees || 0);
  const spent = Number(snap?.total_expenses_rupees || 0);
  const cushion = Number(snap?.emergency_savings_rupees || 0);
  const freedom = Number(snap?.current_balance_rupees || 0);

  const statsEl = document.getElementById("monthlyHistoryStats");
  if (statsEl) {
    statsEl.innerHTML = `
      <div class="stat-row"><span>Cycle</span><strong>${snap?.cycle_label || "Current Month"}</strong></div>
      <div class="stat-row"><span>Monthly Allowance</span><strong>${formatINR(income)}</strong></div>
      <div class="stat-row"><span>Total Spent</span><strong>${formatINR(spent)}</strong></div>
      <div class="stat-row"><span>Freedom Left</span><strong>${formatINR(freedom)}</strong></div>
      <div class="stat-row"><span>Emergency Cushion</span><strong>${formatINR(cushion)}</strong></div>
    `;
  }

  const checklistEl = document.getElementById("autoLockGoalsChecklist");
  const goalsList = Array.isArray(snap?.goals) ? snap.goals : [];
  if (!checklistEl) return;

  if (goalsList.length === 0) {
    checklistEl.innerHTML = `<p class="hint">Add a goal in the Goals tab to enable Smart Auto-Lock.</p>`;
    return;
  }

  checklistEl.innerHTML = "";
  goalsList.forEach((goal) => {
    const idStr = String(goal.id);
    const checked = cfg.enabledGoalIds.includes(idStr);
    const row = document.createElement("label");
    row.className = "stat-row";
    row.style.cursor = "pointer";
    row.innerHTML = `
      <span style="display:flex;align-items:center;gap:8px;">
        <input type="checkbox" class="autolock-goal-cb" value="${idStr}" ${checked ? "checked" : ""} />
        <span>${goal.title || "Goal"} (${formatINR(goal.locked_monthly_rupees)}/mo)</span>
      </span>
      <strong>${goal.is_completed ? "Completed" : "Active"}</strong>
    `;
    row.querySelector(".autolock-goal-cb").addEventListener("change", () => {
      const scrollState = captureScrollState();
      const kept = lockCurrentTab(1500);
      const selected = Array.from(document.querySelectorAll(".autolock-goal-cb:checked")).map((cb) => cb.value);
      saveAutoLockConfig({ ...getAutoLockConfig(), enabledGoalIds: selected });
      setActiveTab(kept, false);
      restoreScroll(scrollState);
      releaseTabLock();
    });
    checklistEl.appendChild(row);
  });
}

function extractReplyText(reply) {
  if (!reply) return "Done.";

  if (Array.isArray(reply)) {
    const texts = reply
      .map((item) => {
        if (typeof item === "string") return extractReplyText(item);
        if (item && typeof item.text === "string") return item.text;
        return "";
      })
      .filter(Boolean);
    return (texts.join("\n\n") || "Done.").replace(/\*\*/g, "").trim();
  }

  if (typeof reply === "object" && typeof reply.text === "string") {
    return reply.text.replace(/\*\*/g, "").trim();
  }

  if (typeof reply === "string") {
    const trimmed = reply.trim();
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      const matches = [...trimmed.matchAll(/['"]text['"]\s*:\s*(['"])((?:\\.|(?!\1).)*)\1/gs)];
      if (matches.length > 0) {
        return matches
          .map((m) =>
            m[2]
              .replace(/\\n/g, "\n")
              .replace(/\\'/g, "'")
              .replace(/\\"/g, '"')
          )
          .join("\n\n")
          .replace(/\*\*/g, "")
          .trim();
      }
    }
    return trimmed.replace(/\*\*/g, "").trim();
  }

  return "Done.";
}

function getAlertKey(alertItem) {
  return `${alertItem.type || "alert"}::${alertItem.title || ""}::${alertItem.message || ""}`;
}

function renderSmartAlerts(alerts) {
  const container = document.getElementById("smartAlertsContainer");
  container.innerHTML = "";
  const list = Array.isArray(alerts) ? alerts : [];
  if (list.length === 0) return;

  list.forEach((alertItem) => {
    const alertKey = getAlertKey(alertItem);
    if (dismissedAlertKeys.has(alertKey)) return;

    const div = document.createElement("div");
    const isRollover = alertItem.type === "month_end_rollover";
    div.className = `smart-alert${isRollover ? " rollover" : ""}`;

    const textWrap = document.createElement("div");
    const strong = document.createElement("strong");
    strong.textContent = alertItem.title || "Friendly Tip";
    const p = document.createElement("p");
    p.textContent = alertItem.message || "";
    textWrap.appendChild(strong);
    textWrap.appendChild(p);
    div.appendChild(textWrap);

    const actionsWrap = document.createElement("div");
    actionsWrap.className = "alert-actions";

    if (isRollover) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn primary small";
      btn.textContent = "Roll Over Now";
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        const scrollState = captureScrollState();
        const kept = lockCurrentTab(1500);
        try {
          const res = await apiFetch("/savings/rollover", {
            method: "POST",
            body: JSON.stringify({}),
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok && data.snapshot) {
            renderSnapshot(data.snapshot);
            await Promise.all([loadTransactions(), loadCategoryBreakdown()]);
            setActiveTab(kept, false);
            restoreScroll(scrollState);
          } else {
            alert(formatApiError(data.detail, "Could not roll over leftover balance."));
          }
        } catch (err) {
          alert(err.message || "Rollover failed.");
        } finally {
          btn.disabled = false;
          releaseTabLock();
        }
      });
      actionsWrap.appendChild(btn);
    }

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "alert-close-btn";
    closeBtn.setAttribute("aria-label", "Dismiss tip");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => {
      dismissedAlertKeys.add(alertKey);
      div.remove();
    });
    actionsWrap.appendChild(closeBtn);

    div.appendChild(actionsWrap);
    container.appendChild(div);
  });
}

function renderBudgetPace(snap) {
  const totalIncome = Number(snap.total_income_rupees || 0);
  const totalSpent = Number(snap.total_expenses_rupees || 0);
  const rawPct = totalIncome > 0 ? (totalSpent / totalIncome) * 100 : 0;
  const clampedPct = Math.max(0, Math.min(100, Math.round(rawPct)));

  document.getElementById("budgetUsedLabel").textContent = `${formatINR(totalSpent)} spent`;
  document.getElementById("budgetPctLabel").textContent =
    totalIncome > 0 ? `${Math.round(rawPct)}% of ${formatINR(totalIncome)}` : "No income set";

  const fill = document.getElementById("budgetProgressFill");
  fill.style.width = `${clampedPct}%`;
  fill.classList.remove("steady", "warm");
  if (rawPct >= 85) {
    fill.classList.add("warm");
  } else if (rawPct > 0 && rawPct <= 65) {
    fill.classList.add("steady");
  }

  document.getElementById("budgetRemainingText").textContent =
    totalIncome > 0
      ? `Freedom left: ${formatINR(snap.current_balance_rupees)} across ${snap.days_left_in_cycle} days.`
      : "Set your monthly income to track allowance pacing.";
}

function renderCategoryBreakdown(data) {
  const container = document.getElementById("categoryBreakdownList");
  container.innerHTML = "";

  const categories = (data && data.categories) || [];
  if (categories.length === 0) {
    container.innerHTML = `<p class="hint">No expenses logged yet — every fresh start begins here.</p>`;
    return;
  }

  categories.forEach((item) => {
    const pct = Math.max(0, Math.min(100, Number(item.percentage || 0)));
    const isHighShare = pct >= 35;
    const isMidShare = !isHighShare && pct >= 20;
    const isLightShare = !isHighShare && !isMidShare && pct > 0;

    const badgeHtml = isHighShare
      ? `<span class="cat-badge focus">High Share</span>`
      : isMidShare
      ? `<span class="cat-badge watch">Steady Share</span>`
      : isLightShare
      ? `<span class="cat-badge light">Light</span>`
      : "";

    const row = document.createElement("div");
    row.className = "category-row";
    row.innerHTML = `
      <div class="category-top">
        <span class="category-label-wrap">
          <span class="cat-name"></span>
          ${badgeHtml}
        </span>
        <span>${formatINR(item.amount_rupees)} (${pct}%)</span>
      </div>
      <div class="progress-track">
        <div class="progress-fill${isHighShare ? " warm" : ""}" style="width: ${pct}%;"></div>
      </div>
    `;
    row.querySelector(".cat-name").textContent = item.category || "Other";
    container.appendChild(row);
  });
}

async function loadCategoryBreakdown() {
  const res = await apiFetch("/analytics/categories");
  if (!res.ok) return;
  const data = await res.json();
  renderCategoryBreakdown(data);
}

function renderTransactions(txs) {
  latestTransactions = Array.isArray(txs) ? txs : [];
  const list = document.getElementById("transactionsList");
  list.innerHTML = "";

  if (!txs || txs.length === 0) {
    list.innerHTML = `<p class="hint">No transactions logged yet.</p>`;
    return;
  }

  txs.forEach((tx) => {
    const item = document.createElement("div");
    item.className = "tx-item";

    const isExpense = tx.tx_type === "expense";
    const sign = isExpense ? "-" : "+";
    const amountClass = isExpense ? "expense" : "income";

    item.innerHTML = `
      <div class="tx-info">
        <span class="tx-title"></span>
        <span class="tx-meta"></span>
      </div>
      <div class="tx-right">
        <span class="tx-amount ${amountClass}">${sign}${formatINR(tx.amount_rupees)}</span>
        <button type="button" class="btn goal-btn danger delete-tx-btn">Delete</button>
      </div>
    `;

    item.querySelector(".tx-title").textContent = tx.note || tx.category || "Transaction";
    item.querySelector(".tx-meta").textContent = `${tx.category || "Other"} • ${isExpense ? "Expense" : "Income"}`;

    item.querySelector(".delete-tx-btn").addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const scrollState = captureScrollState();
      const kept = lockCurrentTab(1500);
      try {
        const res = await apiFetch(`/transactions/${tx.id}`, { method: "DELETE" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          alert(formatApiError(data.detail, "Could not delete transaction."));
          return;
        }
        if (data.snapshot) {
          renderSnapshot(data.snapshot);
        } else {
          await loadSnapshot();
        }
        await Promise.all([loadTransactions(), loadCategoryBreakdown()]);
        setActiveTab(kept, false);
        restoreScroll(scrollState);
      } catch (err) {
        alert(err.message || "Delete failed.");
      } finally {
        releaseTabLock();
      }
    });

    list.appendChild(item);
  });
}

async function loadTransactions() {
  const res = await apiFetch("/transactions");
  if (!res.ok) return;
  const txs = await res.json();
  renderTransactions(txs);
}

function renderEmergencySavingsView(snap) {
  const emergencyRupees = Number(snap.emergency_savings_rupees || 0);
  const leftoverRupees = Math.max(0, Number(snap.current_balance_rupees || 0));

  document.getElementById("emergencySavingsVal").textContent = formatINR(emergencyRupees);
  document.getElementById("savingsTabEmergencyTotal").textContent = formatINR(emergencyRupees);
  document.getElementById("savingsTabLeftoverAvailable").textContent = formatINR(leftoverRupees);

  const rolloverBtn = document.getElementById("rolloverAllBtn");
  if (rolloverBtn) {
    rolloverBtn.disabled = leftoverRupees <= 0;
  }
}

function renderRecurringBills(bills, activeTotalRupees) {
  const list = document.getElementById("recurringBillsList");
  const badge = document.getElementById("activeBillsTotalBadge");
  if (badge) {
    badge.textContent = `${formatINR(activeTotalRupees || 0)} / mo`;
  }
  if (!list) return;
  list.innerHTML = "";

  const safeBills = Array.isArray(bills) ? bills : [];
  if (safeBills.length === 0) {
    list.innerHTML = `<p class="hint">No recurring bills added yet.</p>`;
    return;
  }

  safeBills.forEach((bill) => {
    const item = document.createElement("div");
    item.className = "goal-item";
    const statusLabel = bill.is_active ? "Active (Reserved)" : "Paused";
    const toggleText = bill.is_active ? "Pause" : "Resume";

    item.innerHTML = `
      <div class="goal-top">
        <span class="bill-title-text"></span>
        <span>${formatINR(bill.amount_rupees)}</span>
      </div>
      <div class="goal-meta">Due day ${bill.day_of_month} • ${bill.category} • ${statusLabel}</div>
      <div class="goal-actions">
        <button type="button" class="btn secondary goal-btn toggle-bill-btn">${toggleText}</button>
        <button type="button" class="btn goal-btn danger delete-bill-btn">Delete</button>
      </div>
    `;
    item.querySelector(".bill-title-text").textContent = bill.title || "Recurring Bill";

    item.querySelector(".toggle-bill-btn").addEventListener("click", async () => {
      const scrollState = captureScrollState();
      const kept = lockCurrentTab(1500);
      try {
        const res = await apiFetch(`/recurring-bills/${bill.id}/toggle`, { method: "PUT" });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.snapshot) {
          renderSnapshot(data.snapshot);
          setActiveTab(kept, false);
          restoreScroll(scrollState);
        }
      } catch (err) {
        alert(err.message || "Could not toggle bill.");
      } finally {
        releaseTabLock();
      }
    });

    item.querySelector(".delete-bill-btn").addEventListener("click", async () => {
      const scrollState = captureScrollState();
      const kept = lockCurrentTab(1500);
      try {
        const res = await apiFetch(`/recurring-bills/${bill.id}`, { method: "DELETE" });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.snapshot) {
          renderSnapshot(data.snapshot);
          setActiveTab(kept, false);
          restoreScroll(scrollState);
        }
      } catch (err) {
        alert(err.message || "Could not delete bill.");
      } finally {
        releaseTabLock();
      }
    });

    list.appendChild(item);
  });
}

function renderAgeStage(snap) {
  const pill = document.getElementById("ageStageLabel");
  const tipEl = document.getElementById("ageFocusText");
  const dobInput = document.getElementById("coachDobInput");

  if (snap.age_stage_label) {
    pill.textContent = snap.age_stage_label;
    pill.style.display = "inline-block";
  } else {
    pill.style.display = "none";
  }

  if (tipEl) {
    tipEl.textContent = snap.age_focus_tip || "";
  }

  if (dobInput) {
    dobInput.value = snap.date_of_birth || "";
  }
}

function renderSnapshot(snap) {
  const targetTab = getEffectiveTab();
  latestSnapshot = snap;

  ensureSimulatorCard();
  ensureDashboardHighlights(snap);
  ensureCoachSuggestionChips();
  renderUpcomingTabFeatures(snap);
  closeSimulatorPreview(false);
  renderAgeStage(snap);

  document.getElementById("cycleLabel").textContent = snap.cycle_label || "Current Month";
  document.getElementById("dateSuggestionText").textContent =
    snap.date_suggestion || `${snap.days_left_in_cycle} days left in month`;
  document.getElementById("paceGuidanceText").textContent = snap.pace_guidance || "";
  document.getElementById("safeToSpend").textContent = formatINR(snap.safe_to_spend_today_rupees);
  document.getElementById("daysLeftHint").textContent =
    `${snap.days_left_in_cycle} days left in ${snap.month_name || "month"}`;
  document.getElementById("currentBalance").textContent = formatINR(snap.current_balance_rupees);
  document.getElementById("incomeExpenseHint").textContent =
    `Income: ${formatINR(snap.total_income_rupees)} • Spent: ${formatINR(snap.total_expenses_rupees)}`;

  renderSmartAlerts(snap.alerts);

  const goalsList = Array.isArray(snap.goals) ? snap.goals : [];
  const goalsTargetSum = goalsList.reduce((sum, g) => sum + Number(g.target_rupees || 0), 0);
  const goalsSavedSum = goalsList.reduce((sum, g) => sum + Number(g.saved_rupees || 0), 0);

  document.getElementById("totalTargetAmount").textContent = formatINR(goalsTargetSum);
  document.getElementById("goalsSavedHint").textContent =
    `Saved toward goals: ${formatINR(goalsSavedSum)}`;

  renderBudgetPace(snap);
  renderEmergencySavingsView(snap);
  renderRecurringBills(snap.recurring_bills, snap.recurring_bills_rupees);

  const goalsContainer = document.getElementById("goalsList");
  goalsContainer.innerHTML = "";

  if (goalsList.length === 0) {
    goalsContainer.innerHTML = `<p class="hint">No personal goals added yet.</p>`;
  } else {
    goalsList.forEach((goal) => {
      const goalId = goal.id;
      const item = document.createElement("div");
      const targetVal = Math.max(1, Number(goal.target_rupees || 1));
      const savedVal = Math.max(0, Number(goal.saved_rupees || 0));
      const goalPct = Math.max(0, Math.min(100, Math.round((savedVal / targetVal) * 100)));
      const remainingToTarget = Math.max(0, targetVal - savedVal);
      const isCompleted = Boolean(goal.is_completed) || goalPct >= 100;

      item.className = `goal-item${isCompleted ? " goal-completed" : ""}`;
      if (isCompleted && !celebratedGoalIds.has(String(goalId))) {
        celebratedGoalIds.add(String(goalId));
        item.classList.add("goal-celebrate-pop");
      }
      item.dataset.goalId = String(goalId);

      const doneBadge = isCompleted ? `<span class="goal-badge-done">🎉 100% Unlocked!</span>` : "";
      const celebrationBanner = isCompleted
        ? `<div class="goal-celebration-banner">✨ Goal achieved! You hit ${formatINR(goal.target_rupees)}—enjoy your milestone while keeping your cushion safe.</div>`
        : "";

      item.innerHTML = `
        <div class="goal-top">
          <span class="goal-title-text"></span>
          <span>${goalPct}% • Target: ${formatINR(goal.target_rupees)}</span>
        </div>
        ${celebrationBanner}
        <div class="goal-progress-wrap">
          <div class="progress-track">
            <div class="progress-fill${isCompleted ? " steady" : ""}" style="width: ${goalPct}%;"></div>
          </div>
        </div>
        <div class="goal-meta">
          Saved: ${formatINR(goal.saved_rupees)} • Still needed: ${formatINR(remainingToTarget)} • Monthly lock: ${formatINR(goal.locked_monthly_rupees)}
        </div>
        <div class="goal-quick-chips">
          <button type="button" class="chip-btn topup-goal-btn" data-add="200">+ ₹200</button>
          <button type="button" class="chip-btn topup-goal-btn" data-add="500">+ ₹500</button>
        </div>
        <div class="goal-actions">
          <button type="button" class="btn secondary goal-btn edit-goal-btn">Edit</button>
          <button type="button" class="btn goal-btn danger delete-goal-btn">Delete</button>
        </div>
        <form class="goal-edit-form" style="display: none;">
          <div class="field" style="grid-column: 1 / -1;">
            <label>Goal Title</label>
            <input type="text" class="edit-title" required />
          </div>
          <div class="field">
            <label>Saved for Goal (₹)</label>
            <input type="number" step="0.01" min="0" class="edit-saved" required />
          </div>
          <div class="field">
            <label>Goal Target (₹)</label>
            <input type="number" step="0.01" min="1" class="edit-target" required />
          </div>
          <div class="field" style="grid-column: 1 / -1;">
            <label>Monthly Lock (₹)</label>
            <input type="number" step="0.01" min="0" class="edit-locked" required />
          </div>
          <div class="goal-actions" style="grid-column: 1 / -1; margin-top: 2px;">
            <button type="submit" class="btn primary goal-btn save-goal-btn">Save Changes</button>
            <button type="button" class="btn secondary goal-btn cancel-edit-btn">Cancel</button>
          </div>
          <div class="goal-meta goal-feedback" style="grid-column: 1 / -1; color: #b91c1c;"></div>
        </form>
      `;

      const titleSpan = item.querySelector(".goal-title-text");
      titleSpan.textContent = goal.title || "";
      if (doneBadge) {
        titleSpan.insertAdjacentHTML("beforeend", doneBadge);
      }

      item.querySelectorAll(".topup-goal-btn").forEach((chipBtn) => {
        chipBtn.addEventListener("click", async (e) => {
          e.preventDefault();
          e.stopPropagation();
          const addAmt = parseFloat(chipBtn.getAttribute("data-add"));
          if (!addAmt || addAmt <= 0) return;
          const scrollState = captureScrollState();
          const kept = lockCurrentTab(1500);
          try {
            const res = await apiFetch(`/goals/${goalId}`, {
              method: "PUT",
              body: JSON.stringify({ add_saved_rupees: addAmt }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
              alert(formatApiError(data.detail, "Could not add to goal."));
              return;
            }
            if (data.snapshot) {
              renderSnapshot(data.snapshot);
            } else {
              await loadSnapshot();
            }
            setActiveTab(kept, false);
            restoreScroll(scrollState);
          } catch (err) {
            alert(err.message || "Top-up failed.");
          } finally {
            releaseTabLock();
          }
        });
      });

      const editTitleInput = item.querySelector(".edit-title");
      const editSavedInput = item.querySelector(".edit-saved");
      const editTargetInput = item.querySelector(".edit-target");
      const editLockedInput = item.querySelector(".edit-locked");

      editTitleInput.value = goal.title || "";
      editSavedInput.value = String(goal.saved_rupees ?? 0);
      editTargetInput.value = String(goal.target_rupees ?? 1);
      editLockedInput.value = String(goal.locked_monthly_rupees ?? 0);

      const editForm = item.querySelector(".goal-edit-form");
      const editBtn = item.querySelector(".edit-goal-btn");
      const cancelBtn = item.querySelector(".cancel-edit-btn");
      const deleteBtn = item.querySelector(".delete-goal-btn");
      const feedbackEl = item.querySelector(".goal-feedback");

      editBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const isHidden = editForm.style.display === "none";
        document.querySelectorAll(".goal-edit-form").forEach((f) => {
          f.style.display = "none";
        });
        editForm.style.display = isHidden ? "grid" : "none";
        feedbackEl.textContent = "";
      });

      cancelBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        editForm.style.display = "none";
        feedbackEl.textContent = "";
      });

      editForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        feedbackEl.textContent = "";
        const scrollState = captureScrollState();
        const kept = lockCurrentTab(1500);

        const updatedPayload = {
          title: editTitleInput.value.trim(),
          saved_rupees: parseFloat(editSavedInput.value),
          target_rupees: parseFloat(editTargetInput.value),
          locked_monthly_rupees: parseFloat(editLockedInput.value),
        };

        try {
          const res = await apiFetch(`/goals/${goalId}`, {
            method: "PUT",
            body: JSON.stringify(updatedPayload),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            feedbackEl.textContent = formatApiError(data.detail, "Could not update goal.");
            return;
          }
          if (data.snapshot) {
            renderSnapshot(data.snapshot);
          } else {
            await loadSnapshot();
          }
          setActiveTab(kept, false);
          restoreScroll(scrollState);
        } catch (err) {
          feedbackEl.textContent = err.message || "Update failed.";
        } finally {
          releaseTabLock();
        }
      });

      deleteBtn.addEventListener("click", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const scrollState = captureScrollState();
        const kept = lockCurrentTab(1500);
        try {
          const res = await apiFetch(`/goals/${goalId}`, { method: "DELETE" });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            alert(formatApiError(data.detail, "Could not delete goal."));
            return;
          }
          if (data.snapshot) {
            renderSnapshot(data.snapshot);
          } else {
            await loadSnapshot();
          }
          setActiveTab(kept, false);
          restoreScroll(scrollState);
        } catch (err) {
          alert(err.message || "Delete failed.");
        } finally {
          releaseTabLock();
        }
      });

      goalsContainer.appendChild(item);
      if (isCompleted) {
        triggerGoalSparkleBurst(item);
      }
    });
  }

  if (document.getElementById("dashboardApp").style.display !== "none") {
    setActiveTab(targetTab, false);
  }
}

async function loadSnapshot() {
  const res = await apiFetch("/snapshot");
  if (!res.ok) throw new Error("Failed to load snapshot");
  const data = await res.json();
  latestSnapshot = data;
  if (data.needs_income_setup) {
    showIncomeSetupView("", false);
    return data;
  }
  showDashboardView(true);
  renderSnapshot(data);
  return data;
}

function appendChatMessage(role, text) {
  const box = document.getElementById("chatMessages");
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  div.textContent = text;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
  return div;
}

function renderWelcomeMessage() {
  const box = document.getElementById("chatMessages");
  box.innerHTML = "";
  appendChatMessage(
    "bot",
    "Hey! Tell me what you spent today, share a purchase you're eyeing, or ask how to build stronger money independence."
  );
}

async function loadChatHistory() {
  const res = await apiFetch(`/agent/history?thread_id=${encodeURIComponent(THREAD_ID)}`);
  if (!res.ok) return;
  const data = await res.json();
  const box = document.getElementById("chatMessages");
  box.innerHTML = "";

  if (!data.messages || data.messages.length === 0) {
    renderWelcomeMessage();
    return;
  }

  data.messages.forEach((m) => {
    const uiRole = m.role === "assistant" ? "bot" : "user";
    const text = uiRole === "bot" ? extractReplyText(m.content) : m.content;
    appendChatMessage(uiRole, text);
  });
}

document.getElementById("toggleAuthMode").addEventListener("click", () => {
  isSignupMode = !isSignupMode;
  document.getElementById("authTitle").textContent = isSignupMode
    ? "Create Your PocketPulse Account"
    : "Log In to PocketPulse";
  document.getElementById("authSubmitBtn").textContent = isSignupMode ? "Sign Up" : "Log In";
  document.getElementById("toggleAuthMode").textContent = isSignupMode
    ? "Already have an account? Log In"
    : "Need an account? Sign Up";
  document.getElementById("nameField").style.display = isSignupMode ? "flex" : "none";
  document.getElementById("dobField").style.display = isSignupMode ? "flex" : "none";
  const confirmField = document.getElementById("confirmPasswordField");
  const confirmInput = document.getElementById("authConfirmPassword");
  confirmField.style.display = isSignupMode ? "flex" : "none";
  confirmInput.required = isSignupMode;
  confirmInput.value = "";
  document.getElementById("authStatus").textContent = "";
});

document.getElementById("authForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const statusEl = document.getElementById("authStatus");
  statusEl.textContent = "";

  const email = document.getElementById("authEmail").value.trim();
  const password = document.getElementById("authPassword").value;

  if (isSignupMode) {
    const confirmPassword = document.getElementById("authConfirmPassword").value;
    if (password !== confirmPassword) {
      statusEl.textContent = "Passwords do not match.";
      return;
    }
  }

  const dobVal = document.getElementById("authDob").value.trim();
  const endpoint = isSignupMode ? "/auth/signup" : "/auth/login";
  const body = isSignupMode
    ? {
        name: document.getElementById("authName").value.trim() || "Student",
        email,
        password,
        ...(dobVal ? { date_of_birth: dobVal } : {}),
      }
    : { email, password };

  try {
    const res = await fetch(`${API_BASE}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      statusEl.textContent = formatApiError(data.detail, "Authentication failed.");
      return;
    }
    setToken(data.access_token);
    activeTab = "dashboard";
    releaseTabLock();
    tabGuardUntil = 0;
    isMenuOpen = true;
    const snap = await loadSnapshot();
    if (!snap.needs_income_setup) {
      await Promise.all([loadTransactions(), loadCategoryBreakdown(), loadChatHistory()]);
    }
  } catch (err) {
    statusEl.textContent = err.message;
  }
});

document.getElementById("saveDobBtn").addEventListener("click", async () => {
  const dobInput = document.getElementById("coachDobInput");
  const statusEl = document.getElementById("dobStatusText");
  statusEl.textContent = "";
  const scrollState = captureScrollState();
  const kept = lockCurrentTab(1500);

  const date_of_birth = dobInput.value.trim() || null;
  try {
    const res = await apiFetch("/profile/dob", {
      method: "PUT",
      body: JSON.stringify({ date_of_birth }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      statusEl.textContent = formatApiError(data.detail, "Could not update DOB.");
      return;
    }
    renderSnapshot(data);
    setActiveTab(kept, false);
    restoreScroll(scrollState);
    statusEl.textContent = data.age !== null ? `Updated (${data.age} yrs)` : "Cleared";
  } catch (err) {
    statusEl.textContent = err.message || "Update failed.";
  } finally {
    releaseTabLock();
  }
});

document.getElementById("incomeForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const statusEl = document.getElementById("incomeStatus");
  statusEl.textContent = "";

  const monthly_income_rupees = parseFloat(document.getElementById("monthlyIncomeInput").value);
  if (!monthly_income_rupees || monthly_income_rupees <= 0) {
    statusEl.textContent = "Please enter a valid monthly income amount.";
    return;
  }

  try {
    const res = await apiFetch("/income", {
      method: "PUT",
      body: JSON.stringify({ monthly_income_rupees }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      statusEl.textContent = formatApiError(data.detail, "Could not save monthly income.");
      return;
    }
    showDashboardView(true);
    renderSnapshot(data);
    await Promise.all([loadTransactions(), loadCategoryBreakdown(), loadChatHistory()]);
  } catch (err) {
    statusEl.textContent = err.message;
  }
});

document.getElementById("editIncomeBtn").addEventListener("click", async () => {
  const res = await apiFetch("/snapshot");
  if (!res.ok) return;
  const snap = await res.json();
  latestSnapshot = snap;
  showIncomeSetupView(snap.monthly_income_rupees || "", true);
});

document.getElementById("logoutBtn").addEventListener("click", () => {
  stopVoiceReply();
  setToken(null);
  latestSnapshot = null;
  releaseTabLock();
  tabGuardUntil = 0;
  showAuthView();
});

document.getElementById("clearChatBtn").addEventListener("click", async () => {
  stopVoiceReply();
  const scrollState = captureScrollState();
  const kept = lockCurrentTab(1500);
  const res = await apiFetch(`/agent/history?thread_id=${encodeURIComponent(THREAD_ID)}`, {
    method: "DELETE",
  });
  if (res.ok) {
    renderWelcomeMessage();
    setActiveTab(kept, false);
    restoreScroll(scrollState);
  }
  releaseTabLock();
});

document.getElementById("txForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const statusEl = document.getElementById("txStatus");
  statusEl.textContent = "";
  const scrollState = captureScrollState();
  const kept = lockCurrentTab(1500);

  const tx_type = document.getElementById("txType").value;
  const amount_rupees = parseFloat(document.getElementById("txAmount").value);
  const categoryVal = document.getElementById("txCategory").value;
  const note = document.getElementById("txNote").value.trim();

  const payload = {
    tx_type,
    amount_rupees,
    note,
    ...(categoryVal ? { category: categoryVal } : {}),
  };

  try {
    const res = await apiFetch("/transactions", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error("Could not save transaction");
    document.getElementById("txAmount").value = "";
    document.getElementById("txNote").value = "";
    statusEl.textContent = "Saved! Updating Safe-to-Spend...";
    await Promise.all([loadSnapshot(), loadTransactions(), loadCategoryBreakdown()]);
    setActiveTab(kept, false);
    restoreScroll(scrollState);
    statusEl.textContent = "Updated.";
  } catch (err) {
    statusEl.textContent = err.message;
    setActiveTab(kept, false);
    restoreScroll(scrollState);
  } finally {
    releaseTabLock();
  }
});

document.getElementById("goalForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const scrollState = captureScrollState();
  const kept = lockCurrentTab(1500);

  const title = document.getElementById("goalTitle").value.trim();
  const target_rupees = parseFloat(document.getElementById("goalTarget").value);
  const locked_monthly_rupees = parseFloat(document.getElementById("goalLocked").value);
  const target_date = computeTargetDateISO(target_rupees, locked_monthly_rupees);

  try {
    const res = await apiFetch("/goals", {
      method: "POST",
      body: JSON.stringify({
        title,
        target_rupees,
        locked_monthly_rupees,
        target_date,
      }),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      alert(formatApiError(errData.detail, "Could not add goal."));
      return;
    }
    document.getElementById("goalTitle").value = "";
    document.getElementById("goalTarget").value = "";
    document.getElementById("goalLocked").value = "";
    await loadSnapshot();
    setActiveTab(kept, false);
    restoreScroll(scrollState);
  } catch (err) {
    alert(err.message || "Error adding goal.");
    setActiveTab(kept, false);
    restoreScroll(scrollState);
  } finally {
    releaseTabLock();
  }
});

document.getElementById("emergencyDepositForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const statusEl = document.getElementById("emergencyDepositStatus");
  statusEl.textContent = "";
  const scrollState = captureScrollState();
  const kept = lockCurrentTab(1500);

  const amount_rupees = parseFloat(document.getElementById("emergencyDepositInput").value);
  const note = document.getElementById("emergencyDepositNote").value.trim();

  if (!amount_rupees || amount_rupees <= 0) {
    statusEl.textContent = "Enter a valid amount greater than ₹0.";
    releaseTabLock();
    return;
  }

  try {
    const res = await apiFetch("/savings/deposit", {
      method: "POST",
      body: JSON.stringify({ amount_rupees, note: note || null }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      statusEl.textContent = formatApiError(data.detail, "Could not add to emergency savings.");
      return;
    }
    document.getElementById("emergencyDepositInput").value = "";
    document.getElementById("emergencyDepositNote").value = "";
    statusEl.textContent = `Added ${formatINR(amount_rupees)} to emergency savings.`;
    renderSnapshot(data);
    await Promise.all([loadTransactions(), loadCategoryBreakdown()]);
    setActiveTab(kept, false);
    restoreScroll(scrollState);
  } catch (err) {
    statusEl.textContent = err.message || "Request failed.";
    setActiveTab(kept, false);
    restoreScroll(scrollState);
  } finally {
    releaseTabLock();
  }
});

document.getElementById("rolloverForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const statusEl = document.getElementById("rolloverStatus");
  statusEl.textContent = "";
  const scrollState = captureScrollState();
  const kept = lockCurrentTab(1500);

  const rawVal = document.getElementById("rolloverAmountInput").value.trim();
  const payload = rawVal ? { amount_rupees: parseFloat(rawVal) } : {};

  try {
    const res = await apiFetch("/savings/rollover", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      statusEl.textContent = formatApiError(data.detail, "Could not roll over leftover balance.");
      return;
    }
    document.getElementById("rolloverAmountInput").value = "";
    statusEl.textContent = `Rolled over ${formatINR(data.rolled_over_rupees)} into emergency savings.`;
    if (data.snapshot) {
      renderSnapshot(data.snapshot);
    }
    await Promise.all([loadTransactions(), loadCategoryBreakdown()]);
    setActiveTab(kept, false);
    restoreScroll(scrollState);
  } catch (err) {
    statusEl.textContent = err.message || "Rollover failed.";
    setActiveTab(kept, false);
    restoreScroll(scrollState);
  } finally {
    releaseTabLock();
  }
});

document.getElementById("billForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const statusEl = document.getElementById("billStatus");
  statusEl.textContent = "";
  const scrollState = captureScrollState();
  const kept = lockCurrentTab(1500);

  const title = document.getElementById("billTitle").value.trim();
  const amount_rupees = parseFloat(document.getElementById("billAmount").value);
  const day_of_month = parseInt(document.getElementById("billDay").value, 10) || 1;
  const category = document.getElementById("billCategory").value;

  try {
    const res = await apiFetch("/recurring-bills", {
      method: "POST",
      body: JSON.stringify({ title, amount_rupees, day_of_month, category }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      statusEl.textContent = formatApiError(data.detail, "Could not add recurring bill.");
      return;
    }
    document.getElementById("billTitle").value = "";
    document.getElementById("billAmount").value = "";
    document.getElementById("billDay").value = "";
    statusEl.textContent = "Recurring bill added.";
    if (data.snapshot) {
      renderSnapshot(data.snapshot);
    }
    setActiveTab(kept, false);
    restoreScroll(scrollState);
  } catch (err) {
    statusEl.textContent = err.message || "Request failed.";
    setActiveTab(kept, false);
    restoreScroll(scrollState);
  } finally {
    releaseTabLock();
  }
});

document.getElementById("chatForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("chatInput");
  const message = input.value.trim();
  if (!message) return;

  const shouldSpeakReply = lastInputWasVoice;
  lastInputWasVoice = false;
  stopVoiceReply();

  const scrollState = captureScrollState();
  const kept = lockCurrentTab(1600);
  input.value = "";
  appendChatMessage("user", message);
  const thinkingMsg = appendChatMessage("bot", "Thinking...");
  setActiveTab(kept, false);
  restoreScroll(scrollState);

  try {
    const res = await apiFetch("/agent/chat", {
      method: "POST",
      body: JSON.stringify({ thread_id: THREAD_ID, message }),
    });
    if (!res.ok) throw new Error("Coach request failed");
    const data = await res.json();
    const replyText = extractReplyText(data.reply);
    thinkingMsg.textContent = replyText;

    if (shouldSpeakReply) {
      speakCoachReply(replyText);
    }

    if (data.snapshot) {
      renderSnapshot(data.snapshot);
    } else {
      await loadSnapshot();
    }
    await Promise.all([loadTransactions(), loadCategoryBreakdown()]);
    setActiveTab(kept, false);
    restoreScroll(scrollState);
    input.focus({ preventScroll: true });
  } catch (err) {
    thinkingMsg.textContent = `Error: ${err.message}`;
    setActiveTab(kept, false);
    restoreScroll(scrollState);
    input.focus({ preventScroll: true });
  } finally {
    releaseTabLock();
  }
});

(async function init() {
  ensureCoachSuggestionChips();
  if (!getToken()) {
    showAuthView();
    return;
  }
  try {
    const snap = await loadSnapshot();
    if (!snap.needs_income_setup) {
      await Promise.all([loadTransactions(), loadCategoryBreakdown(), loadChatHistory()]);
    }
  } catch {
    showAuthView();
  }
})();