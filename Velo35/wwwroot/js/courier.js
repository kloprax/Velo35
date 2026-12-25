/* ==========================================================================
   VELO35 - DAĞITICI (KURYE) PANELİ JAVASCRIPT (js/courier.js)
   courier.html oturum, tüm filo araç seçimiyle dağıtıma çıkış, açık sefer
   üstlenme, aktif sefer haritası, Sıradaki Durak kartı, kapıdan alım görevleri,
   ADB Havalimanı devri ve PIN doğrulamalı teslimat işlemlerini yönetir.
   ========================================================================== */

const API_BASE = "";
const THEME_STORAGE_KEY = "velo35_theme";
const TOKEN_STORAGE_KEY = "velo35_jwt_token";
const KONAK_HUB_COORDS = [38.4192, 27.1287];

const CORRIDOR_COLORS = {
  North: "#2563EB",
  South: "#EA580C",
  Central: "#334155",
  East: "#059669",
  West: "#7C3AED"
};

const FAILURE_REASONS = [
  "Alıcı adreste yok",
  "Telefon cevapsız",
  "Adres eksik / hatalı",
  "Alıcı reddetti"
];

let currentCourier = null;
let allVisibleRoutes = [];
let pendingPickups = [];
let pendingOverview = null;
let selectedRouteId = null;

// Dağıtıma Çık konsolu durumları
let selectedVehicleId = null; // null = Otomatik En Uygun Araç
let activeCorridorFilter = "ALL"; // ALL | North | South | Central | East | West
let selectedShipmentIds = new Set();
let hasAutoInitializedSelection = false;
let initialTabChosen = false;
let isDispatchSubmitting = false;

function formatAirCityCourier(code) {
  const map = {
    IST: "İstanbul", ESB: "Ankara", AYT: "Antalya", ADB: "İzmir",
    BJV: "Muğla (Bodrum)", DLM: "Muğla (Dalaman)", TZX: "Trabzon",
    COV: "Adana / Mersin", GZT: "Gaziantep", DIY: "Diyarbakır",
    VAN: "Van", ASR: "Kayseri", ERZ: "Erzurum", SZF: "Samsun"
  };
  const key = String(code || "").trim().toUpperCase();
  return map[key] || key || "Şehir dışı";
}

let courierMap = null;
let courierLayerGroup = null;
let stopMarkersById = new Map();

// Brifing sesli okuma (Azure Neural TTS öncelikli, tarayıcı Web Speech yedekli) durumu
let currentBriefingText = "";
let currentBriefRouteId = null;
let isSpeakingBrief = false;
let briefAudioEl = null;
let briefAudioAbort = null;
const briefAudioCache = new Map();

function escapeHtml(text) {
  if (text === null || text === undefined) return "";
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatCorridor(corridor) {
  const map = { Central: "Merkez", North: "Kuzey", East: "Doğu", South: "Güney", West: "Batı" };
  return map[corridor] || corridor || "—";
}

function formatStatus(status) {
  const map = {
    PendingApproval: "Onay Bekliyor",
    Received: "Alındı",
    InTransit: "Şubeye İade",
    OutForDelivery: "Dağıtımda",
    Delivered: "Teslim Edildi",
    Cancelled: "İptal Edildi"
  };
  return map[status] || status || "—";
}

function formatStopStatus(stop) {
  if (stop?.isAirportHandedOver) return "ADB Uçuşa Verildi";
  if (stop?.airCargoDestinationCode && stop?.status === "InTransit") return "Aktarmada (ADB)";
  if (stop?.status === "InTransit" && Number(stop.deliveryAttemptCount || 0) >= 2) {
    return "Şubede Bekliyor (2/2)";
  }
  return formatStatus(stop?.status);
}

function stopBadgeClass(stop) {
  if (stop?.status === "Delivered" || stop?.isAirportHandedOver) return "badge-success";
  if (stop?.airCargoDestinationCode && stop?.status === "InTransit") return "badge-info";
  if (stop?.status === "InTransit" && Number(stop.deliveryAttemptCount || 0) >= 2) return "badge-error";
  if (stop?.status === "InTransit") return "badge-warn";
  if (stop?.status === "Cancelled") return "badge-error";
  if (stop?.status === "OutForDelivery") return "badge-dark";
  return "";
}

function isStopCompleted(stop) {
  return stop?.status === "Delivered" || Boolean(stop?.isAirportHandedOver);
}

function isStopPendingAction(stop) {
  if (!stop || stop.status === "Delivered" || stop.status === "Cancelled" || stop.isAirportHandedOver) {
    return false;
  }
  if (stop.status === "OutForDelivery") return true;
  if (Boolean(stop.airCargoDestinationCode) && stop.status === "InTransit") return true;
  return false;
}

function isStopReturnedToHub(stop) {
  return stop?.status === "InTransit" && !stop?.isAirportHandedOver && !stop?.airCargoDestinationCode;
}

function formatPackageType(pkg) {
  const map = { Envelope: "Zarf", Box: "Koli", Pallet: "Palet" };
  return map[pkg] || pkg || "Koli";
}

function formatVehicleType(type) {
  const map = { Motorcycle: "Motokurye", Van: "Panelvan", Truck: "Kamyonet", Refrigerated: "Frigorifik", SecureCourier: "Özel Sevk" };
  return map[type] || type || "—";
}

const TURKEY_TIME_ZONE = "Europe/Istanbul";
const TURKEY_DATE_FORMATTER = typeof Intl !== "undefined" && Intl.DateTimeFormat
  ? new Intl.DateTimeFormat("tr-TR", {
      timeZone: TURKEY_TIME_ZONE,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    })
  : null;

function parseUtcDate(value) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;

  const raw = String(value).trim();
  if (!raw) return null;

  let normalized = raw;
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(normalized)) {
    normalized = normalized.replace(" ", "T");
    if (!/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(normalized)) {
      normalized += "Z";
    }
  }

  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatDate(isoString) {
  const date = parseUtcDate(isoString);
  if (!date) return "—";

  if (TURKEY_DATE_FORMATTER) {
    try {
      const parts = TURKEY_DATE_FORMATTER.formatToParts(date);
      const get = (type) => parts.find((p) => p.type === type)?.value || "";
      const day = get("day");
      const month = get("month");
      const year = get("year");
      const hour = get("hour") === "24" ? "00" : get("hour");
      const minute = get("minute");
      if (day && month && year && hour && minute) {
        return `${day}.${month}.${year} ${hour}:${minute}`;
      }
    } catch {
      // UTC+3 yedeğine düş
    }
  }

  const trDate = new Date(date.getTime() + 3 * 60 * 60 * 1000);
  const day = String(trDate.getUTCDate()).padStart(2, "0");
  const month = String(trDate.getUTCMonth() + 1).padStart(2, "0");
  const year = trDate.getUTCFullYear();
  const hours = String(trDate.getUTCHours()).padStart(2, "0");
  const minutes = String(trDate.getUTCMinutes()).padStart(2, "0");
  return `${day}.${month}.${year} ${hours}:${minutes}`;
}

function showToast(message, type = "info") {
  const container = document.getElementById("toast-container");
  if (!container) return;

  const toast = document.createElement("div");
  toast.className = `toast${type === "success" ? " toast-success" : type === "error" ? " toast-error" : ""}`;
  toast.setAttribute("role", "status");

  const span = document.createElement("span");
  span.textContent = message;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.textContent = "×";
  closeBtn.setAttribute("aria-label", "Bildirimi kapat");
  closeBtn.style.fontSize = "1.1rem";
  closeBtn.style.lineHeight = "1";
  closeBtn.addEventListener("click", () => toast.remove());

  toast.appendChild(span);
  toast.appendChild(closeBtn);
  container.appendChild(toast);

  setTimeout(() => {
    if (toast.isConnected) toast.remove();
  }, 5000);
}

async function authFetch(path, options = {}, requiresAuth = true) {
  const headers = { ...(options.headers || {}) };
  if (requiresAuth) {
    const token = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (token) headers["Authorization"] = `Bearer ${token}`;
  }

  try {
    const response = await fetch(`${API_BASE}${path}`, { ...options, headers });
    if (response.status === 401 && requiresAuth) {
      handleLogout();
      throw new Error("Oturum süreniz doldu, lütfen tekrar giriş yapın.");
    }

    let data = null;
    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      data = await response.json();
    }

    if (!response.ok) {
      throw new Error((data && data.message) ? data.message : `İşlem başarısız oldu (Kod: ${response.status}).`);
    }

    return data;
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error("Sunucuya ulaşılamadı. Bağlantınızı kontrol edin.");
    }
    throw err;
  }
}

/* --------------------------------------------------------------------------
   TEMA
   -------------------------------------------------------------------------- */
function initTheme() {
  const toggleBtn = document.getElementById("theme-toggle");
  const sunIcon = document.getElementById("theme-icon-sun");
  const moonIcon = document.getElementById("theme-icon-moon");

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    sunIcon?.classList.toggle("hidden", theme === "dark");
    moonIcon?.classList.toggle("hidden", theme !== "dark");
  }

  const saved = localStorage.getItem(THEME_STORAGE_KEY);
  const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  applyTheme(saved || (prefersDark ? "dark" : "light"));

  toggleBtn?.addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme");
    const next = cur === "dark" ? "light" : "dark";
    localStorage.setItem(THEME_STORAGE_KEY, next);
    applyTheme(next);
  });
}

/* --------------------------------------------------------------------------
   OTURUM VE ÇIKIŞ (Tek giriş noktası: panel.html)
   -------------------------------------------------------------------------- */
function handleLogout() {
  stopBriefingSpeech();
  localStorage.removeItem(TOKEN_STORAGE_KEY);
  currentCourier = null;
  allVisibleRoutes = [];
  pendingPickups = [];
  pendingOverview = null;
  selectedRouteId = null;
  window.location.replace("panel.html");
}

function initSessionControls() {
  document.getElementById("courier-logout-btn")?.addEventListener("click", () => handleLogout());
}

async function checkSessionOnLoad() {
  const token = localStorage.getItem(TOKEN_STORAGE_KEY);
  if (!token) {
    window.location.replace("panel.html");
    return;
  }

  try {
    const user = await authFetch("/api/auth/me", { method: "GET" }, true);
    if (user.role !== "Courier") {
      window.location.replace("panel.html");
      return;
    }
    enterCourierDashboard(user);
  } catch {
    handleLogout();
  }
}

async function enterCourierDashboard(user) {
  currentCourier = { ...user, id: Number(user.id) };
  document.getElementById("courier-display-name").textContent = currentCourier.fullName || currentCourier.email;
  document.getElementById("courier-user-bar")?.classList.remove("hidden");
  document.getElementById("courier-dashboard")?.classList.remove("hidden");

  await loadCourierData(false);
}

/* --------------------------------------------------------------------------
   SEKMELER
   -------------------------------------------------------------------------- */
function setCourierTab(target) {
  const buttons = document.querySelectorAll("[data-ctab]");
  const panels = [
    document.getElementById("ctab-active"),
    document.getElementById("ctab-dispatch"),
    document.getElementById("ctab-pickups"),
    document.getElementById("ctab-completed")
  ];

  buttons.forEach((b) => {
    const active = b.getAttribute("data-ctab") === target;
    b.classList.toggle("is-active", active);
    b.setAttribute("aria-selected", active ? "true" : "false");
  });

  panels.forEach((p) => {
    if (!p) return;
    p.classList.toggle("hidden", p.id !== `ctab-${target}`);
  });

  if (target === "active") {
    refreshCourierMapLayout();
  } else {
    stopBriefingSpeech();
  }
}

function initTabs() {
  document.querySelectorAll("[data-ctab]").forEach((btn) => {
    btn.addEventListener("click", () => setCourierTab(btn.getAttribute("data-ctab") || "active"));
  });
  document.getElementById("courier-goto-dispatch-btn")?.addEventListener("click", () => setCourierTab("dispatch"));
  document.getElementById("courier-goto-pickups-btn")?.addEventListener("click", () => setCourierTab("pickups"));
  document.getElementById("courier-back-active-btn")?.addEventListener("click", () => setCourierTab("active"));
  document.getElementById("courier-refresh-btn")?.addEventListener("click", () => loadCourierData(true));
}

/* --------------------------------------------------------------------------
   HARİTA
   -------------------------------------------------------------------------- */
function getCorridorColor(corridor) {
  return CORRIDOR_COLORS[corridor] || "#18181B";
}

function ensureCourierMap() {
  const container = document.getElementById("courier-map");
  if (!container) return null;

  if (typeof window.L === "undefined") {
    container.innerHTML = `<div style="display:flex; align-items:center; justify-content:center; height:100%; padding:20px; text-align:center; color:var(--text-muted); font-size:0.86rem;">Harita yüklenemedi. Durak listesi ve Google Haritalar navigasyonu aktif olarak kullanılabilir.</div>`;
    return null;
  }

  if (!courierMap) {
    courierMap = window.L.map(container, { center: KONAK_HUB_COORDS, zoom: 11, zoomControl: true });
    window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 19
    }).addTo(courierMap);
    courierLayerGroup = window.L.layerGroup().addTo(courierMap);
  }

  return courierMap;
}

function refreshCourierMapLayout() {
  setTimeout(() => {
    if (!courierMap) return;
    courierMap.invalidateSize();
    const myActive = getMyActiveRoutes();
    const route = myActive.find((r) => r.id === selectedRouteId) || myActive[0] || null;
    if (route) renderActiveRouteMap(route);
  }, 80);
}

function buildGoogleMapsUrl(route) {
  const pendingStops = (route?.stops || []).filter(isStopPendingAction);
  const stops = pendingStops.length > 0 ? pendingStops : (route?.stops || []);
  if (stops.length === 0) return null;

  const origin = `${KONAK_HUB_COORDS[0]},${KONAK_HUB_COORDS[1]}`;
  const dest = `${stops[stops.length - 1].latitude},${stops[stops.length - 1].longitude}`;
  const waypoints = stops.slice(0, -1).map((s) => `${s.latitude},${s.longitude}`).join("|");
  let url = `https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(dest)}`;
  if (waypoints) url += `&waypoints=${encodeURIComponent(waypoints)}`;
  return url;
}

/* --------------------------------------------------------------------------
   SEFER BRİFİNGİ & SESLİ OKUMA (Web Speech API - tr-TR)
   -------------------------------------------------------------------------- */
function isSpeechSupported() {
  return typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.SpeechSynthesisUtterance === "function";
}

function pickTurkishVoice() {
  if (!isSpeechSupported()) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  const trVoices = voices.filter((v) => String(v.lang || "").toLowerCase().startsWith("tr"));
  if (trVoices.length === 0) return null;
  const preferredTokens = ["emel online", "natural", "emel", "yelda", "google", "microsoft"];
  for (const token of preferredTokens) {
    const match = trVoices.find((v) => String(v.name || "").toLowerCase().includes(token));
    if (match) return match;
  }
  return trVoices[0];
}

function formatBriefingForSpeech(text) {
  return String(text || "")
    .replace(/\bkg\b/gi, "kilogram")
    .replace(/\bkm\b/gi, "kilometre")
    .replace(/\bdk\b/gi, "dakika")
    .replace(/\bADB\b/g, "Adnan Menderes Havalimanı");
}

function updateSpeakButtonUi(speaking, loading = false) {
  const btn = document.getElementById("courier-brief-speak-btn");
  const label = document.getElementById("courier-brief-speak-label");
  if (!btn) return;
  const playIcon = btn.querySelector(".speak-icon-play");
  const stopIcon = btn.querySelector(".speak-icon-stop");

  btn.classList.toggle("is-speaking", speaking);
  btn.setAttribute("aria-pressed", speaking ? "true" : "false");
  btn.disabled = loading;
  playIcon?.classList.toggle("hidden", speaking);
  stopIcon?.classList.toggle("hidden", !speaking);
  if (label) label.textContent = loading ? "Hazırlanıyor..." : (speaking ? "Durdur" : "Sesli Dinle");
}

function stopBriefingSpeech() {
  if (briefAudioAbort) {
    try { briefAudioAbort.abort(); } catch {}
    briefAudioAbort = null;
  }
  if (briefAudioEl) {
    try {
      briefAudioEl.pause();
      briefAudioEl.currentTime = 0;
    } catch {}
    briefAudioEl = null;
  }
  if (isSpeechSupported()) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Tarayıcı iptal hatası sessizce geçilir
    }
  }
  isSpeakingBrief = false;
  updateSpeakButtonUi(false, false);
}

function speakBriefingWithBrowserFallback() {
  if (!isSpeechSupported() || !currentBriefingText) {
    isSpeakingBrief = false;
    updateSpeakButtonUi(false, false);
    return;
  }
  try {
    window.speechSynthesis.cancel();
  } catch {}

  const utterance = new window.SpeechSynthesisUtterance(formatBriefingForSpeech(currentBriefingText));
  utterance.lang = "tr-TR";
  utterance.rate = 0.98;
  utterance.pitch = 1.0;

  const voice = pickTurkishVoice();
  if (voice) utterance.voice = voice;

  utterance.onstart = () => {
    isSpeakingBrief = true;
    updateSpeakButtonUi(true, false);
  };
  utterance.onend = () => {
    isSpeakingBrief = false;
    updateSpeakButtonUi(false, false);
  };
  utterance.onerror = () => {
    isSpeakingBrief = false;
    updateSpeakButtonUi(false, false);
  };

  isSpeakingBrief = true;
  updateSpeakButtonUi(true, false);
  window.speechSynthesis.speak(utterance);
}

async function playBriefingAudioUrl(url) {
  const audio = new Audio(url);
  briefAudioEl = audio;
  audio.onended = () => {
    if (briefAudioEl === audio) {
      briefAudioEl = null;
      isSpeakingBrief = false;
      updateSpeakButtonUi(false, false);
    }
  };
  audio.onerror = () => {
    if (briefAudioEl === audio) {
      briefAudioEl = null;
      speakBriefingWithBrowserFallback();
    }
  };
  isSpeakingBrief = true;
  updateSpeakButtonUi(true, false);
  await audio.play();
}

async function toggleBriefingSpeech() {
  if (isSpeakingBrief) {
    stopBriefingSpeech();
    return;
  }
  if (!currentBriefingText) return;

  if (!currentBriefRouteId) {
    speakBriefingWithBrowserFallback();
    return;
  }

  const cacheKey = `${currentBriefRouteId}|${currentBriefingText}`;
  if (briefAudioCache.has(cacheKey)) {
    try {
      await playBriefingAudioUrl(briefAudioCache.get(cacheKey));
      return;
    } catch {
      briefAudioCache.delete(cacheKey);
    }
  }

  const token = localStorage.getItem(TOKEN_STORAGE_KEY);
  const controller = new AbortController();
  briefAudioAbort = controller;
  updateSpeakButtonUi(false, true);

  try {
    const resp = await fetch(`${API_BASE}/api/routes/${currentBriefRouteId}/brief-audio`, {
      method: "GET",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: controller.signal
    });
    if (briefAudioAbort !== controller) return;
    briefAudioAbort = null;

    if (resp.ok && (resp.headers.get("content-type") || "").includes("audio")) {
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      briefAudioCache.set(cacheKey, url);
      await playBriefingAudioUrl(url);
      return;
    }
  } catch (err) {
    if (err?.name === "AbortError") return;
  } finally {
    if (briefAudioAbort === controller) briefAudioAbort = null;
  }

  speakBriefingWithBrowserFallback();
}

function initBriefingSpeech() {
  const btn = document.getElementById("courier-brief-speak-btn");
  btn?.addEventListener("click", toggleBriefingSpeech);

  if (isSpeechSupported()) {
    try {
      window.speechSynthesis.getVoices();
      window.speechSynthesis.onvoiceschanged = () => {
        window.speechSynthesis.getVoices();
      };
    } catch {}
  }

  window.addEventListener("beforeunload", stopBriefingSpeech);
}

function renderActiveBriefing(route) {
  const card = document.getElementById("courier-brief-card");
  const textEl = document.getElementById("courier-brief-text");
  const speakBtn = document.getElementById("courier-brief-speak-btn");
  if (!card || !textEl) return;

  const brief = String(route?.aiDispatchBrief || "").trim();
  const routeId = route?.id || null;
  if (brief !== currentBriefingText || routeId !== currentBriefRouteId) {
    stopBriefingSpeech();
  }
  currentBriefingText = brief;
  currentBriefRouteId = routeId;

  if (!brief) {
    textEl.textContent = "";
    card.classList.add("hidden");
    return;
  }

  textEl.textContent = brief;
  card.classList.remove("hidden");
  speakBtn?.classList.remove("hidden");
}

function renderActiveRouteMap(route) {
  const titleEl = document.getElementById("cmap-title");
  const metaEl = document.getElementById("cmap-meta");
  const gmapsLink = document.getElementById("cmap-gmaps-link");

  if (titleEl) titleEl.textContent = `${route.dispatchCode} · ${formatCorridor(route.corridor)} Koridoru`;
  if (metaEl) metaEl.textContent = `${route.vehiclePlate} (${route.vehicleModel}) · ${route.totalDistanceKm} km · ~${route.estimatedDurationMinutes} dk · ${route.totalWeightKg ?? 0} kg`;

  if (gmapsLink) {
    const url = buildGoogleMapsUrl(route);
    if (url) {
      gmapsLink.href = url;
      gmapsLink.classList.remove("hidden");
    } else {
      gmapsLink.classList.add("hidden");
    }
  }

  const map = ensureCourierMap();
  if (!map || !courierLayerGroup) return;

  courierLayerGroup.clearLayers();
  stopMarkersById.clear();

  const hubIcon = window.L.divIcon({
    className: "",
    html: `<div class="velo-map-hub">HUB · KONAK</div>`,
    iconSize: [96, 26],
    iconAnchor: [48, 13]
  });
  courierLayerGroup.addLayer(window.L.marker(KONAK_HUB_COORDS, { icon: hubIcon }).bindPopup("<strong>Velo35 Konak Merkez Hub</strong>"));

  const color = getCorridorColor(route.corridor);
  const path = Array.isArray(route.routePath) && route.routePath.length > 1
    ? route.routePath
    : [KONAK_HUB_COORDS, ...(route.stops || []).map((s) => [s.latitude, s.longitude])];

  courierLayerGroup.addLayer(window.L.polyline(path, { color: "#FFFFFF", weight: 7.5, opacity: 0.72 }));
  courierLayerGroup.addLayer(window.L.polyline(path, { color, weight: 4.5, opacity: 0.96 }));

  const bounds = [KONAK_HUB_COORDS, ...path];
  (route.stops || []).forEach((stop) => {
    const isDone = isStopCompleted(stop);
    const isReturned = isStopReturnedToHub(stop);
    const bg = isDone ? "#15803D" : isReturned ? "#D97706" : color;
    const label = isDone ? "✓" : isReturned ? "!" : String(stop.sequence);

    const icon = window.L.divIcon({
      className: "",
      html: `<div class="velo-map-pin" style="background:${bg};">${label}</div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      popupAnchor: [0, -14]
    });

    const marker = window.L.marker([stop.latitude, stop.longitude], { icon }).bindPopup(`
      <div style="min-width:195px; font-family:Inter,sans-serif; line-height:1.45;">
        <strong>${stop.sequence}. Durak · ${escapeHtml(stop.trackingCode)}</strong><br>
        <span>${escapeHtml(stop.recipientName)}</span><br>
        <small>${escapeHtml(stop.district)} — ${escapeHtml(stop.streetAddress || "Adres belirtilmedi")}</small><br>
        <small>${escapeHtml(formatPackageType(stop.packageType))} · ${stop.weightKg} kg · ${escapeHtml(formatStopStatus(stop))}</small>
      </div>
    `);
    courierLayerGroup.addLayer(marker);
    stopMarkersById.set(stop.shipmentId, marker);
    bounds.push([stop.latitude, stop.longitude]);
  });

  if (bounds.length > 1) {
    map.fitBounds(bounds, { padding: [36, 36], maxZoom: 14 });
  } else {
    map.setView(KONAK_HUB_COORDS, 12);
  }
}

/* --------------------------------------------------------------------------
   VERİ YÜKLEME VE DURUM BÖLÜMLEME
   -------------------------------------------------------------------------- */
function getMyActiveRoutes() {
  const uid = currentCourier?.id;
  return allVisibleRoutes.filter((r) => !r.isCompleted && Number(r.assignedCourierId) === uid);
}

function getOpenRoutes() {
  return allVisibleRoutes.filter((r) => !r.isCompleted && !r.assignedCourierId);
}

function getMyCompletedRoutes() {
  const uid = currentCourier?.id;
  return allVisibleRoutes.filter((r) => r.isCompleted && Number(r.assignedCourierId) === uid);
}

function getReadyShipments() {
  return Array.isArray(pendingOverview?.readyShipments) ? pendingOverview.readyShipments : [];
}

function getFleetVehicles() {
  return Array.isArray(pendingOverview?.vehicles) ? pendingOverview.vehicles : [];
}

async function loadCourierData(notify = false) {
  try {
    const [routesRes, pickupsRes, overviewRes] = await Promise.allSettled([
      authFetch("/api/routes"),
      authFetch("/api/shipments/pending-pickups"),
      authFetch("/api/routes/pending-overview")
    ]);

    if (routesRes.status === "fulfilled") {
      allVisibleRoutes = Array.isArray(routesRes.value) ? routesRes.value : [];
    } else {
      throw routesRes.reason || new Error("Seferler yüklenemedi.");
    }

    if (pickupsRes.status === "fulfilled") {
      pendingPickups = Array.isArray(pickupsRes.value) ? pickupsRes.value : [];
    } else {
      showToast("Kapıdan alım görevleri yenilenemedi.", "error");
    }

    if (overviewRes.status === "fulfilled") {
      pendingOverview = overviewRes.value;
    } else {
      showToast("Şube havuzu ve filo özeti yenilenemedi.", "error");
    }

    syncSelectionWithReadyPool();
    renderAllCourierViews();

    // İlk açılışta: aktif sefer varsa Aktif Seferim'i, yoksa ve hazır kargo/açık sefer varsa doğrudan Dağıtıma Çık sekmesini aç
    if (!initialTabChosen) {
      initialTabChosen = true;
      const myActive = getMyActiveRoutes();
      const readyCount = getReadyShipments().length;
      const openCount = getOpenRoutes().length;
      if (myActive.length > 0) {
        setCourierTab("active");
      } else if (readyCount > 0 || openCount > 0) {
        setCourierTab("dispatch");
      } else if (pendingPickups.length > 0) {
        setCourierTab("pickups");
      } else {
        setCourierTab("active");
      }
    }

    if (notify) showToast("Saha verileri, şube havuzu ve filo durumu güncellendi.");
  } catch (err) {
    showToast(err.message || "Saha verileri yüklenemedi.", "error");
  }
}

function syncSelectionWithReadyPool() {
  const ready = getReadyShipments();
  const readyIdSet = new Set(ready.map((s) => s.id));
  selectedShipmentIds = new Set([...selectedShipmentIds].filter((id) => readyIdSet.has(id)));

  // Seçili araç görevdeyse otomatik moda geri çek
  const vehicles = getFleetVehicles();
  if (selectedVehicleId !== null) {
    const v = vehicles.find((item) => Number(item.id) === Number(selectedVehicleId));
    if (!v || !v.isAvailable) {
      selectedVehicleId = null;
    }
  }

  // İlk yüklemede en dolu koridoru otomatik seç ki kurye tek tıkla çıkabilsin
  if (!hasAutoInitializedSelection && ready.length > 0) {
    hasAutoInitializedSelection = true;
    const corridors = Array.isArray(pendingOverview?.corridors) ? pendingOverview.corridors : [];
    const topCorridor = [...corridors].sort((a, b) => Number(b.pendingCount || 0) - Number(a.pendingCount || 0))[0];
    if (topCorridor && topCorridor.pendingCount > 0) {
      activeCorridorFilter = topCorridor.corridor;
      ready.filter((s) => s.corridor === topCorridor.corridor).forEach((s) => selectedShipmentIds.add(s.id));
    } else {
      activeCorridorFilter = "ALL";
      ready.forEach((s) => selectedShipmentIds.add(s.id));
    }
  } else if (activeCorridorFilter !== "ALL" && ready.length > 0 && !ready.some((s) => s.corridor === activeCorridorFilter)) {
    // Seçili koridor boşaldıysa otomatik dolu koridora veya Tümü'ne geç
    const corridors = Array.isArray(pendingOverview?.corridors) ? pendingOverview.corridors : [];
    const topCorridor = [...corridors].sort((a, b) => Number(b.pendingCount || 0) - Number(a.pendingCount || 0))[0];
    activeCorridorFilter = (topCorridor && topCorridor.pendingCount > 0) ? topCorridor.corridor : "ALL";
  }
}

function renderAllCourierViews() {
  const myActive = getMyActiveRoutes();
  const openRoutes = getOpenRoutes();
  const completed = getMyCompletedRoutes();
  const readyShipments = getReadyShipments();
  const vehicles = getFleetVehicles();
  const availVehicleCount = vehicles.filter((v) => v.isAvailable).length;

  const remainingStops = myActive.reduce(
    (sum, r) => sum + (r.stops || []).filter(isStopPendingAction).length,
    0
  );

  const activeKpiEl = document.getElementById("ckpi-active-routes");
  if (activeKpiEl) {
    activeKpiEl.textContent = myActive.length > 0 ? `${remainingStops} Durak` : "Yok";
  }
  const readyKpiEl = document.getElementById("ckpi-ready-shipments");
  if (readyKpiEl) readyKpiEl.textContent = `${readyShipments.length} Kargo`;
  const vehKpiEl = document.getElementById("ckpi-available-vehicles");
  if (vehKpiEl) vehKpiEl.textContent = `${availVehicleCount} / ${vehicles.length}`;
  const pickupKpiEl = document.getElementById("ckpi-pending-pickups");
  if (pickupKpiEl) pickupKpiEl.textContent = String(pendingPickups.length);

  const activeBadge = document.getElementById("ctab-active-badge");
  if (activeBadge) {
    activeBadge.textContent = String(remainingStops);
    activeBadge.classList.toggle("hidden", myActive.length === 0);
  }

  const dispatchTotal = readyShipments.length + openRoutes.length;
  const dispatchBadge = document.getElementById("ctab-dispatch-badge");
  if (dispatchBadge) {
    dispatchBadge.textContent = String(dispatchTotal);
    dispatchBadge.classList.toggle("hidden", dispatchTotal === 0);
  }

  const pickupsBadge = document.getElementById("ctab-pickups-badge");
  if (pickupsBadge) {
    pickupsBadge.textContent = String(pendingPickups.length);
    pickupsBadge.classList.toggle("hidden", pendingPickups.length === 0);
  }

  const completedBadge = document.getElementById("ctab-completed-badge");
  if (completedBadge) {
    completedBadge.textContent = String(completed.length);
    completedBadge.classList.toggle("hidden", completed.length === 0);
  }

  if (myActive.length > 0 && !myActive.some((r) => r.id === selectedRouteId)) {
    selectedRouteId = myActive[0].id;
  } else if (myActive.length === 0) {
    selectedRouteId = null;
  }

  renderActiveWorkspace(myActive, readyShipments.length, availVehicleCount, openRoutes.length);
  renderDispatchTab(openRoutes, myActive);
  renderPendingPickupsGrid(pendingPickups);
  renderCompletedRoutesGrid(completed);
}

/* --------------------------------------------------------------------------
   ORTAK DURAK AKSİYON HTML & HANDLER'LARI (PIN / ADB DEVRİ / 1-TAP ULAŞILAMADI)
   -------------------------------------------------------------------------- */
function buildStopActionMarkup(stop) {
  if (!isStopPendingAction(stop)) return "";

  const isAirCargo = Boolean(stop.airCargoDestinationCode);
  if (isAirCargo) {
    return `
      <div class="courier-air-handover-box">
        <div class="courier-air-handover-copy">
          <strong>ADB Havalimanı Kargo Terminali Devri</strong>
          <span>Şehir dışı hava kargo (${escapeHtml(stop.airCargoDestinationCode)}) — alıcı PIN'i gerekmez; paketi terminale teslim edince onayla.</span>
        </div>
        <button type="button" class="btn btn-primary btn-sm air-handover-btn">Havalimanına Devret (Uçuşa Ver)</button>
      </div>
    `;
  }

  const nextAttemptNumber = Number(stop.deliveryAttemptCount || 0) + 1;
  const attemptWarnText = nextAttemptNumber >= 2
    ? "2/2 Son Deneme: İade edilirse paket şubeden teslim beklemeye alınır."
    : "1/2 Deneme: Paket şubeye iade edilir, sonraki seferde tekrar denenir.";

  return `
    <form class="courier-pin-form" novalidate>
      <input type="text" class="form-input mono courier-pin-input" inputmode="numeric" maxlength="4" placeholder="PIN (4 hane)" aria-label="Müşteri teslimat PIN kodu" required>
      <button type="submit" class="btn btn-primary btn-sm deliver-btn">Teslim edildi</button>
      <button type="button" class="btn btn-danger-ghost btn-sm toggle-fail-btn">Ulaşılamadı</button>
    </form>
    <div class="courier-fail-drawer hidden">
      <div class="courier-fail-drawer-head">
        <span>Teslim Edilememe Nedeni Seç</span>
        <span class="mono" style="font-size:0.72rem;">${escapeHtml(attemptWarnText)}</span>
      </div>
      <div class="fail-reason-chips">
        ${FAILURE_REASONS.map((reason, idx) => `
          <button type="button" class="fail-reason-chip${idx === 0 ? " is-selected" : ""}" data-reason="${escapeHtml(reason)}">${escapeHtml(reason)}</button>
        `).join("")}
      </div>
      <div class="courier-fail-note-row">
        <input type="text" class="form-input fail-note-input" placeholder="İsteğe bağlı kısa saha notu (örn. kapı zili bozuk)" maxlength="140">
        <button type="button" class="btn btn-danger-ghost btn-sm confirm-fail-btn">İade Olarak Kaydet</button>
        <button type="button" class="btn btn-ghost btn-sm cancel-fail-btn">Vazgeç</button>
      </div>
    </div>
  `;
}

function attachStopActionHandlers(container, route, stop) {
  const airBtn = container.querySelector(".air-handover-btn");
  if (airBtn) {
    airBtn.addEventListener("click", async () => {
      airBtn.disabled = true;
      airBtn.textContent = "Devrediliyor...";
      try {
        const res = await authFetch(`/api/shipments/${stop.shipmentId}/status`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            newStatus: "InTransit",
            isAirportHandover: true,
            description: `${route.dispatchCode} seferinde ADB Havalimanı Kargo Terminaline teslim edildi (${String(stop.airCargoDestinationCode).toUpperCase() === "IST" ? "İstanbul direkt uçuşu" : `İstanbul Hub aktarmalı ${formatAirCityCourier(stop.airCargoDestinationCode)} uçuşu`}).`
          })
        });
        showToast(res.message || `${stop.trackingCode} ADB Havalimanına devredildi!`, "success");
        await loadCourierData();
      } catch (err) {
        showToast(err.message, "error");
        airBtn.disabled = false;
        airBtn.textContent = "Havalimanına Devret (Uçuşa Ver)";
      }
    });
    return;
  }

  const pinForm = container.querySelector(".courier-pin-form");
  if (!pinForm) return;

  const pinInput = pinForm.querySelector(".courier-pin-input");
  const deliverBtn = pinForm.querySelector(".deliver-btn");
  const toggleFailBtn = pinForm.querySelector(".toggle-fail-btn");
  const failDrawer = container.querySelector(".courier-fail-drawer");
  const confirmFailBtn = failDrawer?.querySelector(".confirm-fail-btn");
  const cancelFailBtn = failDrawer?.querySelector(".cancel-fail-btn");
  const failNoteInput = failDrawer?.querySelector(".fail-note-input");

  let selectedReason = FAILURE_REASONS[0];

  failDrawer?.querySelectorAll(".fail-reason-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      selectedReason = chip.getAttribute("data-reason") || FAILURE_REASONS[0];
      failDrawer.querySelectorAll(".fail-reason-chip").forEach((c) => c.classList.toggle("is-selected", c === chip));
    });
  });

  toggleFailBtn?.addEventListener("click", () => {
    failDrawer?.classList.toggle("hidden");
  });

  cancelFailBtn?.addEventListener("click", () => {
    failDrawer?.classList.add("hidden");
  });

  pinForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const pin = (pinInput?.value || "").trim();
    if (!/^\d{4}$/.test(pin)) {
      showToast("Müşteriden alınan 4 haneli teslimat PIN kodunu girin.", "error");
      pinInput?.focus();
      return;
    }

    deliverBtn.disabled = true;
    deliverBtn.textContent = "Doğrulanıyor...";
    try {
      const res = await authFetch(`/api/shipments/${stop.shipmentId}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          newStatus: "Delivered",
          description: `${route.dispatchCode} seferinde ${stop.sequence}. durakta PIN doğrulamasıyla teslim edildi.`,
          deliveryPin: pin
        })
      });
      showToast(res.message || `${stop.trackingCode} teslim edildi!`, "success");
      await loadCourierData();
    } catch (err) {
      showToast(err.message, "error");
      deliverBtn.disabled = false;
      deliverBtn.textContent = "Teslim edildi";
      pinInput?.select();
    }
  });

  confirmFailBtn?.addEventListener("click", async () => {
    const extraNote = failNoteInput?.value?.trim() || "";
    const description = extraNote
      ? `${route.dispatchCode} seferinde teslim edilemedi (${selectedReason}): ${extraNote}`
      : `${route.dispatchCode} seferinde teslim edilemedi: ${selectedReason}.`;

    confirmFailBtn.disabled = true;
    confirmFailBtn.textContent = "Kaydediliyor...";
    try {
      const res = await authFetch(`/api/shipments/${stop.shipmentId}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          newStatus: "InTransit",
          isAirportHandover: false,
          description
        })
      });
      showToast(res.message || `${stop.trackingCode} iade olarak kaydedildi.`, "success");
      await loadCourierData();
    } catch (err) {
      showToast(err.message, "error");
      confirmFailBtn.disabled = false;
      confirmFailBtn.textContent = "İade Olarak Kaydet";
    }
  });
}

/* --------------------------------------------------------------------------
   SEKME 1: AKTİF SEFER & SIRADAKİ DURAK SPOTLIGHT
   -------------------------------------------------------------------------- */
function renderNextStopSpotlight(route) {
  const card = document.getElementById("courier-next-stop-card");
  if (!card) return;

  const stops = route?.stops || [];
  const nextStop = stops.find(isStopPendingAction);
  if (!nextStop) {
    card.classList.add("hidden");
    card.innerHTML = "";
    return;
  }

  const color = getCorridorColor(route.corridor);
  const navUrl = `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${encodeURIComponent(`${nextStop.latitude},${nextStop.longitude}`)}`;
  const flags = [];
  if (nextStop.isExpress) flags.push("Ekspres");
  if (nextStop.isFragile) flags.push("Kırılacak");
  if (nextStop.isColdChain) flags.push("Soğuk Zincir");
  if (nextStop.airCargoDestinationCode) flags.push(`Hava Kargo ADB→${nextStop.airCargoDestinationCode}`);
  if (nextStop.isDoorPickup) flags.push(`Alım: ${nextStop.originDistrict || "İzmir"}`);

  card.innerHTML = `
    <div class="next-stop-head">
      <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
        <span class="courier-stop-num" style="background:${color}; width:26px; height:26px; font-size:0.82rem;">${nextStop.sequence}</span>
        <div>
          <span class="section-eyebrow" style="margin-bottom:2px;">Sıradaki Durak · ${escapeHtml(route.dispatchCode)}</span>
          <h3 style="font-size:1.08rem; margin:0;">
            ${escapeHtml(nextStop.recipientName)}
            <span class="mono" style="font-size:0.82rem; color:var(--text-muted); font-weight:500; margin-left:6px;">${escapeHtml(nextStop.trackingCode)}</span>
          </h3>
        </div>
      </div>
      <div class="courier-stop-nav-row" style="margin-top:0;">
        <a href="${navUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm">Navigasyonu Başlat</a>
        ${!nextStop.airCargoDestinationCode && nextStop.recipientPhone ? `<a href="tel:${escapeHtml(nextStop.recipientPhone)}" class="btn btn-secondary btn-sm">Alıcıyı Ara (${escapeHtml(nextStop.recipientPhone)})</a>` : ""}
      </div>
    </div>

    <div class="next-stop-body">
      <p style="font-size:0.92rem; margin:0; color:var(--text-main);">
        ${nextStop.airCargoDestinationCode
          ? `<strong>ADB Havalimanı Kargo Terminali</strong> — Çözüm Ortağı Devri (Varış: ${escapeHtml(formatAirCityCourier(nextStop.airCargoDestinationCode))})`
          : `<strong>${escapeHtml(nextStop.district)}</strong> — ${escapeHtml(nextStop.streetAddress || "Adres belirtilmedi")}`}
      </p>
      <div class="courier-stop-meta mono" style="margin-top:4px;">
        <span>${escapeHtml(formatPackageType(nextStop.packageType))} · ${nextStop.weightKg} kg${nextStop.volumetricWeight ? ` · ${nextStop.volumetricWeight} desi` : ""}</span>
        ${nextStop.contentDescription ? `<span>· ${escapeHtml(nextStop.contentDescription)}</span>` : ""}
        ${nextStop.legDistanceKm != null ? `<span>· +${Number(nextStop.legDistanceKm).toFixed(1)} km (~${nextStop.legDurationMinutes ?? 0} dk)</span>` : ""}
      </div>
      ${flags.length ? `<div style="display:flex; flex-wrap:wrap; gap:5px; margin-top:8px;">${flags.map((f) => `<span class="badge">${escapeHtml(f)}</span>`).join("")}</div>` : ""}
      ${nextStop.aiOperationNote ? `<div class="courier-stop-note" style="margin-top:8px;">${escapeHtml(nextStop.aiOperationNote)}</div>` : ""}
    </div>

    ${buildStopActionMarkup(nextStop)}
  `;

  attachStopActionHandlers(card, route, nextStop);
  card.classList.remove("hidden");
}

function renderActiveWorkspace(myActive, readyCount = 0, availVehicleCount = 0, openRouteCount = 0) {
  const heroBar = document.getElementById("courier-hero-bar");
  const switcher = document.getElementById("courier-route-switcher");
  const nextStopCard = document.getElementById("courier-next-stop-card");
  const emptyBox = document.getElementById("courier-empty-active");
  const emptySummary = document.getElementById("courier-empty-summary");
  const workspace = document.getElementById("courier-workspace");

  if (myActive.length === 0) {
    stopBriefingSpeech();
    currentBriefingText = "";
    const briefTextEl = document.getElementById("courier-brief-text");
    if (briefTextEl) briefTextEl.textContent = "";
    document.getElementById("courier-brief-card")?.classList.add("hidden");
    heroBar?.classList.add("hidden");
    switcher?.classList.add("hidden");
    if (nextStopCard) {
      nextStopCard.innerHTML = "";
      nextStopCard.classList.add("hidden");
    }
    const stopsListEl = document.getElementById("courier-stops-list");
    if (stopsListEl) stopsListEl.innerHTML = "";
    courierLayerGroup?.clearLayers();
    stopMarkersById.clear();
    workspace?.classList.add("hidden");
    if (emptySummary) {
      if (readyCount > 0 || openRouteCount > 0) {
        emptySummary.textContent = `Şu an Konak Merkez Şube'de dağıtıma hazır ${readyCount} kargo${openRouteCount > 0 ? ` ve ${openRouteCount} hazır açık sefer` : ""} bekliyor (${availVehicleCount} müsait filo aracı kullanıma açık). 'Araç Seç & Dağıtıma Çık' ile hemen sefere başlayabilirsiniz.`;
      } else {
        emptySummary.textContent = "Şu an şube havuzunda dağıtım bekleyen kargo bulunmuyor. Yeni kargolar şubede kabul edildiğinde veya kapıdan alındığında Dağıtıma Çık sekmesinden sefere başlayabilirsiniz.";
      }
    }
    emptyBox?.classList.remove("hidden");
    return;
  }

  emptyBox?.classList.add("hidden");
  heroBar?.classList.remove("hidden");
  workspace?.classList.remove("hidden");

  if (switcher) {
    if (myActive.length > 1) {
      switcher.classList.remove("hidden");
      switcher.innerHTML = "";
      myActive.forEach((r) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `filter-pill${r.id === selectedRouteId ? " is-active" : ""}`;
        btn.textContent = `${r.dispatchCode} · ${formatCorridor(r.corridor)} (${r.deliveredCount ?? 0}/${r.shipmentCount ?? 0})`;
        btn.addEventListener("click", () => {
          stopBriefingSpeech();
          selectedRouteId = r.id;
          renderActiveWorkspace(myActive, readyCount, availVehicleCount, openRouteCount);
        });
        switcher.appendChild(btn);
      });
    } else {
      switcher.classList.add("hidden");
    }
  }

  const route = myActive.find((r) => r.id === selectedRouteId) || myActive[0];
  const stops = route.stops || [];
  const completedCount = stops.filter(isStopCompleted).length;
  const returnedCount = stops.filter((s) => isStopReturnedToHub(s)).length;
  const pct = stops.length > 0 ? Math.round((completedCount / stops.length) * 100) : 0;

  document.getElementById("ch-dispatch-code").textContent = route.dispatchCode;
  document.getElementById("ch-corridor-badge").textContent = `${formatCorridor(route.corridor)} Koridoru`;
  document.getElementById("ch-vehicle-badge").textContent = `${route.vehiclePlate} · ${route.vehicleModel}`;
  document.getElementById("ch-meta-text").textContent = `${formatVehicleType(route.vehicleType)} · ${route.totalDistanceKm} km · ~${route.estimatedDurationMinutes} dk · ${route.totalWeightKg ?? 0} kg yük`;
  document.getElementById("ch-progress-label").textContent = returnedCount > 0
    ? `${completedCount} / ${stops.length} Teslim · ${returnedCount} İade (%${pct})`
    : `${completedCount} / ${stops.length} Tamam (%${pct})`;
  document.getElementById("ch-progress-fill").style.width = `${pct}%`;

  renderActiveBriefing(route);
  renderNextStopSpotlight(route);
  renderStopsList(route);
  setTimeout(() => {
    renderActiveRouteMap(route);
    courierMap?.invalidateSize();
  }, 50);
}

function renderStopsList(route) {
  const listEl = document.getElementById("courier-stops-list");
  const titleEl = document.getElementById("cmanifest-title");
  const progressEl = document.getElementById("cmanifest-progress");
  const completeBanner = document.getElementById("courier-complete-banner");
  const completeBtn = document.getElementById("courier-complete-route-btn");
  if (!listEl) return;

  const stops = route.stops || [];
  const color = getCorridorColor(route.corridor);
  const remaining = stops.filter(isStopPendingAction).length;
  const completed = stops.filter(isStopCompleted).length;

  if (titleEl) titleEl.textContent = `${route.dispatchCode} · ${stops.length} Durak`;
  if (progressEl) progressEl.textContent = `${completed} / ${stops.length} Tamam`;

  if (completeBanner && completeBtn) {
    completeBanner.classList.toggle("hidden", stops.length === 0 || remaining > 0);
    completeBtn.disabled = false;
    completeBtn.textContent = "Seferi Tamamla & Aracı Teslim Et";
    completeBtn.onclick = async () => {
      completeBtn.disabled = true;
      completeBtn.textContent = "Tamamlanıyor...";
      try {
        const res = await authFetch(`/api/routes/${route.id}/complete`, { method: "PATCH" });
        showToast(res.message || "Sefer tamamlandı, araç filoya döndü!", "success");
        hasAutoInitializedSelection = false;
        await loadCourierData();
      } catch (err) {
        showToast(err.message, "error");
        completeBtn.disabled = false;
        completeBtn.textContent = "Seferi Tamamla & Aracı Teslim Et";
      }
    };
  }

  listEl.innerHTML = "";
  stops.forEach((stop) => {
    const isDone = isStopCompleted(stop);
    const isReturned = isStopReturnedToHub(stop);
    const flags = [];
    if (stop.isExpress) flags.push("Ekspres");
    if (stop.isFragile) flags.push("Kırılacak");
    if (stop.isColdChain) flags.push("Soğuk Zincir");
    if (stop.airCargoDestinationCode) flags.push(`Hava Kargo (${stop.airCargoDestinationCode})`);
    if (stop.isDoorPickup) flags.push(`Alım: ${stop.originDistrict || "İzmir"}`);
    if (Number(stop.deliveryAttemptCount || 0) === 1 && !isDone) flags.push("1/2 Deneme");

    const navUrl = `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${encodeURIComponent(`${stop.latitude},${stop.longitude}`)}`;

    const li = document.createElement("li");
    li.className = `courier-stop-item${isDone ? " is-delivered" : ""}`;
    li.innerHTML = `
      <div class="courier-stop-top">
        <div style="display:flex; align-items:center; gap:8px;">
          <span class="courier-stop-num" style="background:${isDone ? "#15803D" : isReturned ? "#D97706" : color};">${isDone ? "✓" : stop.sequence}</span>
          <strong class="mono" style="font-size:0.86rem;">${escapeHtml(stop.trackingCode)}</strong>
        </div>
        <span class="badge ${stopBadgeClass(stop)}">${escapeHtml(formatStopStatus(stop))}</span>
      </div>

      <div style="font-weight:600; font-size:0.9rem; margin-top:4px;">
        ${escapeHtml(stop.recipientName)}
        ${!stop.airCargoDestinationCode && stop.recipientPhone ? `<a href="tel:${escapeHtml(stop.recipientPhone)}" class="mono" style="margin-left:6px; font-size:0.78rem; color:var(--text-muted); text-decoration:underline;">${escapeHtml(stop.recipientPhone)}</a>` : ""}
      </div>

      <div class="courier-stop-address">
        ${stop.airCargoDestinationCode
          ? `<strong>ADB Havalimanı Kargo Terminali</strong> — Çözüm Ortağı Devri (Varış: ${escapeHtml(formatAirCityCourier(stop.airCargoDestinationCode))})`
          : `<strong>${escapeHtml(stop.district)}</strong> — ${escapeHtml(stop.streetAddress || "Adres belirtilmedi")}`}
      </div>

      <div class="courier-stop-meta mono">
        <span>${escapeHtml(formatPackageType(stop.packageType))} · ${stop.weightKg} kg</span>
        ${stop.contentDescription ? `<span>· ${escapeHtml(stop.contentDescription)}</span>` : ""}
        ${stop.legDistanceKm != null ? `<span>· +${Number(stop.legDistanceKm).toFixed(1)} km (${stop.legDurationMinutes ?? 0} dk)</span>` : ""}
      </div>

      ${flags.length ? `<div style="display:flex; flex-wrap:wrap; gap:4px; margin-top:4px;">${flags.map((f) => `<span class="badge">${escapeHtml(f)}</span>`).join("")}</div>` : ""}
      ${stop.aiOperationNote ? `<div class="courier-stop-note">${escapeHtml(stop.aiOperationNote)}</div>` : ""}

      <div class="courier-stop-nav-row">
        <button type="button" class="btn btn-ghost btn-sm focus-stop-btn">Haritada gör</button>
        <a href="${navUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm">Navigasyon</a>
        ${!stop.airCargoDestinationCode && stop.recipientPhone ? `<a href="tel:${escapeHtml(stop.recipientPhone)}" class="btn btn-secondary btn-sm">Alıcıyı ara</a>` : ""}
      </div>

      ${buildStopActionMarkup(stop)}
    `;

    li.querySelector(".focus-stop-btn")?.addEventListener("click", () => {
      const marker = stopMarkersById.get(stop.shipmentId);
      if (courierMap && marker) {
        courierMap.setView([stop.latitude, stop.longitude], 14, { animate: true });
        marker.openPopup();
        document.getElementById("courier-map")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });

    attachStopActionHandlers(li, route, stop);
    listEl.appendChild(li);
  });
}

/* --------------------------------------------------------------------------
   SEKME 2: DAĞITIMA ÇIK (AÇIK SEFERLER + TÜM FİLO ARAÇLARI & ŞUBE HAVUZU)
   -------------------------------------------------------------------------- */
function renderDispatchTab(openRoutes, myActive) {
  const lockBanner = document.getElementById("courier-active-lock-banner");
  const lockText = document.getElementById("courier-lock-text");
  const hasActiveRoute = Array.isArray(myActive) && myActive.length > 0;

  if (lockBanner && lockText) {
    if (hasActiveRoute) {
      const activeSummary = myActive.map((r) => `${r.dispatchCode} (${r.vehiclePlate})`).join(", ");
      lockText.innerHTML = `<strong>Devam Eden Sefer:</strong> Şu an üzerinde <span class="mono">${escapeHtml(activeSummary)}</span> seferi aktif. Yeni bir araçla ikinci kez çıkış yapmadan önce mevcut seferinizi tamamlamalısınız.`;
      lockBanner.classList.remove("hidden");
    } else {
      lockBanner.classList.add("hidden");
    }
  }

  renderOpenRoutesSection(openRoutes, hasActiveRoute);
  renderVehicleSelector(hasActiveRoute);
  renderCorridorAndParcelSelector(hasActiveRoute);
  updateCourierDispatchSummary(hasActiveRoute);
}

function renderOpenRoutesSection(openRoutes, hasActiveRoute) {
  const section = document.getElementById("courier-open-section");
  const countBadge = document.getElementById("courier-open-count-badge");
  const grid = document.getElementById("courier-open-grid");
  if (!section || !grid) return;

  if (!Array.isArray(openRoutes) || openRoutes.length === 0) {
    section.classList.add("hidden");
    grid.innerHTML = "";
    return;
  }

  section.classList.remove("hidden");
  if (countBadge) countBadge.textContent = `${openRoutes.length} açık sefer`;

  grid.innerHTML = "";
  openRoutes.forEach((route) => {
    const color = getCorridorColor(route.corridor);
    const card = document.createElement("article");
    card.className = "route-card";
    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px;">
        <div>
          <h3 class="mono" style="font-size:1.02rem;">${escapeHtml(route.dispatchCode)}</h3>
          <p style="font-size:0.82rem; color:var(--text-muted); margin-top:2px;">${escapeHtml(formatDate(route.createdAt))}</p>
        </div>
        <span class="badge badge-warn">Atama Bekliyor</span>
      </div>
      <div style="display:flex; flex-wrap:wrap; gap:8px; font-size:0.84rem;">
        <span class="badge" style="display:inline-flex; align-items:center; gap:6px;">
          <span class="corridor-dot" style="background:${color};"></span>
          ${escapeHtml(formatCorridor(route.corridor))} Koridoru
        </span>
        <span class="badge mono">${escapeHtml(route.vehiclePlate)} (${escapeHtml(route.vehicleModel)})</span>
        <span class="badge mono">${route.shipmentCount ?? 0} durak · ${route.totalWeightKg ?? 0} kg</span>
        <span class="badge mono">${route.totalDistanceKm} km · ~${route.estimatedDurationMinutes} dk</span>
      </div>
      <ul class="route-stops">
        ${(route.stops || []).slice(0, 5).map((s) => `
          <li class="route-stop-row">
            <span class="mono">${s.sequence}. ${escapeHtml(s.trackingCode)} · ${escapeHtml(s.district)}</span>
            <span class="mono" style="font-size:0.76rem; color:var(--text-muted);">${s.weightKg} kg</span>
          </li>
        `).join("")}
        ${(route.stops || []).length > 5 ? `<li style="color:var(--text-muted); font-size:0.8rem;">+${route.stops.length - 5} durak daha</li>` : ""}
      </ul>
      <div class="route-card-actions">
        <button type="button" class="btn ${hasActiveRoute ? "btn-secondary" : "btn-primary"} btn-sm claim-route-btn" style="width:100%;" ${hasActiveRoute ? "disabled" : ""}>
          ${hasActiveRoute ? "Önce aktif seferini tamamla" : "Seferi Üstlen ve Başla"}
        </button>
      </div>
    `;

    const claimBtn = card.querySelector(".claim-route-btn");
    if (claimBtn && !hasActiveRoute) {
      claimBtn.addEventListener("click", async () => {
        claimBtn.disabled = true;
        claimBtn.textContent = "Üstleniliyor...";
        try {
          const res = await authFetch(`/api/routes/${route.id}/claim`, { method: "POST" });
          showToast(res.message || `${route.dispatchCode} seferini üstlendiniz.`, "success");
          selectedRouteId = route.id;
          await loadCourierData();
          setCourierTab("active");
        } catch (err) {
          showToast(err.message, "error");
          claimBtn.disabled = false;
          claimBtn.textContent = "Seferi Üstlen ve Başla";
        }
      });
    }

    grid.appendChild(card);
  });
}

function renderVehicleSelector(hasActiveRoute) {
  const grid = document.getElementById("courier-vehicle-grid");
  const summaryBadge = document.getElementById("cl-ready-summary-badge");
  if (!grid) return;

  const vehicles = getFleetVehicles();
  const ready = getReadyShipments();
  const availCount = vehicles.filter((v) => v.isAvailable).length;

  if (summaryBadge) {
    summaryBadge.textContent = `${ready.length} hazır kargo (${pendingOverview?.totalPendingWeightKg ?? 0} kg) · ${availCount}/${vehicles.length} müsait araç`;
  }

  grid.innerHTML = "";

  // 1) Otomatik en uygun araç kartı
  const autoBtn = document.createElement("button");
  autoBtn.type = "button";
  autoBtn.className = `courier-vehicle-chip${selectedVehicleId === null ? " is-selected" : ""}`;
  autoBtn.disabled = hasActiveRoute || availCount === 0;
  autoBtn.innerHTML = `
    <div class="cv-chip-top">
      <strong>Otomatik En Uygun Araç</strong>
      <span class="badge badge-success mono">Önerilen</span>
    </div>
    <div class="cv-chip-sub mono">Yük ağırlığı, mesafe, güvenlik ve soğuk zincire göre seçilir</div>
  `;
  autoBtn.addEventListener("click", () => {
    selectedVehicleId = null;
    renderVehicleSelector(hasActiveRoute);
    updateCourierDispatchSummary(hasActiveRoute);
  });
  grid.appendChild(autoBtn);

  // 2) Tüm filo araçları (Motokurye, Panelvan, Kamyonet, Frigorifik)
  vehicles.forEach((v) => {
    const isSelected = Number(selectedVehicleId) === Number(v.id);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `courier-vehicle-chip${isSelected ? " is-selected" : ""}${!v.isAvailable ? " is-busy" : ""}`;
    btn.disabled = hasActiveRoute || !v.isAvailable;

    btn.innerHTML = `
      <div class="cv-chip-top">
        <strong class="mono">${escapeHtml(v.licensePlate)}</strong>
        <span class="badge ${v.isAvailable ? "badge-info" : "badge-warn"} mono">${v.isAvailable ? `${v.capacityKg} kg` : "Görevde"}</span>
      </div>
      <div class="cv-chip-model">${escapeHtml(v.makeModel)}</div>
      <div class="cv-chip-sub mono">
        ${escapeHtml(v.typeLabel || formatVehicleType(v.type))}${v.hasColdChain ? " · Soğuk Zincir" : ""}
      </div>
    `;
    btn.addEventListener("click", () => {
      selectedVehicleId = Number(v.id);
      renderVehicleSelector(hasActiveRoute);
      updateCourierDispatchSummary(hasActiveRoute);
    });
    grid.appendChild(btn);
  });
}

function renderCorridorAndParcelSelector(hasActiveRoute) {
  const corridorGrid = document.getElementById("courier-corridors-grid");
  const listEl = document.getElementById("courier-ready-list");
  const listTitle = document.getElementById("cl-list-title");
  if (!corridorGrid || !listEl) return;

  const ready = getReadyShipments();
  const corridors = Array.isArray(pendingOverview?.corridors) ? pendingOverview.corridors : [];

  corridorGrid.innerHTML = "";

  // Tümü kartı
  const allChip = document.createElement("button");
  allChip.type = "button";
  allChip.className = `corridor-dispatch-chip${activeCorridorFilter === "ALL" ? " is-selected" : ""}`;
  allChip.disabled = hasActiveRoute || isDispatchSubmitting || ready.length === 0;
  allChip.innerHTML = `
    <div class="corridor-chip-top">
      <span class="corridor-chip-name"><strong>Tüm Şube Havuzu</strong></span>
      <span class="badge mono">${ready.length} kargo</span>
    </div>
    <div class="corridor-chip-meta mono">${pendingOverview?.totalPendingWeightKg ?? 0} kg · Karma yükleme</div>
  `;
  allChip.addEventListener("click", () => {
    activeCorridorFilter = "ALL";
    selectedShipmentIds = new Set(ready.map((s) => s.id));
    renderCorridorAndParcelSelector(hasActiveRoute);
    updateCourierDispatchSummary(hasActiveRoute);
  });
  corridorGrid.appendChild(allChip);

  corridors.forEach((c) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = `corridor-dispatch-chip${activeCorridorFilter === c.corridor ? " is-selected" : ""}`;
    chip.disabled = hasActiveRoute || isDispatchSubmitting || c.pendingCount === 0;

    const tags = [];
    if (c.expressCount > 0) tags.push(`${c.expressCount} Ekspres`);
    if (c.coldChainCount > 0) tags.push(`${c.coldChainCount} Soğuk`);
    if (c.airCargoCount > 0) tags.push(`${c.airCargoCount} ADB Hava`);
    if (c.highSecurityCount > 0) tags.push(`${c.highSecurityCount} Özel Sevk`);

    chip.innerHTML = `
      <div class="corridor-chip-top">
        <span class="corridor-chip-name">
          <span class="corridor-dot" style="background:${getCorridorColor(c.corridor)};"></span>
          <span>${escapeHtml(c.label)}</span>
        </span>
        <span class="badge mono">${c.pendingCount} kargo</span>
      </div>
      <div class="corridor-chip-meta mono">${c.totalWeightKg} kg · ${c.districts.length > 0 ? escapeHtml(c.districts.slice(0, 2).join(", ")) : "Hazır yok"}</div>
      ${tags.length ? `<div class="corridor-chip-tags">${tags.map((t) => `<span class="badge">${escapeHtml(t)}</span>`).join("")}</div>` : ""}
    `;
    chip.addEventListener("click", () => {
      activeCorridorFilter = c.corridor;
      // Koridora tıklanınca o koridordaki tüm hazır kargoları otomatik işaretle
      selectedShipmentIds = new Set(ready.filter((s) => s.corridor === c.corridor).map((s) => s.id));
      renderCorridorAndParcelSelector(hasActiveRoute);
      updateCourierDispatchSummary(hasActiveRoute);
    });
    corridorGrid.appendChild(chip);
  });

  const visibleShipments = activeCorridorFilter === "ALL"
    ? ready
    : ready.filter((s) => s.corridor === activeCorridorFilter);

  if (listTitle) {
    listTitle.textContent = activeCorridorFilter === "ALL"
      ? `Tüm Dağıtıma Hazır Kargolar (${visibleShipments.length})`
      : `${formatCorridor(activeCorridorFilter)} Koridoru Hazır Kargoları (${visibleShipments.length})`;
  }

  if (visibleShipments.length === 0) {
    listEl.innerHTML = `<div style="padding:26px 16px; text-align:center; color:var(--text-muted); font-size:0.88rem;">Şu an bu görünümde şube kabulü tamamlanmış hazır kargo bulunmuyor.</div>`;
    return;
  }

  listEl.innerHTML = "";
  visibleShipments.forEach((s) => {
    const checked = selectedShipmentIds.has(s.id);
    const row = document.createElement("label");
    row.className = `courier-ready-row${checked ? " is-checked" : ""}`;

    const flags = [];
    if (s.isExpress) flags.push(`<span class="badge badge-warn">Ekspres</span>`);
    if (s.isColdChain) flags.push(`<span class="badge badge-info">Soğuk Zincir</span>`);
    if (s.isFragile) flags.push(`<span class="badge">Kırılacak</span>`);
    if (s.airCargoDestinationCode) flags.push(`<span class="badge badge-dark">ADB→${escapeHtml(s.airCargoDestinationCode)}</span>`);
    if (s.isHighSecurity) flags.push(`<span class="badge badge-dark">Özel Sevk</span>`);
    if (Number(s.deliveryAttemptCount || 0) === 1) flags.push(`<span class="badge badge-warn">2. Deneme</span>`);

    row.innerHTML = `
      <input type="checkbox" class="cr-checkbox" ${checked ? "checked" : ""} ${hasActiveRoute ? "disabled" : ""}>
      <div class="cr-main">
        <div class="cr-top">
          <strong class="mono">${escapeHtml(s.trackingCode)}</strong>
          <span class="badge" style="display:inline-flex; align-items:center; gap:5px;">
            <span class="corridor-dot" style="background:${getCorridorColor(s.corridor)};"></span>
            ${escapeHtml(s.district)}
          </span>
          <span class="mono" style="font-size:0.78rem; color:var(--text-muted);">${escapeHtml(formatPackageType(s.packageType))} · ${s.weightKg} kg · ${s.volumetricWeight} desi</span>
          ${flags.join("")}
        </div>
        <div class="cr-sub">
          <strong>${escapeHtml(s.recipientName)}</strong> — ${escapeHtml(s.streetAddress || "Adres belirtilmedi")}
          ${s.contentDescription ? `<span style="color:var(--text-muted);"> · (${escapeHtml(s.contentDescription)})</span>` : ""}
        </div>
      </div>
    `;

    const cb = row.querySelector(".cr-checkbox");
    cb?.addEventListener("change", () => {
      if (cb.checked) selectedShipmentIds.add(s.id);
      else selectedShipmentIds.delete(s.id);
      row.classList.toggle("is-checked", cb.checked);
      updateCourierDispatchSummary(hasActiveRoute);
    });

    listEl.appendChild(row);
  });
}

function updateCourierDispatchSummary(hasActiveRoute = getMyActiveRoutes().length > 0) {
  const selEl = document.getElementById("cl-selected-summary");
  const vehEl = document.getElementById("cl-vehicle-summary");
  const startBtn = document.getElementById("courier-start-dispatch-btn");

  const ready = getReadyShipments();
  const chosenShipments = ready.filter((s) => selectedShipmentIds.has(s.id));
  const totalKg = Math.round(chosenShipments.reduce((sum, s) => sum + Number(s.weightKg || 0), 0) * 10) / 10;

  const vehicles = getFleetVehicles();
  const availCount = vehicles.filter((v) => v.isAvailable).length;
  const chosenVehicle = selectedVehicleId !== null
    ? vehicles.find((v) => Number(v.id) === Number(selectedVehicleId)) || null
    : null;

  const overCapacity = Boolean(chosenVehicle && totalKg > Number(chosenVehicle.capacityKg));

  if (selEl) {
    selEl.textContent = `${chosenShipments.length} kargo seçildi · ${totalKg} kg toplam yük`;
  }

  if (vehEl) {
    if (chosenVehicle) {
      vehEl.textContent = overCapacity
        ? `Kapasite Aşımı: ${chosenVehicle.licensePlate} (${chosenVehicle.capacityKg} kg maks.) — Daha büyük araç seçin`
        : `Seçili Araç: ${chosenVehicle.licensePlate} — ${chosenVehicle.makeModel} (${chosenVehicle.capacityKg} kg kapasite)`;
      vehEl.style.color = overCapacity ? "var(--error-text)" : "";
    } else {
      vehEl.textContent = "Araç: Otomatik En Uygun Filo Aracı";
      vehEl.style.color = "";
    }
  }

  if (startBtn) {
    if (isDispatchSubmitting) {
      startBtn.disabled = true;
      return;
    }
    startBtn.disabled = hasActiveRoute || chosenShipments.length === 0 || availCount === 0 || overCapacity;
    if (hasActiveRoute) {
      startBtn.textContent = "Önce Aktif Seferini Tamamla";
    } else if (availCount === 0) {
      startBtn.textContent = "Müsait Filo Aracı Yok";
    } else if (overCapacity) {
      startBtn.textContent = "Araç Kapasitesi Aşıldı";
    } else {
      startBtn.textContent = chosenShipments.length > 0
        ? `Aracı Al ve Dağıtıma Çık (${chosenShipments.length} Kargo)`
        : "Aracı Al ve Dağıtıma Çık";
    }
  }
}

function initDispatchLauncherControls() {
  const selectAllBtn = document.getElementById("cl-select-all-btn");
  const clearBtn = document.getElementById("cl-clear-selection-btn");
  const startBtn = document.getElementById("courier-start-dispatch-btn");

  selectAllBtn?.addEventListener("click", () => {
    if (isDispatchSubmitting || getMyActiveRoutes().length > 0) return;
    const ready = getReadyShipments();
    const visible = activeCorridorFilter === "ALL"
      ? ready
      : ready.filter((s) => s.corridor === activeCorridorFilter);
    visible.forEach((s) => selectedShipmentIds.add(s.id));
    renderCorridorAndParcelSelector(false);
    updateCourierDispatchSummary();
  });

  clearBtn?.addEventListener("click", () => {
    if (isDispatchSubmitting || getMyActiveRoutes().length > 0) return;
    selectedShipmentIds.clear();
    renderCorridorAndParcelSelector(false);
    updateCourierDispatchSummary();
  });

  startBtn?.addEventListener("click", async () => {
    if (isDispatchSubmitting) return;
    const ready = getReadyShipments();
    const chosenShipments = ready.filter((s) => selectedShipmentIds.has(s.id));
    if (chosenShipments.length === 0) {
      showToast("Dağıtıma çıkmak için en az bir hazır kargo seçin.", "error");
      return;
    }

    const distinctCorridors = [...new Set(chosenShipments.map((s) => s.corridor))];
    const corridorParam = distinctCorridors.length === 1 ? distinctCorridors[0] : null;

    isDispatchSubmitting = true;
    startBtn.disabled = true;
    startBtn.textContent = "Rota optimize ediliyor...";
    try {
      const route = await authFetch("/api/routes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          corridor: corridorParam,
          vehicleId: selectedVehicleId,
          shipmentIds: chosenShipments.map((s) => s.id),
          includeAiBrief: true
        })
      });

      showToast(route.message || `${route.dispatchCode} seferi başlatıldı! İyi yolculuklar.`, "success");
      stopBriefingSpeech();
      currentBriefingText = "";
      const briefTextEl = document.getElementById("courier-brief-text");
      if (briefTextEl) briefTextEl.textContent = "";
      selectedRouteId = route.id;
      selectedShipmentIds.clear();
      await loadCourierData(false);
      setCourierTab("active");
    } catch (err) {
      showToast(err.message || "Sefer başlatılamadı.", "error");
    } finally {
      isDispatchSubmitting = false;
      updateCourierDispatchSummary();
    }
  });
}

/* --------------------------------------------------------------------------
   SEKME 3: KAPIDAN ALIM GÖREVLERİ
   -------------------------------------------------------------------------- */
function renderPendingPickupsGrid(pickups) {
  const grid = document.getElementById("courier-pickups-grid");
  const summaryBadge = document.getElementById("pickups-summary-badge");
  if (summaryBadge) summaryBadge.textContent = `${pickups.length} görev`;
  if (!grid) return;

  if (pickups.length === 0) {
    grid.innerHTML = `<div class="card" style="grid-column:1 / -1; color:var(--text-muted); text-align:center; padding:34px;">Şu an kapıdan alım bekleyen gönderi bulunmuyor.</div>`;
    return;
  }

  grid.innerHTML = "";
  pickups.forEach((item) => {
    const flags = [];
    if (item.isExpress) flags.push("Ekspres");
    if (item.isFragile) flags.push("Kırılacak");
    if (item.isColdChain) flags.push("Soğuk Zincir");
    if (item.airCargoDestinationCode) flags.push(`Hava Kargo → ${item.airCargoDestinationCode}`);

    const destQuery = item.pickupAddress
      ? `${item.pickupAddress}, ${item.originDistrict || "Konak"}, İzmir`
      : `${item.originLatitude},${item.originLongitude}`;
    const mapsUrl = `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${encodeURIComponent(destQuery)}`;

    const card = document.createElement("article");
    card.className = "route-card pickup-card";
    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px;">
        <div>
          <h3 class="mono" style="font-size:1rem;">${escapeHtml(item.trackingCode)}</h3>
          <p style="font-size:0.8rem; color:var(--text-muted); margin-top:2px;">Kayıt: ${escapeHtml(formatDate(item.createdAt))}</p>
        </div>
        <span class="badge badge-warn">Alım Bekliyor</span>
      </div>

      <div>
        <div style="font-weight:700; font-size:0.94rem;">${escapeHtml(item.senderName)}</div>
        <div style="font-size:0.86rem; color:var(--text-body); margin-top:4px;">
          <strong>${escapeHtml(item.originDistrict || "Konak")}</strong> — ${escapeHtml(item.pickupAddress || "Gönderici ile telefonla adres teyidi yapın")}
        </div>
      </div>

      <div class="courier-stop-meta mono">
        <span>${escapeHtml(formatPackageType(item.packageType))} · ${item.weightKg} kg · ${item.volumetricWeight} desi</span>
        <span>· ${escapeHtml(item.contentDescription || "Paket")}</span>
        <span>· Varış: ${escapeHtml(item.airCargoDestinationCode ? `ADB → ${item.airCargoDestinationCode}` : item.destinationDistrict)}</span>
      </div>

      ${flags.length ? `<div style="display:flex; flex-wrap:wrap; gap:5px;">${flags.map((f) => `<span class="badge">${escapeHtml(f)}</span>`).join("")}</div>` : ""}

      <div class="courier-stop-nav-row" style="margin-top:2px;">
        <a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm">Alım Adresine Git</a>
        ${item.senderPhone ? `<a href="tel:${escapeHtml(item.senderPhone)}" class="btn btn-secondary btn-sm">Göndericiyi Ara (${escapeHtml(item.senderPhone)})</a>` : ""}
      </div>

      <div class="route-card-actions">
        <button type="button" class="btn btn-primary btn-sm confirm-pickup-btn" style="width:100%;">Kapıdan Teslim Alındı</button>
      </div>
    `;

    const confirmBtn = card.querySelector(".confirm-pickup-btn");
    confirmBtn?.addEventListener("click", async () => {
      confirmBtn.disabled = true;
      confirmBtn.textContent = "Onaylanıyor...";
      try {
        const res = await authFetch(`/api/shipments/${item.id}/confirm-pickup`, { method: "PATCH" });
        showToast(res.message || `${item.trackingCode} kapıdan teslim alındı ve dağıtım havuzuna eklendi!`, "success");
        await loadCourierData();
      } catch (err) {
        showToast(err.message, "error");
        confirmBtn.disabled = false;
        confirmBtn.textContent = "Kapıdan Teslim Alındı";
      }
    });

    grid.appendChild(card);
  });
}

/* --------------------------------------------------------------------------
   SEKME 4: TAMAMLANAN SEFERLERİM
   -------------------------------------------------------------------------- */
function renderCompletedRoutesGrid(completed) {
  const grid = document.getElementById("courier-completed-grid");
  if (!grid) return;

  if (completed.length === 0) {
    grid.innerHTML = `<div class="card" style="grid-column:1 / -1; color:var(--text-muted); text-align:center; padding:32px;">Henüz tamamladığın sefer bulunmuyor.</div>`;
    return;
  }

  grid.innerHTML = completed.map((route) => `
    <article class="route-card">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px;">
        <div>
          <h3 class="mono" style="font-size:1.02rem;">${escapeHtml(route.dispatchCode)}</h3>
          <p style="font-size:0.82rem; color:var(--text-muted); margin-top:2px;">${escapeHtml(formatDate(route.createdAt))}</p>
        </div>
        <span class="badge badge-success">Tamamlandı</span>
      </div>
      <div style="display:flex; flex-wrap:wrap; gap:8px; font-size:0.84rem;">
        <span class="badge">${escapeHtml(formatCorridor(route.corridor))} Koridoru</span>
        <span class="badge mono">${escapeHtml(route.vehiclePlate)} (${escapeHtml(route.vehicleModel || "")})</span>
        <span class="badge mono">${route.deliveredCount ?? 0}/${route.shipmentCount ?? 0} Tamam</span>
        <span class="badge mono">${route.totalDistanceKm} km</span>
      </div>
    </article>
  `).join("");
}

document.addEventListener("DOMContentLoaded", () => {
  initTheme();
  initSessionControls();
  initTabs();
  initBriefingSpeech();
  initDispatchLauncherControls();
  checkSessionOnLoad();
});
