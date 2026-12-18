/* ==========================================================================
   VELO35 - DAĞITICI (KURYE) PANELİ JAVASCRIPT (js/courier.js)
   courier.html oturum, atanmış seferler, Leaflet rota haritası,
   açık sefer üstlenme ve PIN doğrulamalı teslimat işlemlerini yönetir.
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

let currentCourier = null;
let allVisibleRoutes = [];
let selectedRouteId = null;
let courierMap = null;
let courierLayerGroup = null;
let stopMarkersById = new Map();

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

function formatPackageType(pkg) {
  const map = { Envelope: "Zarf", Box: "Koli", Pallet: "Palet" };
  return map[pkg] || pkg || "Koli";
}

function formatVehicleType(type) {
  const map = { Motorcycle: "Motokurye", Van: "Panelvan", Truck: "Kamyonet", Refrigerated: "Frigorifik" };
  return map[type] || type || "—";
}

function statusBadgeClass(status) {
  if (status === "Delivered") return "badge-success";
  if (status === "InTransit") return "badge-warn";
  if (status === "Cancelled") return "badge-error";
  if (status === "OutForDelivery") return "badge-dark";
  return "";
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
      // Aşağıdaki UTC+3 yedeğine düş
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
  }, 4500);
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
      handleLogout(false);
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
   OTURUM VE GİRİŞ
   -------------------------------------------------------------------------- */
function handleLogout() {
  localStorage.removeItem(TOKEN_STORAGE_KEY);
  currentCourier = null;
  allVisibleRoutes = [];
  selectedRouteId = null;

  // Tek ortak giriş ekranına (panel.html) yönlendir
  window.location.replace("panel.html");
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

function initLoginForm() {
  const form = document.getElementById("courier-login-form");
  const emailInput = document.getElementById("courier-email");
  const passInput = document.getElementById("courier-password");
  const emailErr = document.getElementById("courier-email-error");
  const passErr = document.getElementById("courier-password-error");
  const submitBtn = document.getElementById("courier-login-submit");

  const toggleBtn = document.getElementById("courier-toggle-pass");
  const eyeOpen = document.getElementById("c-eye-open");
  const eyeClosed = document.getElementById("c-eye-closed");

  toggleBtn?.addEventListener("click", () => {
    const hidden = passInput.type === "password";
    passInput.type = hidden ? "text" : "password";
    eyeOpen?.classList.toggle("hidden", hidden);
    eyeClosed?.classList.toggle("hidden", !hidden);
  });

  document.getElementById("courier-logout-btn")?.addEventListener("click", () => handleLogout(true));

  emailInput?.addEventListener("input", () => {
    if (emailErr) emailErr.textContent = "";
    emailInput.classList.remove("is-invalid");
  });
  passInput?.addEventListener("input", () => {
    if (passErr) passErr.textContent = "";
    passInput.classList.remove("is-invalid");
  });

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = emailInput.value.trim();
    const password = passInput.value;
    let valid = true;

    if (!email) {
      if (emailErr) emailErr.textContent = "E-posta alanı zorunludur.";
      emailInput.classList.add("is-invalid");
      valid = false;
    }
    if (!password) {
      if (passErr) passErr.textContent = "Şifre alanı zorunludur.";
      passInput.classList.add("is-invalid");
      valid = false;
    }
    if (!valid) return;

    submitBtn.disabled = true;
    submitBtn.textContent = "Giriş yapılıyor...";
    try {
      const res = await authFetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password })
      }, false);

      localStorage.setItem(TOKEN_STORAGE_KEY, res.token);
      form.reset();

      if (res.role !== "Courier") {
        window.location.replace("panel.html");
        return;
      }

      showToast(`Hoş geldin, ${res.fullName}. İyi sürüşler!`, "success");
      enterCourierDashboard({ id: res.id, fullName: res.fullName, email: res.email, role: res.role });
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Dağıtıcı paneline gir";
    }
  });
}

function enterCourierDashboard(user) {
  currentCourier = { ...user, id: Number(user.id) };
  document.getElementById("courier-display-name").textContent = currentCourier.fullName || currentCourier.email;
  document.getElementById("courier-user-bar")?.classList.remove("hidden");
  document.getElementById("courier-login-section")?.classList.add("hidden");
  document.getElementById("courier-dashboard")?.classList.remove("hidden");

  setCourierTab("active");
  loadCourierRoutes();
}

/* --------------------------------------------------------------------------
   SEKMELER
   -------------------------------------------------------------------------- */
function setCourierTab(target) {
  const buttons = document.querySelectorAll("[data-ctab]");
  const panels = [
    document.getElementById("ctab-active"),
    document.getElementById("ctab-open"),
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
  }
}

function initTabs() {
  document.querySelectorAll("[data-ctab]").forEach((btn) => {
    btn.addEventListener("click", () => setCourierTab(btn.getAttribute("data-ctab") || "active"));
  });
  document.getElementById("courier-goto-open-btn")?.addEventListener("click", () => setCourierTab("open"));
  document.getElementById("courier-refresh-btn")?.addEventListener("click", () => loadCourierRoutes(true));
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
  const pendingStops = (route?.stops || []).filter((s) => s.status === "OutForDelivery");
  const stops = pendingStops.length > 0 ? pendingStops : (route?.stops || []);
  if (stops.length === 0) return null;

  const origin = `${KONAK_HUB_COORDS[0]},${KONAK_HUB_COORDS[1]}`;
  const dest = `${stops[stops.length - 1].latitude},${stops[stops.length - 1].longitude}`;
  const waypoints = stops.slice(0, -1).map((s) => `${s.latitude},${s.longitude}`).join("|");
  let url = `https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(dest)}`;
  if (waypoints) url += `&waypoints=${encodeURIComponent(waypoints)}`;
  return url;
}

function renderActiveRouteMap(route) {
  const titleEl = document.getElementById("cmap-title");
  const metaEl = document.getElementById("cmap-meta");
  const gmapsLink = document.getElementById("cmap-gmaps-link");
  const briefBox = document.getElementById("cmap-ai-brief");
  const briefText = document.getElementById("cmap-ai-brief-text");
  const providerBadge = document.getElementById("cmap-provider-badge");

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

  if (briefBox && briefText) {
    if (route.aiDispatchBrief) {
      briefText.textContent = route.aiDispatchBrief;
      if (providerBadge) providerBadge.textContent = route.optimizationProvider || "OpenRouteService";
      briefBox.classList.remove("hidden");
    } else {
      briefBox.classList.add("hidden");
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
    const isDelivered = stop.status === "Delivered";
    const isReturned = stop.status === "InTransit";
    const bg = isDelivered ? "#15803D" : isReturned ? "#D97706" : color;
    const label = isDelivered ? "✓" : isReturned ? "!" : String(stop.sequence);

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
        <small>${escapeHtml(formatPackageType(stop.packageType))} · ${stop.weightKg} kg · ${escapeHtml(formatStatus(stop.status))}</small>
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

async function loadCourierRoutes(notify = false) {
  try {
    const routes = await authFetch("/api/routes");
    allVisibleRoutes = Array.isArray(routes) ? routes : [];
    renderAllCourierViews();
    if (notify) showToast("Sefer listesi güncellendi.");
  } catch (err) {
    showToast(err.message || "Seferler yüklenemedi.", "error");
  }
}

function renderAllCourierViews() {
  const myActive = getMyActiveRoutes();
  const openRoutes = getOpenRoutes();
  const completed = getMyCompletedRoutes();

  const remainingStops = myActive.reduce(
    (sum, r) => sum + (r.stops || []).filter((s) => s.status === "OutForDelivery").length,
    0
  );
  const deliveredStops = [...myActive, ...completed].reduce(
    (sum, r) => sum + (r.stops || []).filter((s) => s.status === "Delivered").length,
    0
  );

  document.getElementById("ckpi-active-routes").textContent = String(myActive.length);
  document.getElementById("ckpi-remaining-stops").textContent = String(remainingStops);
  document.getElementById("ckpi-delivered-stops").textContent = String(deliveredStops);
  document.getElementById("ckpi-open-routes").textContent = String(openRoutes.length);

  const openBadge = document.getElementById("ctab-open-badge");
  if (openBadge) {
    openBadge.textContent = String(openRoutes.length);
    openBadge.classList.toggle("hidden", openRoutes.length === 0);
  }

  if (myActive.length > 0 && !myActive.some((r) => r.id === selectedRouteId)) {
    selectedRouteId = myActive[0].id;
  } else if (myActive.length === 0) {
    selectedRouteId = null;
  }

  renderActiveWorkspace(myActive);
  renderOpenRoutesGrid(openRoutes);
  renderCompletedRoutesGrid(completed);
}

function renderActiveWorkspace(myActive) {
  const heroBar = document.getElementById("courier-hero-bar");
  const switcher = document.getElementById("courier-route-switcher");
  const emptyBox = document.getElementById("courier-empty-active");
  const workspace = document.getElementById("courier-workspace");

  if (myActive.length === 0) {
    heroBar?.classList.add("hidden");
    switcher?.classList.add("hidden");
    workspace?.classList.add("hidden");
    emptyBox?.classList.remove("hidden");
    return;
  }

  emptyBox?.classList.add("hidden");
  heroBar?.classList.remove("hidden");
  workspace?.classList.remove("hidden");

  // Birden fazla aktif sefer varsa seçici hapları göster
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
          selectedRouteId = r.id;
          renderActiveWorkspace(myActive);
        });
        switcher.appendChild(btn);
      });
    } else {
      switcher.classList.add("hidden");
    }
  }

  const route = myActive.find((r) => r.id === selectedRouteId) || myActive[0];
  const stops = route.stops || [];
  const handledCount = stops.filter((s) => s.status !== "OutForDelivery").length;
  const deliveredCount = stops.filter((s) => s.status === "Delivered").length;
  const pct = stops.length > 0 ? Math.round((handledCount / stops.length) * 100) : 0;

  document.getElementById("ch-dispatch-code").textContent = route.dispatchCode;
  document.getElementById("ch-corridor-badge").textContent = `${formatCorridor(route.corridor)} Koridoru`;
  document.getElementById("ch-vehicle-badge").textContent = `${route.vehiclePlate} · ${route.vehicleModel}`;
  document.getElementById("ch-meta-text").textContent = `${formatVehicleType(route.vehicleType)} · ${route.totalDistanceKm} km · ~${route.estimatedDurationMinutes} dk · ${route.totalWeightKg ?? 0} kg yük`;
  document.getElementById("ch-progress-label").textContent = `${deliveredCount} / ${stops.length} Teslim (%${pct})`;
  document.getElementById("ch-progress-fill").style.width = `${pct}%`;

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
  const remaining = stops.filter((s) => s.status === "OutForDelivery").length;
  const delivered = stops.filter((s) => s.status === "Delivered").length;

  if (titleEl) titleEl.textContent = `${route.dispatchCode} · ${stops.length} Durak`;
  if (progressEl) progressEl.textContent = `${delivered} / ${stops.length} Teslim`;

  if (completeBanner && completeBtn) {
    completeBanner.classList.toggle("hidden", stops.length === 0 || remaining > 0);
    completeBtn.disabled = false;
    completeBtn.textContent = "Seferi Tamamla";
    completeBtn.onclick = async () => {
      completeBtn.disabled = true;
      completeBtn.textContent = "Tamamlanıyor...";
      try {
        const res = await authFetch(`/api/routes/${route.id}/complete`, { method: "PATCH" });
        showToast(res.message || "Sefer tamamlandı!", "success");
        await loadCourierRoutes();
      } catch (err) {
        showToast(err.message, "error");
        completeBtn.disabled = false;
        completeBtn.textContent = "Seferi Tamamla";
      }
    };
  }

  listEl.innerHTML = "";
  stops.forEach((stop) => {
    const isOut = stop.status === "OutForDelivery";
    const isDelivered = stop.status === "Delivered";
    const isReturned = stop.status === "InTransit";
    const flags = [];
    if (stop.isExpress) flags.push("Ekspres");
    if (stop.isFragile) flags.push("Kırılacak");
    if (stop.isColdChain) flags.push("Soğuk Zincir");
    if (stop.airCargoDestinationCode) flags.push(`Hava Kargo (${stop.airCargoDestinationCode})`);

    const navUrl = `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${encodeURIComponent(`${stop.latitude},${stop.longitude}`)}`;

    const li = document.createElement("li");
    li.className = `courier-stop-item${isDelivered ? " is-delivered" : ""}`;
    li.innerHTML = `
      <div class="courier-stop-top">
        <div style="display:flex; align-items:center; gap:8px;">
          <span class="courier-stop-num" style="background:${isDelivered ? "#15803D" : isReturned ? "#D97706" : color};">${isDelivered ? "✓" : stop.sequence}</span>
          <strong class="mono" style="font-size:0.86rem;">${escapeHtml(stop.trackingCode)}</strong>
        </div>
        <span class="badge ${statusBadgeClass(stop.status)}">${escapeHtml(formatStatus(stop.status))}</span>
      </div>

      <div style="font-weight:600; font-size:0.9rem; margin-top:4px;">
        ${escapeHtml(stop.recipientName)}
        ${stop.recipientPhone ? `<a href="tel:${escapeHtml(stop.recipientPhone)}" class="mono" style="margin-left:6px; font-size:0.78rem; color:var(--text-muted); text-decoration:underline;">${escapeHtml(stop.recipientPhone)}</a>` : ""}
      </div>

      <div class="courier-stop-address">
        <strong>${escapeHtml(stop.district)}</strong> — ${escapeHtml(stop.streetAddress || "Adres belirtilmedi")}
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
        ${stop.recipientPhone ? `<a href="tel:${escapeHtml(stop.recipientPhone)}" class="btn btn-secondary btn-sm">Alıcıyı ara</a>` : ""}
      </div>

      ${isOut ? `
        <form class="courier-pin-form" novalidate>
          <input type="text" class="form-input mono courier-pin-input" inputmode="numeric" maxlength="4" placeholder="PIN (4 hane)" aria-label="Müşteri teslimat PIN kodu" required>
          <button type="submit" class="btn btn-primary btn-sm deliver-btn">Teslim edildi</button>
          <button type="button" class="btn btn-danger-ghost btn-sm failed-btn">Ulaşılamadı</button>
        </form>
      ` : ""}
    `;

    li.querySelector(".focus-stop-btn")?.addEventListener("click", () => {
      const marker = stopMarkersById.get(stop.shipmentId);
      if (courierMap && marker) {
        courierMap.setView([stop.latitude, stop.longitude], 14, { animate: true });
        marker.openPopup();
        document.getElementById("courier-map")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });

    const pinForm = li.querySelector(".courier-pin-form");
    if (pinForm) {
      const pinInput = pinForm.querySelector(".courier-pin-input");
      const deliverBtn = pinForm.querySelector(".deliver-btn");
      const failedBtn = pinForm.querySelector(".failed-btn");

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
          await loadCourierRoutes();
        } catch (err) {
          showToast(err.message, "error");
          deliverBtn.disabled = false;
          deliverBtn.textContent = "Teslim edildi";
          pinInput?.select();
        }
      });

      failedBtn?.addEventListener("click", async () => {
        const note = window.prompt(`${stop.trackingCode} neden teslim edilemedi? (İsteğe bağlı not)`, "Alıcıya adreste ulaşılamadı, paket şubeye iade ediliyor.");
        if (note === null) return;

        failedBtn.disabled = true;
        failedBtn.textContent = "Kaydediliyor...";
        try {
          const res = await authFetch(`/api/shipments/${stop.shipmentId}/status`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              newStatus: "InTransit",
              description: note.trim() || `${route.dispatchCode} seferinde alıcıya ulaşılamadı, şubeye iade ediliyor.`
            })
          });
          showToast(res.message || `${stop.trackingCode} şubeye iade olarak işaretlendi.`, "success");
          await loadCourierRoutes();
        } catch (err) {
          showToast(err.message, "error");
          failedBtn.disabled = false;
          failedBtn.textContent = "Ulaşılamadı";
        }
      });
    }

    listEl.appendChild(li);
  });
}

function renderOpenRoutesGrid(openRoutes) {
  const grid = document.getElementById("courier-open-grid");
  if (!grid) return;

  if (openRoutes.length === 0) {
    grid.innerHTML = `<div class="card" style="grid-column:1 / -1; color:var(--text-muted); text-align:center; padding:32px;">Şu an atama bekleyen açık sefer bulunmuyor.</div>`;
    return;
  }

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
        <button type="button" class="btn btn-primary btn-sm claim-route-btn" style="width:100%;">Seferi Üstlen ve Başla</button>
      </div>
    `;

    const claimBtn = card.querySelector(".claim-route-btn");
    claimBtn?.addEventListener("click", async () => {
      claimBtn.disabled = true;
      claimBtn.textContent = "Üstleniliyor...";
      try {
        const res = await authFetch(`/api/routes/${route.id}/claim`, { method: "POST" });
        showToast(res.message || `${route.dispatchCode} seferini üstlendiniz.`, "success");
        selectedRouteId = route.id;
        await loadCourierRoutes();
        setCourierTab("active");
      } catch (err) {
        showToast(err.message, "error");
        claimBtn.disabled = false;
        claimBtn.textContent = "Seferi Üstlen ve Başla";
      }
    });

    grid.appendChild(card);
  });
}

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
        <span class="badge mono">${escapeHtml(route.vehiclePlate)}</span>
        <span class="badge mono">${route.deliveredCount ?? 0}/${route.shipmentCount ?? 0} Teslim</span>
        <span class="badge mono">${route.totalDistanceKm} km</span>
      </div>
    </article>
  `).join("");
}

document.addEventListener("DOMContentLoaded", () => {
  initTheme();
  initLoginForm();
  initTabs();
  checkSessionOnLoad();
});
