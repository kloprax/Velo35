/* ==========================================================================
   VELO35 - OPERASYON VE ADMİN PANELİ JAVASCRIPT (js/panel.js)
   Sadece panel.html giriş, JWT oturum ve operasyon/admin API çağrılarını yönetir.
   ========================================================================== */

// Göreli API adresi: ASP.NET Core wwwroot içinde port değişse bile doğrudan çalışır
const API_BASE = "";

// localStorage anahtar isimleri
const THEME_STORAGE_KEY = "velo35_theme";
const TOKEN_STORAGE_KEY = "velo35_jwt_token";

// Giriş yapmış aktif kullanıcının bilgilerini tutar ({ id, fullName, email, role })
let currentUser = null;

// Rota optimizasyon ve Leaflet harita durumu
const CORRIDOR_COLORS = {
  North: "#2563EB",
  South: "#EA580C",
  Central: "#334155",
  East: "#059669",
  West: "#7C3AED"
};
const KONAK_HUB_COORDS = [38.4192, 27.1287];

let allRoutes = [];
let allCouriers = [];
let panelDistricts = [];
let openShipmentModalFn = null;
let selectedRouteId = null;
let routeFilter = "all";
let showAllActiveOnMap = false;
let selectedDispatchCorridors = new Set();
let routeMap = null;
let routeLayerGroup = null;
let stopMarkersByShipmentId = new Map();

const PANEL_PACKAGE_LIMITS = {
  Envelope: { label: "Zarf", maxWeight: 2, maxDesi: 2, hint: "Zarf: maks. 2 kg · 2 desi", upgrade: "Daha ağır/büyük gönderiler için Koli ya da Palet seçin." },
  Box: { label: "Koli", maxWeight: 100, maxDesi: 300, hint: "Koli: maks. 100 kg · 300 desi", upgrade: "100 kg veya 300 desi üzerindeki yükler için Palet seçin." },
  Pallet: { label: "Palet", maxWeight: 3500, maxDesi: 5000, hint: "Palet: maks. 3500 kg · 5000 desi", upgrade: "" }
};

function getPanelPackageLimits(packageType) {
  return PANEL_PACKAGE_LIMITS[packageType] || PANEL_PACKAGE_LIMITS.Box;
}

function validatePanelPackageSpecs(packageType, weightKg, volumetricWeight) {
  const limits = getPanelPackageLimits(packageType);
  const suffix = limits.upgrade ? ` ${limits.upgrade}` : "";
  if (!Number.isFinite(weightKg) || weightKg < 0.1) return "Ağırlık en az 0,1 kg olmalıdır.";
  if (!Number.isFinite(volumetricWeight) || volumetricWeight < 0.1) return "Desi en az 0,1 olmalıdır.";
  if (weightKg > limits.maxWeight && volumetricWeight > limits.maxDesi) {
    return `${limits.label} gönderileri en fazla ${limits.maxWeight} kg ve ${limits.maxDesi} desi olabilir.${suffix}`;
  }
  if (weightKg > limits.maxWeight) {
    return `${limits.label} gönderileri en fazla ${limits.maxWeight} kg olabilir.${suffix}`;
  }
  if (volumetricWeight > limits.maxDesi) {
    return `${limits.label} gönderileri en fazla ${limits.maxDesi} desi olabilir.${suffix}`;
  }
  return null;
}

/* --------------------------------------------------------------------------
   1. YARDIMCI FONKSİYONLAR (ENUM ÇEVİRİ, TARİH, PARA, GÜVENLİK, BİLDİRİM)
   -------------------------------------------------------------------------- */

// Backend'den gelen koridor enum değerlerini Türkçe gösterir
function formatCorridor(corridor) {
  const map = {
    Central: "Merkez",
    North: "Kuzey",
    East: "Doğu",
    South: "Güney",
    West: "Batı"
  };
  return map[corridor] || corridor || "—";
}

// Backend'den gelen kargo durum enum değerlerini Türkçe gösterir
function formatStatus(status) {
  const map = {
    PendingApproval: "Onay Bekliyor",
    Received: "Alındı",
    InTransit: "Aktarmada",
    OutForDelivery: "Dağıtımda",
    Delivered: "Teslim Edildi",
    Cancelled: "İptal Edildi"
  };
  return map[status] || status || "—";
}

// Backend'den gelen kayıt kaynağı bilgisini okunur etikete çevirir
function formatSubmissionSource(source) {
  const map = {
    ManualPublic: "Manuel Talep",
    ManualRejected: "Reddedildi (48s)",
    ManualAdmin: "Panel Manuel",
    AiBranchApproval: "Şube / Mevzuat Onayı",
    AdminTest: "Admin Test",
    AI: "Velo AI"
  };
  return map[source] || "";
}

// Backend'den gelen paket tipi enum değerlerini Türkçe gösterir
function formatPackageType(packageType) {
  const map = {
    Envelope: "Zarf",
    Box: "Koli",
    Pallet: "Palet"
  };
  return map[packageType] || packageType || "Koli";
}

// Backend'den gelen araç tipi enum değerlerini Türkçe gösterir
function formatVehicleType(vehicleType) {
  const map = {
    Motorcycle: "Motokurye",
    Van: "Panelvan",
    Truck: "Kamyonet",
    Refrigerated: "Frigorifik"
  };
  return map[vehicleType] || vehicleType || "—";
}

// Backend'den gelen rol enum değerlerini Türkçe gösterir
function formatUserRole(role) {
  const map = {
    Admin: "Admin",
    Staff: "Personel",
    Courier: "Dağıtıcı"
  };
  return map[role] || role || "Personel";
}

// Duruma göre rozet CSS sınıfı döner
function statusBadgeClass(status) {
  if (status === "PendingApproval") return "badge-warn";
  if (status === "Delivered") return "badge-success";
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

// ISO UTC tarih metnini her zaman Türkiye saatine (Europe/Istanbul, UTC+3) çevirir (Örn: 30.11.2026 19:30)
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

// Ücret değerini Türk Lirası formatında gösterir
function formatCurrency(amount) {
  const value = Number(amount);
  if (Number.isNaN(value)) return "0,00 ₺";
  return `${value.toLocaleString("tr-TR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })} ₺`;
}

// XSS ve HTML attribute kırılmalarını önlemek için 5 özel karakteri (&, <, >, ", ') dönüştürür
function escapeHtml(text) {
  if (text === null || text === undefined) return "";
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Sağ altta bildirim (toast) kutusu gösterir
function showToast(message, type = "info") {
  const container = document.getElementById("toast-container");
  if (!container) return;

  const toast = document.createElement("div");
  toast.className = "toast";
  if (type === "error") toast.classList.add("toast-error");
  if (type === "success") toast.classList.add("toast-success");

  const textSpan = document.createElement("span");
  textSpan.textContent = message;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.textContent = "×";
  closeBtn.setAttribute("aria-label", "Bildirimi kapat");
  closeBtn.style.fontSize = "1.1rem";
  closeBtn.style.lineHeight = "1";
  closeBtn.addEventListener("click", () => toast.remove());

  toast.appendChild(textSpan);
  toast.appendChild(closeBtn);
  container.appendChild(toast);

  setTimeout(() => {
    if (toast.isConnected) toast.remove();
  }, 4500);
}

// JWT destekli ortak API istek fonksiyonu
async function authFetch(path, options = {}, requiresAuth = true) {
  const { timeoutMs, ...fetchOptions } = options;
  const headers = { ...(fetchOptions.headers || {}) };

  if (requiresAuth) {
    const token = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
  }

  let controller = null;
  let timeoutId = null;
  if (typeof timeoutMs === "number" && timeoutMs > 0 && !fetchOptions.signal && typeof AbortController !== "undefined") {
    controller = new AbortController();
    fetchOptions.signal = controller.signal;
    timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  }

  try {
    const response = await fetch(`${API_BASE}${path}`, {
      ...fetchOptions,
      headers
    });

    // Oturum süresi dolduysa veya yetkisizse giriş ekranına döndür
    if (response.status === 401 && requiresAuth) {
      handleUnauthorized();
      throw new Error("Oturum süreniz doldu, lütfen tekrar giriş yapın.");
    }

    let data = null;
    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      data = await response.json();
    }

    if (!response.ok) {
      const errorMessage = (data && data.message) ? data.message : `İşlem başarısız oldu (Kod: ${response.status}).`;
      const err = new Error(errorMessage);
      err.status = response.status;
      err.payload = data;
      throw err;
    }

    return data;
  } catch (err) {
    if (err?.name === "AbortError") {
      const timeoutErr = new Error("Velo AI yanıt süresi doldu.");
      timeoutErr.isTimeout = true;
      throw timeoutErr;
    }
    if (err instanceof TypeError) {
      const netErr = new Error("Sunucuya ulaşılamadı. Bu işlem ASP.NET Core sunucusu çalıştığında aktif olur.");
      netErr.isNetworkError = true;
      throw netErr;
    }
    throw err;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

// Admin AI Test istekleri için otomatik 2 tekrar (toplam 3 deneme)
const PANEL_AI_MAX_RETRIES = 2;
const PANEL_AI_ATTEMPT_TIMEOUT_MS = 28000;
const PANEL_AI_RETRY_DELAYS_MS = [900, 1500];

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryablePanelAiError(err) {
  if (!err) return false;
  if (err.isTimeout || err.isNetworkError || err.name === "AbortError") return true;
  if (typeof err.status !== "number") return true;
  return err.status === 408 || err.status >= 500;
}

async function runPanelAiWithRetry(requestFn, onRetry) {
  let lastError = null;
  for (let attempt = 0; attempt <= PANEL_AI_MAX_RETRIES; attempt++) {
    try {
      return await requestFn(attempt);
    } catch (err) {
      lastError = err;
      if (attempt >= PANEL_AI_MAX_RETRIES || !isRetryablePanelAiError(err)) {
        throw err;
      }
      const retryNumber = attempt + 1;
      if (typeof onRetry === "function") {
        onRetry(retryNumber, PANEL_AI_MAX_RETRIES, err);
      }
      await waitMs(PANEL_AI_RETRY_DELAYS_MS[attempt] || 1200);
    }
  }
  throw lastError;
}

/* --------------------------------------------------------------------------
   2. TEMA YÖNETİMİ (index.html İLE ORTAK localStorage ANAHTARI)
   -------------------------------------------------------------------------- */
function initTheme() {
  const toggleBtn = document.getElementById("theme-toggle");
  const sunIcon = document.getElementById("theme-icon-sun");
  const moonIcon = document.getElementById("theme-icon-moon");

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    if (sunIcon && moonIcon) {
      sunIcon.classList.toggle("hidden", theme === "dark");
      moonIcon.classList.toggle("hidden", theme !== "dark");
    }
  }

  const savedTheme = localStorage.getItem(THEME_STORAGE_KEY);
  const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  applyTheme(savedTheme || (prefersDark ? "dark" : "light"));

  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme");
      const next = current === "dark" ? "light" : "dark";
      localStorage.setItem(THEME_STORAGE_KEY, next);
      applyTheme(next);
    });
  }
}

/* --------------------------------------------------------------------------
   3. OTURUM KONTROLÜ, GİRİŞ VE ÇIKIŞ İŞLEMLERİ
   -------------------------------------------------------------------------- */

// 401 veya çıkış durumunda token'ı silip giriş kartını gösterir ve admin DOM verilerini temizler
function handleUnauthorized() {
  localStorage.removeItem(TOKEN_STORAGE_KEY);
  currentUser = null;
  allRoutes = [];
  allCouriers = [];
  selectedRouteId = null;
  showAllActiveOnMap = false;

  document.getElementById("dashboard-section")?.classList.add("hidden");
  document.getElementById("panel-user-bar")?.classList.add("hidden");
  document.getElementById("shipment-modal")?.classList.add("hidden");
  document.body.style.overflow = "";

  // Bir önceki Admin oturumundan açık kalabilecek sekme ve hassas tabloları temizle
  document.getElementById("admin-tab-btn")?.classList.add("hidden");
  document.getElementById("admin-ai-tab-btn")?.classList.add("hidden");
  document.getElementById("tab-admin")?.classList.add("hidden");
  document.getElementById("tab-ai-test")?.classList.add("hidden");

  allContactRequests = [];
  activeContactFilter = "all";
  document.querySelectorAll("#contact-triage-filters [data-contact-filter]").forEach((pill) => {
    pill.classList.toggle("is-active", pill.getAttribute("data-contact-filter") === "all");
  });
  const contactsList = document.getElementById("contacts-list");
  if (contactsList) contactsList.innerHTML = "";
  const staffTbody = document.getElementById("staff-tbody");
  if (staffTbody) staffTbody.innerHTML = "";
  const adminJsonBox = document.getElementById("admin-ai-json-box");
  if (adminJsonBox) adminJsonBox.classList.add("hidden");
  const adminJsonPre = document.getElementById("admin-ai-json-pre");
  if (adminJsonPre) adminJsonPre.textContent = "";
  const adminSummary = document.getElementById("admin-ai-summary");
  if (adminSummary) adminSummary.classList.add("hidden");
  document.getElementById("add-staff-form")?.reset();
  ["staff-name", "staff-email", "staff-password"].forEach((id) => {
    document.getElementById(id)?.classList.remove("is-invalid");
    const errEl = document.getElementById(`${id}-error`);
    if (errEl) errEl.textContent = "";
  });
  document.getElementById("add-vehicle-form")?.reset();

  setActiveTab("shipments", false);
  document.getElementById("login-section")?.classList.remove("hidden");
}

// Sayfa açıldığında kayıtlı JWT token'ı GET /api/auth/me ile doğrular
async function checkSessionOnLoad() {
  const token = localStorage.getItem(TOKEN_STORAGE_KEY);
  if (!token) {
    handleUnauthorized();
    return;
  }

  try {
    const user = await authFetch("/api/auth/me", { method: "GET" }, true);
    enterDashboard(user);
  } catch {
    handleUnauthorized();
  }
}

// Giriş formunu ve şifre göster/gizle butonunu başlatır
function initLoginForm() {
  const form = document.getElementById("login-form");
  const emailInput = document.getElementById("login-email");
  const passInput = document.getElementById("login-password");
  const emailError = document.getElementById("login-email-error");
  const passError = document.getElementById("login-password-error");
  const submitBtn = document.getElementById("login-submit-btn");

  const togglePassBtn = document.getElementById("toggle-password-btn");
  const eyeOpen = document.getElementById("eye-open-icon");
  const eyeClosed = document.getElementById("eye-closed-icon");
  const logoutBtn = document.getElementById("logout-btn");

  // Şifre göster / gizle
  if (togglePassBtn) {
    togglePassBtn.addEventListener("click", () => {
      const isHidden = passInput.type === "password";
      passInput.type = isHidden ? "text" : "password";
      eyeOpen.classList.toggle("hidden", isHidden);
      eyeClosed.classList.toggle("hidden", !isHidden);
    });
  }

  // Çıkış yap butonu
  if (logoutBtn) {
    logoutBtn.addEventListener("click", () => {
      handleUnauthorized();
      showToast("Oturum kapatıldı.");
    });
  }

  if (!form) return;

  emailInput.addEventListener("input", () => {
    emailError.textContent = "";
    emailInput.classList.remove("is-invalid");
  });

  passInput.addEventListener("input", () => {
    passError.textContent = "";
    passInput.classList.remove("is-invalid");
  });

  // POST /api/auth/login
  form.addEventListener("submit", async (e) => {
    e.preventDefault();

    const email = emailInput.value.trim();
    const password = passInput.value;
    let isValid = true;

    if (!email) {
      emailError.textContent = "E-posta alanı zorunludur.";
      emailInput.classList.add("is-invalid");
      isValid = false;
    }
    if (!password) {
      passError.textContent = "Şifre alanı zorunludur.";
      passInput.classList.add("is-invalid");
      isValid = false;
    }
    if (!isValid) return;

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

      if (res.role === "Courier") {
        window.location.replace("courier.html");
        return;
      }

      showToast(`Hoş geldin, ${res.fullName}.`, "success");
      enterDashboard({
        id: res.id,
        fullName: res.fullName,
        email: res.email,
        role: res.role
      });
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Giriş yap";
    }
  });
}

// Giriş başarılı olunca Dashboard'u açar ve role göre Admin alanlarını gösterir
function enterDashboard(user) {
  if (user?.role === "Courier") {
    window.location.replace("courier.html");
    return;
  }

  currentUser = user;
  const isAdmin = currentUser.role === "Admin";

  // Üst bar kullanıcı bilgisi
  document.getElementById("user-display-name").textContent = currentUser.fullName || currentUser.email;
  document.getElementById("user-role-badge").textContent = formatUserRole(currentUser.role);
  document.getElementById("panel-user-bar").classList.remove("hidden");

  // Sadece Admin rolüne özel alanları ve panelleri aç/kapat (rota planlama ileride personele de açılabilir)
  const canPlanRoutes = isAdmin;
  document.getElementById("admin-tab-btn").classList.toggle("hidden", !isAdmin);
  document.getElementById("admin-ai-tab-btn")?.classList.toggle("hidden", !isAdmin);
  document.getElementById("admin-add-vehicle-card").classList.toggle("hidden", !isAdmin);
  document.getElementById("route-planner-card")?.classList.toggle("hidden", !canPlanRoutes);
  document.getElementById("purge-completed-shipments-btn")?.classList.toggle("hidden", !isAdmin);
  document.getElementById("purge-all-shipments-btn")?.classList.toggle("hidden", !isAdmin);
  document.getElementById("purge-expired-pending-btn")?.classList.toggle("hidden", !isAdmin);

  if (!isAdmin) {
    document.getElementById("tab-admin")?.classList.add("hidden");
    document.getElementById("tab-ai-test")?.classList.add("hidden");
  }

  // Her girişte daima varsayılan Kargolar sekmesini aç (önceki Admin sekmesi asılı kalmasın)
  setActiveTab("shipments", false);

  // Giriş kartını gizle, Dashboard'u göster
  document.getElementById("login-section").classList.add("hidden");
  document.getElementById("dashboard-section").classList.remove("hidden");

  // İlk açılışta tüm temel verileri yükle
  loadPanelDistricts();
  loadCouriers();
  loadKpiSummary();
  loadShipments();
  loadPendingOverview();
  loadRoutes();
  loadFleet();
  if (isAdmin) {
    loadContactRequests();
    loadStaff();
  }
}

// 30 İzmir ilçesini (ADB hariç) panel modalındaki <select> içine koridor bazlı doldurur
async function loadPanelDistricts() {
  try {
    const districts = await authFetch("/api/districts", { method: "GET" }, false);
    if (Array.isArray(districts)) {
      panelDistricts = districts;
      populatePanelDistrictSelect(document.getElementById("sm-district"), panelDistricts, 3);
    }
  } catch {
    // Modal açılırken tekrar denenebilir
  }
}

// Aktif dağıtıcıları (Courier) sefer atama menüsü için yükler
async function loadCouriers() {
  try {
    const couriers = await authFetch("/api/auth/couriers");
    allCouriers = Array.isArray(couriers) ? couriers : [];
    renderRouteCards();
  } catch {
    allCouriers = [];
  }
}

function populatePanelDistrictSelect(selectEl, districts, selectedId = 3) {
  if (!selectEl || !Array.isArray(districts) || districts.length === 0) return;
  const izmirDistricts = districts.filter((d) => d.id !== 19);
  const corridorOrder = ["Central", "North", "East", "South", "West"];

  selectEl.innerHTML = "";
  corridorOrder.forEach((corridorKey) => {
    const groupItems = izmirDistricts.filter((d) => d.corridor === corridorKey);
    if (groupItems.length === 0) return;

    const optgroup = document.createElement("optgroup");
    optgroup.label = `${formatCorridor(corridorKey)} Koridoru`;
    groupItems.forEach((d) => {
      const opt = document.createElement("option");
      opt.value = String(d.id);
      opt.textContent = `${d.name} (${Number(d.distanceFromKonakKm).toFixed(1)} km)`;
      if (d.id === Number(selectedId)) opt.selected = true;
      optgroup.appendChild(opt);
    });
    selectEl.appendChild(optgroup);
  });
}

/* --------------------------------------------------------------------------
   4. SEKME GEÇİŞLERİ
   -------------------------------------------------------------------------- */
function setActiveTab(target, loadData = true) {
  const isAdmin = currentUser?.role === "Admin";
  const safeTarget = (target === "admin" || target === "ai-test") && !isAdmin
    ? "shipments"
    : (target || "shipments");

  const tabButtons = document.querySelectorAll(".tab-btn");
  const tabPanels = document.querySelectorAll(".tab-panel");

  tabButtons.forEach((b) => {
    const isMatch = b.getAttribute("data-tab") === safeTarget;
    b.classList.toggle("is-active", isMatch);
    b.setAttribute("aria-selected", isMatch ? "true" : "false");
  });

  tabPanels.forEach((p) => {
    const isMatch = p.id === `tab-${safeTarget}`;
    p.classList.toggle("hidden", !isMatch);
  });

  if (!loadData) return;

  // İlgili sekmeye geçildiğinde güncel veriyi tazele
  if (safeTarget === "shipments") loadShipments();
  if (safeTarget === "routes") {
    loadCouriers();
    loadPendingOverview();
    loadRoutes();
    refreshRouteMapLayout();
  }
  if (safeTarget === "fleet") loadFleet();
  if (safeTarget === "admin" && isAdmin) {
    loadContactRequests();
    loadStaff();
  }
}

function initTabs() {
  const tabButtons = document.querySelectorAll(".tab-btn");
  tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-tab");
      if ((target === "admin" || target === "ai-test") && currentUser?.role !== "Admin") {
        return;
      }
      setActiveTab(target, true);
    });
  });
}

/* --------------------------------------------------------------------------
   5. KPI ÖZET KARTLARI (GET /api/shipments/summary)
   -------------------------------------------------------------------------- */
async function loadKpiSummary() {
  try {
    const summary = await authFetch("/api/shipments/summary");
    document.getElementById("kpi-total").textContent = summary.totalShipments ?? 0;
    document.getElementById("kpi-pending").textContent = summary.pendingShipments ?? 0;
    document.getElementById("kpi-transit").textContent = summary.outForDeliveryShipments ?? 0;
    document.getElementById("kpi-delivered").textContent = summary.deliveredShipments ?? 0;
    document.getElementById("kpi-revenue").textContent = formatCurrency(summary.totalRevenue ?? 0);
    document.getElementById("kpi-fleet").textContent = `${summary.availableVehicleCount ?? 0} / ${summary.totalVehicleCount ?? 0}`;

    const pendingApprovalCount = Number(summary.pendingApprovalShipments ?? 0);
    const banner = document.getElementById("pending-approval-banner");
    const countEl = document.getElementById("pending-approval-count");
    const tabBadge = document.getElementById("tab-pending-approval-badge");

    if (countEl) countEl.textContent = String(pendingApprovalCount);
    banner?.classList.toggle("hidden", pendingApprovalCount === 0);
    if (tabBadge) {
      tabBadge.textContent = String(pendingApprovalCount);
      tabBadge.classList.toggle("hidden", pendingApprovalCount === 0);
    }
  } catch (err) {
    showToast(err.message, "error");
  }
}

/* --------------------------------------------------------------------------
   6. SEKME 1: KARGOLAR (ONAY KUYRUĞU + ARAMA + DÜZENLEME + DURUM & PIN)
   -------------------------------------------------------------------------- */
function initShipmentControls() {
  const searchInput = document.getElementById("filter-search");
  const statusSelect = document.getElementById("filter-status");
  const corridorSelect = document.getElementById("filter-corridor");
  const refreshBtn = document.getElementById("refresh-shipments-btn");
  const purgeCompletedBtn = document.getElementById("purge-completed-shipments-btn");
  const purgeAllBtn = document.getElementById("purge-all-shipments-btn");
  const filterPendingBtn = document.getElementById("filter-pending-approval-btn");
  const purgeExpiredBtn = document.getElementById("purge-expired-pending-btn");
  const openManualBtn = document.getElementById("open-staff-manual-btn");

  let searchDebounce = null;
  if (searchInput) {
    searchInput.addEventListener("input", () => {
      if (searchDebounce) clearTimeout(searchDebounce);
      searchDebounce = setTimeout(loadShipments, 240);
    });
  }

  if (statusSelect) statusSelect.addEventListener("change", loadShipments);
  if (corridorSelect) corridorSelect.addEventListener("change", loadShipments);
  if (refreshBtn) refreshBtn.addEventListener("click", () => {
    loadKpiSummary();
    loadShipments();
  });

  filterPendingBtn?.addEventListener("click", () => {
    if (statusSelect) statusSelect.value = "PendingApproval";
    loadShipments();
  });

  purgeExpiredBtn?.addEventListener("click", async () => {
    purgeExpiredBtn.disabled = true;
    try {
      const res = await authFetch("/api/shipments/pending/expired", { method: "DELETE" });
      showToast(res.message || "Süresi dolan onaysız talepler temizlendi.", "success");
      loadKpiSummary();
      loadShipments();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      purgeExpiredBtn.disabled = false;
    }
  });

  openManualBtn?.addEventListener("click", () => {
    if (typeof openShipmentModalFn === "function") {
      openShipmentModalFn("create", null);
    }
  });

  async function runBulkPurge(scope, confirmMessage, triggerBtn) {
    if (!window.confirm(confirmMessage)) return;
    const originalText = triggerBtn.textContent;
    triggerBtn.disabled = true;
    triggerBtn.textContent = "Siliniyor...";
    try {
      const res = await authFetch(`/api/shipments?scope=${scope}`, { method: "DELETE" });
      showToast(res.message || "Kargolar temizlendi.", "success");
      loadKpiSummary();
      loadShipments();
      loadPendingOverview();
      loadRoutes();
      loadFleet();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      triggerBtn.disabled = false;
      triggerBtn.textContent = originalText;
    }
  }

  purgeCompletedBtn?.addEventListener("click", () =>
    runBulkPurge(
      "completed",
      "Teslim edilmiş ve iptal edilmiş tüm kargo kayıtları kalıcı olarak silinsin mi?",
      purgeCompletedBtn
    )
  );

  purgeAllBtn?.addEventListener("click", () =>
    runBulkPurge(
      "all",
      "Sistemdeki TÜM kargolar, hareket geçmişleri ve dağıtım seferleri kalıcı olarak silinecek, araçlar müsait duruma alınacak. Onaylıyor musunuz?",
      purgeAllBtn
    )
  );
}

// GET /api/shipments?status=&corridor=&search=
async function loadShipments() {
  const tbody = document.getElementById("shipments-tbody");
  if (!tbody) return;

  const status = document.getElementById("filter-status")?.value || "";
  const corridor = document.getElementById("filter-corridor")?.value || "";
  const search = document.getElementById("filter-search")?.value?.trim() || "";

  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (corridor) params.set("corridor", corridor);
  if (search) params.set("search", search);

  const queryStr = params.toString() ? `?${params.toString()}` : "";

  try {
    const shipments = await authFetch(`/api/shipments${queryStr}`);

    if (!Array.isArray(shipments) || shipments.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--text-muted); padding:28px;">Filtreye uygun kargo bulunamadı.</td></tr>`;
      return;
    }

    tbody.innerHTML = "";
    const isAdmin = currentUser?.role === "Admin";
    shipments.forEach((shipment) => {
      const tr = document.createElement("tr");
      const isPendingApproval = shipment.status === "PendingApproval";
      const isEditable = isAdmin &&
        shipment.status !== "Delivered" &&
        shipment.status !== "Cancelled" &&
        shipment.status !== "OutForDelivery";

      if (isPendingApproval) tr.classList.add("is-pending-approval");

      // Özel taşıma rozetleri
      const flags = [];
      if (shipment.isFragile) flags.push("Kırılacak");
      if (shipment.isExpress) flags.push("Ekspres");
      if (shipment.isColdChain) flags.push("Soğuk Zincir");
      if (shipment.airCargoDestinationCode) flags.push(`ADB→${shipment.airCargoDestinationCode}`);

      const sourceLabel = formatSubmissionSource(shipment.submissionSource);

      const actionCellHtml = isPendingApproval
        ? (isAdmin
          ? `
            <div class="status-control">
              <button type="button" class="btn btn-primary btn-sm row-review-btn">İncele &amp; Onayla</button>
              <button type="button" class="btn btn-danger-ghost btn-sm row-reject-btn">Reddet</button>
            </div>
          `
          : `<span class="badge badge-warn">Admin onayı bekleniyor</span>`)
        : `
          <div class="status-control">
            <select class="form-select row-status-select" aria-label="Yeni kargo durumu">
              <option value="Received" ${shipment.status === "Received" ? "selected" : ""}>Alındı</option>
              <option value="InTransit" ${shipment.status === "InTransit" ? "selected" : ""}>Aktarmada</option>
              <option value="OutForDelivery" ${shipment.status === "OutForDelivery" ? "selected" : ""}>Dağıtımda</option>
              <option value="Delivered" ${shipment.status === "Delivered" ? "selected" : ""}>Teslim Edildi</option>
              <option value="Cancelled" ${shipment.status === "Cancelled" ? "selected" : ""}>İptal Edildi</option>
            </select>
            <input type="text" class="form-input mono row-pin-input hidden" placeholder="${isAdmin ? "PIN (boş = admin override)" : "Teslimat PIN (4 hane)"}" maxlength="6">
            <div class="row-control-btns">
              <button type="button" class="btn btn-primary btn-sm row-update-btn">Güncelle</button>
              ${isEditable ? `<button type="button" class="btn btn-secondary btn-sm row-edit-btn">Düzenle</button>` : ""}
              ${isAdmin ? `<button type="button" class="btn btn-danger-ghost btn-sm row-delete-btn" aria-label="${escapeHtml(shipment.trackingCode)} kargosunu sil">Sil</button>` : ""}
            </div>
          </div>
        `;

      const hasPin = Boolean(shipment.hasDeliveryPin) || (Boolean(shipment.deliveryPin) && shipment.deliveryPin !== "----");
      const canResendPin = isAdmin && !isPendingApproval && shipment.status !== "Delivered" && shipment.status !== "Cancelled";

      let pinCellHtml = "";
      if (!hasPin) {
        const pendingPinLabel = shipment.submissionSource === "AiBranchApproval" && isPendingApproval
          ? "Şube onayında"
          : (isPendingApproval
            ? "Onay bekliyor"
            : (shipment.status === "Delivered" || shipment.status === "Cancelled" ? "—" : "Dağıtımda üretilir"));
        pinCellHtml = `
          <div class="mono pin-cell-row">
            <span>PIN: ${escapeHtml(pendingPinLabel)}</span>
            ${canResendPin ? `<button type="button" class="pin-inline-btn row-pin-resend-btn" title="Dağıtım öncesi manuel PIN üret ve alıcıya gönder">PIN Gönder</button>` : ""}
          </div>
        `;
      } else if (isAdmin) {
        pinCellHtml = `
          <div class="mono pin-cell-row">
            <span>PIN: <strong class="pin-mask-value" data-revealed="false">••••</strong></span>
            <button type="button" class="pin-inline-btn row-pin-reveal-btn" title="Admin güvenlik görüntüleme">Göster</button>
            ${canResendPin ? `<button type="button" class="pin-inline-btn row-pin-resend-btn" title="PIN kodunu alıcı e-postasına tekrar gönder veya yenile">PIN Gönder</button>` : ""}
          </div>
          ${shipment.pinEmailSentAt ? `<div class="pin-mail-badge mono">✓ PIN maili iletildi</div>` : ""}
        `;
      } else {
        pinCellHtml = `
          <div class="mono pin-cell-row"><span>PIN: Alıcı mailinde (gizli)</span></div>
          ${shipment.pinEmailSentAt ? `<div class="pin-mail-badge mono">✓ PIN maili gönderildi</div>` : ""}
        `;
      }

      tr.innerHTML = `
        <td>
          <div class="mono" style="font-weight:600;">${escapeHtml(shipment.trackingCode)}</div>
          ${pinCellHtml}
          <div style="margin-top:6px; display:flex; flex-wrap:wrap; gap:4px;">
            <span class="badge ${statusBadgeClass(shipment.status)}">${escapeHtml(formatStatus(shipment.status))}</span>
            ${sourceLabel ? `<span class="badge mono">${escapeHtml(sourceLabel)}</span>` : ""}
          </div>
        </td>
        <td>
          <div style="font-weight:600;">${escapeHtml(shipment.recipientName)} ${shipment.recipientPhone ? `<span class="mono" style="font-size:0.76rem; color:var(--text-muted); font-weight:400;">(${escapeHtml(shipment.recipientPhone)})</span>` : ""}</div>
          ${shipment.recipientEmail ? `<div class="mono" style="font-size:0.75rem; color:var(--text-muted); margin-top:1px;">✉ ${escapeHtml(shipment.recipientEmail)}</div>` : ""}
          <div style="font-size:0.8rem; color:var(--text-muted);">${escapeHtml(shipment.streetAddress || "Adres belirtilmedi")}</div>
          <div style="font-size:0.78rem; color:var(--text-muted); margin-top:3px;">Gönderici: ${escapeHtml(shipment.senderName)}${shipment.senderPhone ? ` (${escapeHtml(shipment.senderPhone)})` : ""}</div>
        </td>
        <td>
          <div><strong>${escapeHtml(shipment.district)}</strong> · ${escapeHtml(formatCorridor(shipment.corridor))}</div>
          <div style="font-size:0.8rem; color:var(--text-body); margin-top:2px;">${escapeHtml(shipment.contentDescription || "")}</div>
          <div class="mono" style="font-size:0.78rem; color:var(--text-muted); margin-top:3px;">${escapeHtml(formatPackageType(shipment.packageType))} · ${shipment.weightKg} kg · ${shipment.volumetricWeight} desi · ${formatCurrency(shipment.fee)}</div>
          ${flags.length ? `<div style="margin-top:6px; display:flex; gap:4px; flex-wrap:wrap;">${flags.map((flag) => `<span class="badge">${escapeHtml(flag)}</span>`).join("")}</div>` : ""}
        </td>
        <td>
          ${shipment.dispatchCode
            ? `<div class="mono" style="font-weight:600;">${escapeHtml(shipment.dispatchCode)}</div><div class="mono" style="font-size:0.78rem; color:var(--text-muted);">${escapeHtml(shipment.vehiclePlate || "")}</div>`
            : `<span style="color:var(--text-muted); font-size:0.82rem;">${isPendingApproval ? "Onay bekleniyor" : "Sefer bekleniyor"}</span>`
          }
        </td>
        <td style="max-width:210px; font-size:0.82rem; color:var(--text-body);">
          ${escapeHtml(shipment.aiOperationNote || "—")}
        </td>
        <td>
          ${actionCellHtml}
        </td>
      `;

      if (isAdmin && (hasPin || canResendPin)) {
        const revealBtn = tr.querySelector(".row-pin-reveal-btn");
        const maskEl = tr.querySelector(".pin-mask-value");
        revealBtn?.addEventListener("click", () => {
          if (!maskEl) return;
          const isRevealed = maskEl.getAttribute("data-revealed") === "true";
          if (isRevealed) {
            maskEl.textContent = "••••";
            maskEl.setAttribute("data-revealed", "false");
            revealBtn.textContent = "Göster";
          } else {
            maskEl.textContent = shipment.deliveryPin || "----";
            maskEl.setAttribute("data-revealed", "true");
            revealBtn.textContent = "Gizle";
          }
        });

        const resendBtn = tr.querySelector(".row-pin-resend-btn");
        resendBtn?.addEventListener("click", async () => {
          let targetEmail = shipment.recipientEmail || "";
          if (!targetEmail) {
            const entered = window.prompt(`${shipment.trackingCode} için alıcı e-posta adresi tanımlı değil.\nPIN kodunun gönderileceği alıcı e-posta adresini girin:`, "");
            if (entered === null || !entered.trim()) return;
            targetEmail = entered.trim();
          }

          let regenerate = !hasPin;
          if (hasPin) {
            regenerate = window.confirm(
              `${shipment.trackingCode} teslimat PIN kodu ${targetEmail} adresine gönderilecek.\n\n• Yeni bir PIN üretip eskisini iptal etmek için TAMAM'a,\n• Mevcut PIN kodunu aynı şekilde tekrar göndermek için İPTAL'e basın.`
            );
          } else {
            if (!window.confirm(`${shipment.trackingCode} henüz dağıtıma çıkmadı. Şimdi teslimat PIN kodu üretilip ${targetEmail} adresine gönderilsin mi?`)) return;
          }

          resendBtn.disabled = true;
          resendBtn.textContent = "Gönderiliyor...";
          try {
            const res = await authFetch(`/api/shipments/${shipment.id}/resend-pin`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                regenerate,
                recipientEmail: targetEmail !== (shipment.recipientEmail || "") ? targetEmail : null
              })
            });
            showToast(res.message || "Teslimat PIN kodu alıcı e-postasına gönderildi.", "success");
            loadShipments();
          } catch (err) {
            showToast(err.message || "PIN e-postası gönderilemedi.", "error");
            resendBtn.disabled = false;
            resendBtn.textContent = "PIN Gönder";
          }
        });
      }

      if (isPendingApproval && isAdmin) {
        tr.querySelector(".row-review-btn")?.addEventListener("click", () => {
          openShipmentModalFn?.("approve", shipment);
        });

        const rejectBtn = tr.querySelector(".row-reject-btn");
        rejectBtn?.addEventListener("click", async () => {
          const reasonInput = window.prompt(
            `${shipment.trackingCode} talebi reddedilecek (müşteri 48 saat boyunca takip kodundan reddedildiğini görebilir, PIN geçersiz olur).\n\nİsteğe bağlı red gerekçesi yazabilirsiniz:`,
            ""
          );
          if (reasonInput === null) return;
          rejectBtn.disabled = true;
          rejectBtn.textContent = "İşleniyor...";
          try {
            const res = await authFetch(`/api/shipments/${shipment.id}/reject`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ reason: reasonInput.trim() || null })
            });
            showToast(res.message || "Talep reddedildi; 48 saat bilgilendirme için tutulacak.", "success");
            loadKpiSummary();
            loadShipments();
          } catch (err) {
            showToast(err.message, "error");
            rejectBtn.disabled = false;
            rejectBtn.textContent = "Reddet";
          }
        });
      } else if (!isPendingApproval) {
        const selectEl = tr.querySelector(".row-status-select");
        const pinInput = tr.querySelector(".row-pin-input");
        const updateBtn = tr.querySelector(".row-update-btn");

        selectEl?.addEventListener("change", () => {
          pinInput?.classList.toggle("hidden", selectEl.value !== "Delivered");
        });

        updateBtn?.addEventListener("click", async () => {
          const newStatus = selectEl.value;
          const deliveryPin = newStatus === "Delivered" ? pinInput.value.trim() : null;

          if (newStatus === "Delivered" && !isAdmin && !deliveryPin) {
            pinInput?.classList.remove("hidden");
            pinInput?.focus();
            showToast("Teslimatı tamamlamak için müşterinin 4 haneli teslimat PIN kodunu girin.", "error");
            return;
          }

          updateBtn.disabled = true;
          updateBtn.textContent = "Kaydediliyor...";

          try {
            const res = await authFetch(`/api/shipments/${shipment.id}/status`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                newStatus,
                description: null,
                deliveryPin: deliveryPin || null
              })
            });

            showToast(res.message || "Durum güncellendi.", "success");
            loadKpiSummary();
            loadShipments();
            loadPendingOverview();
            loadRoutes();
            loadFleet();
          } catch (err) {
            showToast(err.message, "error");
            updateBtn.disabled = false;
            updateBtn.textContent = "Güncelle";
          }
        });

        tr.querySelector(".row-edit-btn")?.addEventListener("click", () => {
          openShipmentModalFn?.("edit", shipment);
        });

        const deleteBtn = tr.querySelector(".row-delete-btn");
        deleteBtn?.addEventListener("click", async () => {
          if (!window.confirm(`${shipment.trackingCode} takip kodlu gönderi kalıcı olarak silinsin mi?`)) return;
          deleteBtn.disabled = true;
          deleteBtn.textContent = "...";
          try {
            const res = await authFetch(`/api/shipments/${shipment.id}`, { method: "DELETE" });
            showToast(res.message || "Gönderi silindi.", "success");
            loadKpiSummary();
            loadShipments();
            loadPendingOverview();
            loadRoutes();
            loadFleet();
          } catch (err) {
            showToast(err.message, "error");
            deleteBtn.disabled = false;
            deleteBtn.textContent = "Sil";
          }
        });
      }

      tbody.appendChild(tr);
    });
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--error-text); padding:24px;">${escapeHtml(err.message)}</td></tr>`;
  }
}

/* --------------------------------------------------------------------------
   6B. ADMİN İNCELEME / ONAY / DÜZENLEME & MANUEL KARGO EKLEME MODALI
   -------------------------------------------------------------------------- */
function initShipmentModal() {
  const modal = document.getElementById("shipment-modal");
  const form = document.getElementById("shipment-modal-form");
  const eyebrowEl = document.getElementById("shipment-modal-eyebrow");
  const titleEl = document.getElementById("shipment-modal-title");
  const metaBar = document.getElementById("shipment-modal-meta");
  const closeBtn = document.getElementById("shipment-modal-close");
  const cancelBtn = document.getElementById("sm-cancel-btn");
  const rejectBtn = document.getElementById("sm-reject-btn");
  const submitBtn = document.getElementById("sm-submit-btn");
  const liveFeeEl = document.getElementById("sm-live-fee");

  const deliveryModeEl = document.getElementById("sm-delivery-mode");
  const districtWrap = document.getElementById("sm-district-wrap");
  const districtSelect = document.getElementById("sm-district");
  const airWrap = document.getElementById("sm-air-wrap");
  const airSelect = document.getElementById("sm-air-code");
  const pkgSelect = document.getElementById("sm-pkg-type");
  const weightInput = document.getElementById("sm-weight");
  const desiInput = document.getElementById("sm-desi");
  const fragileChk = document.getElementById("sm-fragile");
  const expressChk = document.getElementById("sm-express");
  const coldChk = document.getElementById("sm-cold");
  const custWarnWrap = document.getElementById("sm-cust-warn-wrap");
  const approvalNoteWrap = document.getElementById("sm-approval-note-wrap");

  if (!modal || !form) return;

  let currentMode = "create"; // "approve" | "edit" | "create"
  let currentShipment = null;
  let quoteDebounce = null;

  const pkgLimitHintEl = document.getElementById("sm-pkg-limit-hint");

  function syncModalPackageLimits() {
    const limits = getPanelPackageLimits(pkgSelect?.value || "Box");
    if (pkgLimitHintEl) pkgLimitHintEl.textContent = limits.hint;
    if (weightInput) weightInput.max = String(limits.maxWeight);
    if (desiInput) desiInput.max = String(limits.maxDesi);
  }

  function syncModeVisibility() {
    const isAir = deliveryModeEl?.value === "air";
    districtWrap?.classList.toggle("hidden", isAir);
    airWrap?.classList.toggle("hidden", !isAir);
    syncModalPackageLimits();
    recalcModalFee(true);
  }

  deliveryModeEl?.addEventListener("change", syncModeVisibility);

  async function fetchModalFee() {
    if (!liveFeeEl) return;
    const isAir = deliveryModeEl?.value === "air";
    const districtId = isAir ? 19 : (Number(districtSelect?.value) || 1);
    const pkgType = pkgSelect?.value || "Box";
    const weightKg = Number(weightInput?.value);
    const volumetricWeight = Number(desiInput?.value);

    const specErr = validatePanelPackageSpecs(
      pkgType,
      Number.isFinite(weightKg) ? weightKg : 0,
      Number.isFinite(volumetricWeight) && volumetricWeight > 0 ? volumetricWeight : (Number.isFinite(weightKg) ? weightKg : 0)
    );
    if (specErr) {
      liveFeeEl.textContent = "Limit dışı";
      return;
    }

    try {
      const data = await authFetch("/api/shipments/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          districtId,
          airCargoDestinationCode: isAir ? (airSelect?.value || "IST") : null,
          packageType: pkgType,
          weightKg: Math.max(0.1, weightKg),
          volumetricWeight: Math.max(0.1, volumetricWeight || weightKg),
          isFragile: Boolean(fragileChk?.checked),
          isExpress: Boolean(expressChk?.checked),
          isColdChain: Boolean(coldChk?.checked)
        })
      }, false);
      liveFeeEl.textContent = formatCurrency(data.totalFee);
    } catch {
      liveFeeEl.textContent = "— ₺";
    }
  }

  function recalcModalFee(immediate = false) {
    if (quoteDebounce) clearTimeout(quoteDebounce);
    if (immediate) fetchModalFee();
    else quoteDebounce = setTimeout(fetchModalFee, 220);
  }

  pkgSelect?.addEventListener("change", () => {
    syncModalPackageLimits();
    recalcModalFee(true);
  });
  [districtSelect, airSelect, fragileChk, expressChk, coldChk].forEach((el) =>
    el?.addEventListener("change", () => recalcModalFee(true))
  );
  [weightInput, desiInput].forEach((el) =>
    el?.addEventListener("input", () => recalcModalFee(false))
  );

  function closeModal() {
    modal.classList.add("hidden");
    document.body.style.overflow = "";
    currentShipment = null;
  }

  async function openModal(mode, shipment) {
    currentMode = mode;
    currentShipment = shipment || null;

    if (panelDistricts.length === 0) {
      await loadPanelDistricts();
    }

    const isApprove = mode === "approve";
    const isEdit = mode === "edit";
    const isCreate = mode === "create";

    if (isApprove) {
      eyebrowEl.textContent = "Admin Onayı · Adres & Bilgi Kontrolü";
      titleEl.textContent = `${shipment.trackingCode} — İncele, Düzelt ve Onayla`;
      submitBtn.textContent = "Onayla ve Hub'a Al";
    } else if (isEdit) {
      eyebrowEl.textContent = "Yönetici Düzenleme";
      titleEl.textContent = `${shipment.trackingCode} — Gönderiyi Düzenle`;
      submitBtn.textContent = "Değişiklikleri Kaydet";
    } else {
      eyebrowEl.textContent = "Yetkili Panel Girişi";
      titleEl.textContent = "Yeni Manuel Kargo Oluştur";
      submitBtn.textContent = "Kargoyu Oluştur";
    }

    rejectBtn?.classList.toggle("hidden", !isApprove);
    custWarnWrap?.classList.toggle("hidden", isCreate);
    approvalNoteWrap?.classList.toggle("hidden", isCreate);

    if (shipment && metaBar) {
      const parts = [
        `<span>Takip: <strong class="mono">${escapeHtml(shipment.trackingCode)}</strong></span>`,
        `<span>Durum: <strong>${escapeHtml(formatStatus(shipment.status))}</strong></span>`
      ];
      if (shipment.submissionSource) parts.push(`<span>Kaynak: <strong>${escapeHtml(formatSubmissionSource(shipment.submissionSource))}</strong></span>`);
      if (shipment.requesterIp) parts.push(`<span>IP: <strong class="mono">${escapeHtml(shipment.requesterIp)}</strong></span>`);
      metaBar.innerHTML = parts.join("");
      metaBar.classList.remove("hidden");
    } else {
      metaBar?.classList.add("hidden");
    }

    if (shipment) {
      document.getElementById("sm-sender-name").value = shipment.senderName || "";
      document.getElementById("sm-sender-phone").value = shipment.senderPhone || "";
      document.getElementById("sm-recipient-name").value = shipment.recipientName || "";
      document.getElementById("sm-recipient-phone").value = shipment.recipientPhone || "";
      const smRecEmailEl = document.getElementById("sm-recipient-email");
      if (smRecEmailEl) smRecEmailEl.value = shipment.recipientEmail || "";
      const isAir = Boolean(shipment.airCargoDestinationCode) || shipment.districtId === 19;
      deliveryModeEl.value = isAir ? "air" : "izmir";
      populatePanelDistrictSelect(districtSelect, panelDistricts, isAir ? 3 : (shipment.districtId || 3));
      if (shipment.airCargoDestinationCode && airSelect) airSelect.value = shipment.airCargoDestinationCode;
      document.getElementById("sm-address").value = shipment.streetAddress || "";
      document.getElementById("sm-content").value = shipment.contentDescription || "";
      pkgSelect.value = shipment.packageType || "Box";
      weightInput.value = String(shipment.weightKg ?? 1);
      desiInput.value = String(shipment.volumetricWeight ?? 1);
      fragileChk.checked = Boolean(shipment.isFragile);
      expressChk.checked = Boolean(shipment.isExpress);
      coldChk.checked = Boolean(shipment.isColdChain);
      document.getElementById("sm-op-note").value = shipment.aiOperationNote || "";
      document.getElementById("sm-cust-warn").value = shipment.aiCustomerWarning || "";
      document.getElementById("sm-approval-note").value = "";
    } else {
      form.reset();
      deliveryModeEl.value = "izmir";
      populatePanelDistrictSelect(districtSelect, panelDistricts, 3);
      pkgSelect.value = "Box";
      weightInput.value = "2";
      desiInput.value = "2";
    }

    syncModeVisibility();
    modal.classList.remove("hidden");
    document.body.style.overflow = "hidden";
    document.getElementById("sm-sender-name")?.focus();
  }

  openShipmentModalFn = openModal;

  closeBtn?.addEventListener("click", closeModal);
  cancelBtn?.addEventListener("click", closeModal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.classList.contains("hidden")) closeModal();
  });

  rejectBtn?.addEventListener("click", async () => {
    if (!currentShipment) return;
    if (!window.confirm(`${currentShipment.trackingCode} talebi reddedilsin mi? Müşteri 48 saat boyunca reddedildiğini takip kodundan görebilir; sonrasında kayıt otomatik silinir.`)) return;
    rejectBtn.disabled = true;
    try {
      const reason = document.getElementById("sm-approval-note")?.value?.trim() || null;
      const res = await authFetch(`/api/shipments/${currentShipment.id}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason })
      });
      showToast(res.message || "Talep reddedildi; 48 saat bilgilendirme için tutulacak.", "success");
      closeModal();
      loadKpiSummary();
      loadShipments();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      rejectBtn.disabled = false;
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const isAir = deliveryModeEl?.value === "air";

    const basePayload = {
      senderName: document.getElementById("sm-sender-name").value.trim(),
      senderPhone: document.getElementById("sm-sender-phone").value.trim() || null,
      recipientName: document.getElementById("sm-recipient-name").value.trim(),
      recipientPhone: document.getElementById("sm-recipient-phone").value.trim() || null,
      recipientEmail: document.getElementById("sm-recipient-email")?.value?.trim() || "",
      districtId: isAir ? 19 : (Number(districtSelect.value) || 1),
      airCargoDestinationCode: isAir ? (airSelect.value || "IST") : null,
      streetAddress: document.getElementById("sm-address").value.trim(),
      contentDescription: document.getElementById("sm-content").value.trim(),
      packageType: pkgSelect.value || "Box",
      weightKg: Number(weightInput.value) || 0,
      volumetricWeight: Number(desiInput.value) || 0,
      isFragile: Boolean(fragileChk.checked),
      isExpress: Boolean(expressChk.checked),
      isColdChain: Boolean(coldChk.checked)
    };

    const specErr = validatePanelPackageSpecs(basePayload.packageType, basePayload.weightKg, basePayload.volumetricWeight);
    if (specErr) {
      showToast(specErr, "error");
      weightInput?.focus();
      return;
    }

    const originalText = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = "İşleniyor...";

    try {
      let res;
      if (currentMode === "approve" && currentShipment) {
        res = await authFetch(`/api/shipments/${currentShipment.id}/approve`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...basePayload,
            aiOperationNote: document.getElementById("sm-op-note").value.trim() || null,
            aiCustomerWarning: document.getElementById("sm-cust-warn").value.trim() || null,
            approvalNote: document.getElementById("sm-approval-note").value.trim() || null
          })
        });
      } else if (currentMode === "edit" && currentShipment) {
        res = await authFetch(`/api/shipments/${currentShipment.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...basePayload,
            aiOperationNote: document.getElementById("sm-op-note").value.trim() || null,
            aiCustomerWarning: document.getElementById("sm-cust-warn").value.trim() || null,
            approvalNote: document.getElementById("sm-approval-note").value.trim() || null
          })
        });
      } else {
        res = await authFetch("/api/shipments/manual/staff", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...basePayload,
            senderPhone: basePayload.senderPhone || "",
            recipientPhone: basePayload.recipientPhone || "",
            customerNote: document.getElementById("sm-op-note").value.trim() || null
          })
        });
      }

      showToast(res.message || "İşlem tamamlandı.", "success");
      closeModal();
      loadKpiSummary();
      loadShipments();
      loadPendingOverview();
      loadRoutes();
    } catch (err) {
      showToast(err.message || "İşlem başarısız oldu.", "error");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = originalText;
    }
  });
}

/* --------------------------------------------------------------------------
   7. SEKME 2: ROTALAR & SEFERLER (ORS + GEMINI OPTİMİZASYON & LEAFLET HARİTA)
   -------------------------------------------------------------------------- */
function getCorridorColor(corridor) {
  return CORRIDOR_COLORS[corridor] || "#18181B";
}

function ensureRouteMap() {
  const container = document.getElementById("route-map");
  if (!container) return null;

  if (typeof window.L === "undefined") {
    container.innerHTML = `<div style="display:flex; align-items:center; justify-content:center; height:100%; padding:20px; text-align:center; color:var(--text-muted); font-size:0.86rem;">Harita kütüphanesi (Leaflet) yüklenemedi. İnternet bağlantınızı kontrol edin; rota listesi aşağıda aktif olarak çalışmaktadır.</div>`;
    return null;
  }

  if (!routeMap) {
    routeMap = window.L.map(container, {
      center: KONAK_HUB_COORDS,
      zoom: 11,
      zoomControl: true
    });

    window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 19
    }).addTo(routeMap);

    routeLayerGroup = window.L.layerGroup().addTo(routeMap);
  }

  return routeMap;
}

function refreshRouteMapLayout() {
  setTimeout(() => {
    const map = ensureRouteMap();
    if (!map) return;
    map.invalidateSize();
    renderCurrentMapView();
  }, 80);
}

function buildGoogleMapsUrl(route) {
  const stops = route?.stops || [];
  if (stops.length === 0) return "";

  const origin = `${KONAK_HUB_COORDS[0]},${KONAK_HUB_COORDS[1]}`;
  const last = stops[stops.length - 1];
  const destination = `${last.latitude},${last.longitude}`;
  const waypoints = stops.slice(0, -1).map((s) => `${s.latitude},${s.longitude}`);

  const params = new URLSearchParams({
    api: "1",
    origin,
    destination,
    travelmode: "driving"
  });
  if (waypoints.length > 0) {
    params.set("waypoints", waypoints.join("|"));
  }
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

function createHubIcon() {
  return window.L.divIcon({
    className: "",
    html: `<div class="velo-map-hub">HUB · KONAK</div>`,
    iconSize: [96, 26],
    iconAnchor: [48, 13]
  });
}

function createStopIcon(sequence, color, isDelivered) {
  const bg = isDelivered ? "#15803D" : color;
  const label = isDelivered ? "✓" : String(sequence);
  return window.L.divIcon({
    className: "",
    html: `<div class="velo-map-pin" style="background:${bg};">${label}</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
    popupAnchor: [0, -14]
  });
}

function renderCurrentMapView() {
  const map = ensureRouteMap();
  if (!map || !routeLayerGroup) return;

  routeLayerGroup.clearLayers();
  stopMarkersByShipmentId.clear();

  const titleEl = document.getElementById("map-route-title");
  const metaEl = document.getElementById("map-route-meta");
  const gmapsLink = document.getElementById("map-gmaps-link");
  const briefBox = document.getElementById("map-ai-brief");
  const briefText = document.getElementById("map-ai-brief-text");
  const providerBadge = document.getElementById("map-provider-badge");
  const showAllBtn = document.getElementById("map-show-all-btn");

  if (showAllBtn) {
    showAllBtn.textContent = showAllActiveOnMap ? "Seçili Rotaya Odaklan" : "Tüm Aktif Rotalar";
  }

  // Konak Hub işaretçisi her zaman görünür
  const hubMarker = window.L.marker(KONAK_HUB_COORDS, { icon: createHubIcon() })
    .bindPopup(`<strong>Velo35 Konak Merkez Hub</strong><br>Sabah dağıtım çıkış noktası`);
  routeLayerGroup.addLayer(hubMarker);

  const bounds = [KONAK_HUB_COORDS];

  if (showAllActiveOnMap) {
    const activeRoutes = allRoutes.filter((r) => !r.isCompleted);
    const routesToDraw = activeRoutes.length > 0 ? activeRoutes : allRoutes.slice(0, 5);

    if (routesToDraw.length === 0) {
      titleEl.textContent = "Aktif sefer bulunmuyor";
      metaEl.textContent = "Sabah dağıtımını başlattığında tüm koridor rotaları burada görünür.";
      gmapsLink?.classList.add("hidden");
      briefBox?.classList.add("hidden");
      map.setView(KONAK_HUB_COORDS, 11);
      return;
    }

    routesToDraw.forEach((route) => {
      const color = getCorridorColor(route.corridor);
      const path = Array.isArray(route.routePath) && route.routePath.length > 1
        ? route.routePath
        : [KONAK_HUB_COORDS, ...(route.stops || []).map((s) => [s.latitude, s.longitude])];

      const polyline = window.L.polyline(path, { color, weight: 4.5, opacity: 0.88 });
      polyline.bindTooltip(`${escapeHtml(route.dispatchCode)} · ${escapeHtml(formatCorridor(route.corridor))} (${escapeHtml(route.vehiclePlate)})`);
      routeLayerGroup.addLayer(polyline);
      path.forEach((pt) => bounds.push(pt));

      (route.stops || []).forEach((stop) => {
        const pt = [stop.latitude, stop.longitude];
        const marker = window.L.marker(pt, {
          icon: createStopIcon(stop.sequence, color, stop.status === "Delivered")
        }).bindPopup(`
          <div style="min-width:190px; font-family:Inter,sans-serif;">
            <strong>${stop.sequence}. Durak · ${escapeHtml(stop.trackingCode)}</strong><br>
            <span style="color:#525252;">${escapeHtml(route.dispatchCode)} (${escapeHtml(formatCorridor(route.corridor))})</span><br>
            <span>${escapeHtml(stop.recipientName)} — ${escapeHtml(stop.district)}</span><br>
            <small>${escapeHtml(stop.streetAddress || "Adres belirtilmedi")}</small>
          </div>
        `);
        routeLayerGroup.addLayer(marker);
        bounds.push(pt);
      });
    });

    titleEl.textContent = `Tüm Aktif Seferler (${routesToDraw.length} araç)`;
    const totalKm = routesToDraw.reduce((sum, r) => sum + Number(r.totalDistanceKm || 0), 0);
    const totalStops = routesToDraw.reduce((sum, r) => sum + Number(r.shipmentCount || 0), 0);
    metaEl.textContent = `Toplam ${totalStops} durak · ${totalKm.toFixed(1)} km · Koridor renkleriyle gösteriliyor`;
    gmapsLink?.classList.add("hidden");
    briefBox?.classList.add("hidden");

    if (bounds.length > 1) {
      map.fitBounds(bounds, { padding: [36, 36], maxZoom: 14 });
    }
    return;
  }

  const route = allRoutes.find((r) => r.id === selectedRouteId) || allRoutes[0] || null;
  if (!route) {
    titleEl.textContent = "Henüz seçili sefer yok";
    metaEl.textContent = "Haritada görmek için yeni sabah dağıtımı başlatın.";
    gmapsLink?.classList.add("hidden");
    briefBox?.classList.add("hidden");
    renderCourierManifest(null);
    map.setView(KONAK_HUB_COORDS, 11);
    return;
  }

  selectedRouteId = route.id;
  const color = getCorridorColor(route.corridor);
  const path = Array.isArray(route.routePath) && route.routePath.length > 1
    ? route.routePath
    : [KONAK_HUB_COORDS, ...(route.stops || []).map((s) => [s.latitude, s.longitude])];

  // Çift katmanlı rota çizgisi (alt gölge + üst canlı koridor rengi)
  routeLayerGroup.addLayer(window.L.polyline(path, { color: "#FFFFFF", weight: 7.5, opacity: 0.72 }));
  routeLayerGroup.addLayer(window.L.polyline(path, { color, weight: 4.5, opacity: 0.96 }));
  path.forEach((pt) => bounds.push(pt));

  const isAdminMap = currentUser?.role === "Admin";
  (route.stops || []).forEach((stop) => {
    const pt = [stop.latitude, stop.longitude];
    const legInfo = stop.legDistanceKm != null
      ? `<br><small>Önceki noktadan: ${Number(stop.legDistanceKm).toFixed(1)} km · ~${stop.legDurationMinutes ?? 0} dk</small>`
      : "";
    const pinSummary = isAdminMap ? "Alıcı mailinde (Admin Override)" : "Alıcıdan alınacak";
    const marker = window.L.marker(pt, {
      icon: createStopIcon(stop.sequence, color, stop.status === "Delivered")
    }).bindPopup(`
      <div style="min-width:205px; font-family:Inter,sans-serif; line-height:1.45;">
        <strong>${stop.sequence}. Durak · ${escapeHtml(stop.trackingCode)}</strong><br>
        <span>${escapeHtml(stop.recipientName)}</span><br>
        <small>${escapeHtml(stop.district)} — ${escapeHtml(stop.streetAddress || "Adres belirtilmedi")}</small><br>
        <small>PIN: <strong>${escapeHtml(pinSummary)}</strong> · ${stop.weightKg} kg · ${escapeHtml(formatStatus(stop.status))}</small>
        ${legInfo}
      </div>
    `);
    routeLayerGroup.addLayer(marker);
    stopMarkersByShipmentId.set(stop.shipmentId, marker);
    bounds.push(pt);
  });

  titleEl.textContent = `${route.dispatchCode} · ${formatCorridor(route.corridor)} Koridoru · ${route.vehiclePlate}`;
  metaEl.textContent = `${route.vehicleModel} (${formatVehicleType(route.vehicleType)}) · ${route.totalDistanceKm} km · ~${route.estimatedDurationMinutes} dk · ${route.totalWeightKg ?? 0} kg`;

  if (gmapsLink) {
    const gmapsUrl = buildGoogleMapsUrl(route);
    if (gmapsUrl) {
      gmapsLink.href = gmapsUrl;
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

  renderCourierManifest(route);

  if (bounds.length > 1) {
    map.fitBounds(bounds, { padding: [38, 38], maxZoom: 14 });
  } else {
    map.setView(KONAK_HUB_COORDS, 12);
  }
}

function renderCourierManifest(route) {
  const listEl = document.getElementById("courier-stops-list");
  const titleEl = document.getElementById("manifest-title");
  const progressEl = document.getElementById("manifest-progress");
  if (!listEl) return;

  if (!route || !Array.isArray(route.stops) || route.stops.length === 0) {
    if (titleEl) titleEl.textContent = "Durak Listesi";
    if (progressEl) progressEl.textContent = "0 / 0";
    listEl.innerHTML = `<li class="courier-empty">Bir sefer seçtiğinde optimize edilmiş durak sırası, alıcı adresleri ve teslimat durumu burada görünür.</li>`;
    return;
  }

  const isAdminManifest = currentUser?.role === "Admin";
  const color = getCorridorColor(route.corridor);
  const deliveredCount = route.stops.filter((s) => s.status === "Delivered").length;
  if (titleEl) titleEl.textContent = `${route.dispatchCode} · ${route.vehiclePlate}`;
  if (progressEl) progressEl.textContent = `${deliveredCount} / ${route.stops.length} Teslim`;

  listEl.innerHTML = "";
  route.stops.forEach((stop) => {
    const isDelivered = stop.status === "Delivered";
    const flags = [];
    if (stop.isExpress) flags.push("Ekspres");
    if (stop.isFragile) flags.push("Kırılacak");
    if (stop.isColdChain) flags.push("Soğuk Zincir");
    if (stop.airCargoDestinationCode) flags.push(`ADB→${stop.airCargoDestinationCode}`);

    const li = document.createElement("li");
    li.className = `courier-stop-item${isDelivered ? " is-delivered" : ""}`;
    li.innerHTML = `
      <div class="courier-stop-top">
        <div style="display:flex; align-items:center; gap:8px;">
          <span class="courier-stop-num" style="background:${isDelivered ? "#15803D" : color};">${stop.sequence}</span>
          <strong class="mono" style="font-size:0.86rem;">${escapeHtml(stop.trackingCode)}</strong>
        </div>
        <span class="badge ${statusBadgeClass(stop.status)}">${escapeHtml(formatStatus(stop.status))}</span>
      </div>

      <div style="font-weight:600; font-size:0.88rem;">
        ${escapeHtml(stop.recipientName)}
        ${stop.recipientPhone ? `<a href="tel:${escapeHtml(stop.recipientPhone)}" class="mono" style="margin-left:6px; font-size:0.78rem; color:var(--text-muted); text-decoration:underline;">${escapeHtml(stop.recipientPhone)}</a>` : ""}
      </div>

      <div class="courier-stop-address">
        <strong>${escapeHtml(stop.district)}</strong> — ${escapeHtml(stop.streetAddress || "Adres belirtilmedi")}
      </div>

      <div class="courier-stop-meta mono">
        <span>${escapeHtml(formatPackageType(stop.packageType))} · ${stop.weightKg} kg</span>
        ${stop.legDistanceKm != null ? `<span>· +${Number(stop.legDistanceKm).toFixed(1)} km (${stop.legDurationMinutes ?? 0} dk)</span>` : ""}
        <span>· ${stop.geocodeSource === "OpenRouteService" ? "Tam Konum" : "İlçe Merkezi"}</span>
      </div>

      ${flags.length ? `<div style="display:flex; flex-wrap:wrap; gap:4px;">${flags.map((f) => `<span class="badge">${escapeHtml(f)}</span>`).join("")}</div>` : ""}
      ${stop.aiOperationNote ? `<div class="courier-stop-note">${escapeHtml(stop.aiOperationNote)}</div>` : ""}

      <div class="courier-stop-actions">
        ${isAdminManifest
          ? `<span class="mono pin-cell-row" style="margin-top:0;">PIN: <strong class="stop-pin-mask" data-revealed="false">••••</strong>${stop.deliveryPin ? `<button type="button" class="pin-inline-btn stop-pin-reveal-btn">Göster</button>` : ""}</span>`
          : `<span class="mono" style="font-size:0.78rem; color:var(--text-muted);">PIN: <strong>Alıcıdan alınacak</strong></span>`
        }
        <div style="display:flex; gap:6px; align-items:center;">
          <button type="button" class="btn btn-ghost btn-sm focus-stop-btn">Haritada gör</button>
          ${!isDelivered ? `<button type="button" class="btn btn-primary btn-sm deliver-stop-btn">${isAdminManifest ? "Teslim (Override)" : "Teslim edildi"}</button>` : ""}
        </div>
      </div>
    `;

    const stopRevealBtn = li.querySelector(".stop-pin-reveal-btn");
    const stopMaskEl = li.querySelector(".stop-pin-mask");
    stopRevealBtn?.addEventListener("click", () => {
      if (!stopMaskEl) return;
      const revealed = stopMaskEl.getAttribute("data-revealed") === "true";
      if (revealed) {
        stopMaskEl.textContent = "••••";
        stopMaskEl.setAttribute("data-revealed", "false");
        stopRevealBtn.textContent = "Göster";
      } else {
        stopMaskEl.textContent = stop.deliveryPin || "----";
        stopMaskEl.setAttribute("data-revealed", "true");
        stopRevealBtn.textContent = "Gizle";
      }
    });

    const focusBtn = li.querySelector(".focus-stop-btn");
    focusBtn?.addEventListener("click", () => {
      if (showAllActiveOnMap) {
        showAllActiveOnMap = false;
        renderCurrentMapView();
      }
      const map = ensureRouteMap();
      const marker = stopMarkersByShipmentId.get(stop.shipmentId);
      if (map && marker) {
        map.setView([stop.latitude, stop.longitude], 14, { animate: true });
        marker.openPopup();
      }
    });

    const deliverBtn = li.querySelector(".deliver-stop-btn");
    deliverBtn?.addEventListener("click", async () => {
      const isAdminUser = currentUser?.role === "Admin";
      let enteredPin = null;
      if (!isAdminUser) {
        const prompted = window.prompt(`${stop.trackingCode} teslimatı için müşterinin 4 haneli teslimat PIN kodunu girin:`, "");
        if (prompted === null) return;
        enteredPin = prompted.trim();
        if (!/^\d{4}$/.test(enteredPin)) {
          showToast("Teslimatı tamamlamak için geçerli 4 haneli PIN kodunu girin.", "error");
          return;
        }
      }

      deliverBtn.disabled = true;
      deliverBtn.textContent = "Kaydediliyor...";
      try {
        const res = await authFetch(`/api/shipments/${stop.shipmentId}/status`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            newStatus: "Delivered",
            description: `${route.dispatchCode} seferinde ${stop.sequence}. durakta teslim edildi.`,
            deliveryPin: isAdminUser ? null : enteredPin
          })
        });
        showToast(res.message || `${stop.trackingCode} teslim edildi.`, "success");
        loadKpiSummary();
        loadShipments();
        await loadRoutes();
      } catch (err) {
        showToast(err.message, "error");
        deliverBtn.disabled = false;
        deliverBtn.textContent = isAdminUser ? "Teslim (Override)" : "Teslim edildi";
      }
    });

    listEl.appendChild(li);
  });
}

// GET /api/routes/pending-overview
async function loadPendingOverview() {
  const grid = document.getElementById("pending-corridors-grid");
  const badge = document.getElementById("pending-summary-badge");
  const allBtn = document.getElementById("morning-dispatch-all-btn");
  const selBtn = document.getElementById("morning-dispatch-selected-btn");
  if (!grid) return;

  try {
    const overview = await authFetch("/api/routes/pending-overview");
    if (badge) {
      badge.textContent = `${overview.totalPendingShipments} bekleyen kargo (${overview.totalPendingWeightKg} kg) · ${overview.availableVehicleCount}/${overview.totalVehicleCount} müsait araç`;
    }

    // Bekleyen kargosu kalmayan koridorları seçimden temizle
    const activeSet = new Set((overview.corridors || []).filter((c) => c.pendingCount > 0).map((c) => c.corridor));
    selectedDispatchCorridors = new Set([...selectedDispatchCorridors].filter((c) => activeSet.has(c)));

    grid.innerHTML = "";
    (overview.corridors || []).forEach((c) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `corridor-dispatch-chip${selectedDispatchCorridors.has(c.corridor) ? " is-selected" : ""}`;
      btn.disabled = c.pendingCount === 0;

      const tags = [];
      if (c.expressCount > 0) tags.push(`${c.expressCount} Ekspres`);
      if (c.coldChainCount > 0) tags.push(`${c.coldChainCount} Soğuk`);
      if (c.palletCount > 0) tags.push(`${c.palletCount} Palet`);

      btn.innerHTML = `
        <div class="corridor-chip-top">
          <span class="corridor-chip-name">
            <span class="corridor-dot" style="background:${getCorridorColor(c.corridor)};"></span>
            <span>${escapeHtml(c.label)}</span>
          </span>
          <span class="badge mono">${c.pendingCount} kargo</span>
        </div>
        <div class="corridor-chip-meta mono">${c.totalWeightKg} kg · ${c.districts.length > 0 ? escapeHtml(c.districts.slice(0, 2).join(", ")) : "Bekleyen yok"}</div>
        ${tags.length ? `<div class="corridor-chip-tags">${tags.map((t) => `<span class="badge">${escapeHtml(t)}</span>`).join("")}</div>` : ""}
      `;

      btn.addEventListener("click", () => {
        if (selectedDispatchCorridors.has(c.corridor)) {
          selectedDispatchCorridors.delete(c.corridor);
          btn.classList.remove("is-selected");
        } else {
          selectedDispatchCorridors.add(c.corridor);
          btn.classList.add("is-selected");
        }
        updateSelectedDispatchButton();
      });

      grid.appendChild(btn);
    });

    if (allBtn) allBtn.disabled = overview.totalPendingShipments === 0 || overview.availableVehicleCount === 0;
    if (selBtn) updateSelectedDispatchButton();
  } catch (err) {
    if (badge) badge.textContent = "Bekleyen yük özeti alınamadı";
    grid.innerHTML = `<p style="grid-column:1 / -1; color:var(--error-text); font-size:0.86rem;">${escapeHtml(err.message)}</p>`;
  }
}

function updateSelectedDispatchButton() {
  const selBtn = document.getElementById("morning-dispatch-selected-btn");
  if (!selBtn) return;
  const count = selectedDispatchCorridors.size;
  selBtn.disabled = count === 0;
  selBtn.textContent = count > 0 ? `Seçili Koridorları Başlat (${count})` : "Seçili Koridorları Başlat";
}

function initRouteControls() {
  const form = document.getElementById("create-route-form");
  const select = document.getElementById("route-corridor-select");
  const submitBtn = document.getElementById("create-route-btn");
  const refreshBtn = document.getElementById("refresh-routes-btn");
  const refreshSecondaryBtn = document.getElementById("refresh-routes-secondary-btn");
  const dispatchAllBtn = document.getElementById("morning-dispatch-all-btn");
  const dispatchSelectedBtn = document.getElementById("morning-dispatch-selected-btn");
  const showAllBtn = document.getElementById("map-show-all-btn");
  const filterWrap = document.getElementById("route-filter-pills");

  const reloadAll = () => {
    loadKpiSummary();
    loadPendingOverview();
    loadRoutes();
    loadShipments();
    loadFleet();
  };

  refreshBtn?.addEventListener("click", reloadAll);
  refreshSecondaryBtn?.addEventListener("click", reloadAll);

  showAllBtn?.addEventListener("click", () => {
    showAllActiveOnMap = !showAllActiveOnMap;
    renderCurrentMapView();
  });

  filterWrap?.addEventListener("click", (e) => {
    const pill = e.target.closest(".filter-pill");
    if (!pill) return;
    filterWrap.querySelectorAll(".filter-pill").forEach((p) => p.classList.remove("is-active"));
    pill.classList.add("is-active");
    routeFilter = pill.getAttribute("data-route-filter") || "all";
    renderRouteCards();
  });

  async function runMorningDispatch(corridorsList, triggerBtn) {
    const originalText = triggerBtn.textContent;
    triggerBtn.disabled = true;
    triggerBtn.textContent = "ORS + AI optimize ediliyor...";

    try {
      const res = await authFetch("/api/routes/morning-dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          corridors: corridorsList && corridorsList.length > 0 ? corridorsList : null,
          includeAiBrief: true
        })
      });

      showToast(res.message || "Sabah dağıtımı optimize edildi!", "success");
      selectedDispatchCorridors.clear();
      if (Array.isArray(res.routes) && res.routes.length > 0) {
        selectedRouteId = res.routes[0].id;
        showAllActiveOnMap = res.routes.length > 1;
      }

      loadKpiSummary();
      loadPendingOverview();
      await loadRoutes();
      loadShipments();
      loadFleet();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      triggerBtn.disabled = false;
      triggerBtn.textContent = originalText;
      updateSelectedDispatchButton();
    }
  }

  dispatchAllBtn?.addEventListener("click", () => runMorningDispatch(null, dispatchAllBtn));
  dispatchSelectedBtn?.addEventListener("click", () => {
    if (selectedDispatchCorridors.size === 0) {
      showToast("Önce yukarıdan en az bir koridor seçin.", "error");
      return;
    }
    runMorningDispatch([...selectedDispatchCorridors], dispatchSelectedBtn);
  });

  if (!form) return;

  // Tek koridor hızlı rota başlatma (POST /api/routes)
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const corridor = select.value;

    submitBtn.disabled = true;
    submitBtn.textContent = "Optimize ediliyor...";

    try {
      const route = await authFetch("/api/routes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ corridor })
      });

      showToast(`${route.dispatchCode} seferi ${route.vehicle.licensePlate} ile başlatıldı!`, "success");
      selectedRouteId = route.id;
      showAllActiveOnMap = false;

      loadKpiSummary();
      loadPendingOverview();
      await loadRoutes();
      loadShipments();
      loadFleet();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Tek koridor başlat";
    }
  });
}

// GET /api/routes
async function loadRoutes() {
  const grid = document.getElementById("routes-grid");
  if (!grid) return;

  try {
    const routes = await authFetch("/api/routes");
    allRoutes = Array.isArray(routes) ? routes : [];

    if (allRoutes.length > 0 && !allRoutes.some((r) => r.id === selectedRouteId)) {
      const firstActive = allRoutes.find((r) => !r.isCompleted);
      selectedRouteId = (firstActive || allRoutes[0]).id;
    }

    renderRouteCards();
    renderCurrentMapView();
  } catch (err) {
    grid.innerHTML = `<div class="card" style="grid-column:1 / -1; color:var(--error-text);">${escapeHtml(err.message)}</div>`;
  }
}

function renderRouteCards() {
  const grid = document.getElementById("routes-grid");
  if (!grid) return;

  const filtered = allRoutes.filter((r) => {
    if (routeFilter === "active") return !r.isCompleted;
    if (routeFilter === "all") return true;
    return r.corridor === routeFilter;
  });

  if (filtered.length === 0) {
    grid.innerHTML = `<div class="card" style="grid-column:1 / -1; color:var(--text-muted);">Bu filtreye uygun dağıtım seferi bulunmuyor.</div>`;
    return;
  }

  grid.innerHTML = "";
  filtered.forEach((route) => {
    const card = document.createElement("article");
    const isSelected = route.id === selectedRouteId && !showAllActiveOnMap;
    card.className = `route-card${isSelected ? " is-selected" : ""}`;

    const color = getCorridorColor(route.corridor);
    const stopsHtml = (route.stops || []).map((stop) => `
      <li class="route-stop-row">
        <span class="mono">${stop.sequence}. ${escapeHtml(stop.trackingCode)} · ${escapeHtml(stop.district)}</span>
        <span class="badge ${statusBadgeClass(stop.status)}">${escapeHtml(formatStatus(stop.status))}</span>
      </li>
    `).join("");

    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px;">
        <div>
          <h3 class="mono" style="font-size:1.02rem;">${escapeHtml(route.dispatchCode)}</h3>
          <p style="font-size:0.82rem; color:var(--text-muted); margin-top:2px;">${escapeHtml(formatDate(route.createdAt))}</p>
        </div>
        <span class="badge ${route.isCompleted ? "badge-success" : "badge-dark"}">
          ${route.isCompleted ? "Tamamlandı" : "Aktif Sefer"}
        </span>
      </div>

      <div style="display:flex; flex-wrap:wrap; gap:8px; font-size:0.84rem;">
        <span class="badge" style="display:inline-flex; align-items:center; gap:6px;">
          <span class="corridor-dot" style="background:${color};"></span>
          ${escapeHtml(formatCorridor(route.corridor))} Koridoru
        </span>
        <span class="badge mono">${escapeHtml(route.vehiclePlate)} (${escapeHtml(route.vehicleModel)})</span>
        <span class="badge mono">${route.totalDistanceKm} km · ~${route.estimatedDurationMinutes} dk</span>
        <span class="badge mono">${route.deliveredCount ?? 0}/${route.shipmentCount ?? 0} Teslim</span>
        <span class="badge ${route.assignedCourierId ? "badge-info" : "badge-warn"}">
          ${route.assignedCourierId ? `Dağıtıcı: ${escapeHtml(route.assignedCourierName || "Atandı")}` : "Dağıtıcı atanmadı"}
        </span>
      </div>

      ${!route.isCompleted ? `
        <div class="route-courier-assign-row">
          <label for="assign-courier-${route.id}">Dağıtıcı:</label>
          <select id="assign-courier-${route.id}" class="form-select route-courier-select" aria-label="${escapeHtml(route.dispatchCode)} dağıtıcı ata">
            <option value="">Atanmamış (Açık sefer)</option>
            ${allCouriers.map((c) => `
              <option value="${c.id}" ${Number(route.assignedCourierId) === Number(c.id) ? "selected" : ""}>
                ${escapeHtml(c.fullName)} (${escapeHtml(c.email)})
              </option>
            `).join("")}
          </select>
        </div>
      ` : ""}

      <ul class="route-stops">
        ${stopsHtml || `<li style="color:var(--text-muted);">Durak bilgisi yok</li>`}
      </ul>

      <div class="route-card-actions">
        <button type="button" class="btn btn-secondary btn-sm show-on-map-btn">Haritada Göster</button>
        ${!route.isCompleted ? `<button type="button" class="btn btn-primary btn-sm complete-route-btn">Seferi Tamamla</button>` : ""}
      </div>
    `;

    const focusRoute = () => {
      selectedRouteId = route.id;
      showAllActiveOnMap = false;
      renderRouteCards();
      renderCurrentMapView();
      document.getElementById("route-map")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    };

    card.addEventListener("click", (e) => {
      if (e.target.closest("button, select, label")) return;
      focusRoute();
    });

    const assignSelect = card.querySelector(".route-courier-select");
    assignSelect?.addEventListener("change", async (e) => {
      e.stopPropagation();
      const rawVal = assignSelect.value;
      const courierUserId = rawVal ? Number(rawVal) : null;
      assignSelect.disabled = true;
      try {
        const res = await authFetch(`/api/routes/${route.id}/assign-courier`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ courierUserId })
        });
        showToast(res.message || "Dağıtıcı ataması güncellendi.", "success");
        await loadRoutes();
      } catch (err) {
        showToast(err.message, "error");
        assignSelect.value = route.assignedCourierId ? String(route.assignedCourierId) : "";
        assignSelect.disabled = false;
      }
    });

    card.querySelector(".show-on-map-btn")?.addEventListener("click", focusRoute);

    // PATCH /api/routes/{id}/complete
    const completeBtn = card.querySelector(".complete-route-btn");
    if (completeBtn) {
      completeBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        completeBtn.disabled = true;
        completeBtn.textContent = "Tamamlanıyor...";
        try {
          const res = await authFetch(`/api/routes/${route.id}/complete`, { method: "PATCH" });
          showToast(res.message || "Sefer tamamlandı.", "success");
          loadKpiSummary();
          loadPendingOverview();
          await loadRoutes();
          loadFleet();
        } catch (err) {
          showToast(err.message, "error");
          completeBtn.disabled = false;
          completeBtn.textContent = "Seferi Tamamla";
        }
      });
    }

    grid.appendChild(card);
  });
}

/* --------------------------------------------------------------------------
   8. SEKME 3: FİLO YÖNETİMİ (GET /api/vehicles + Admin POST & PATCH availability)
   -------------------------------------------------------------------------- */
function initFleetControls() {
  const form = document.getElementById("add-vehicle-form");
  const submitBtn = document.getElementById("add-vehicle-btn");
  if (!form) return;

  // POST /api/vehicles (Sadece Admin)
  form.addEventListener("submit", async (e) => {
    e.preventDefault();

    const licensePlate = document.getElementById("veh-plate").value.trim().toUpperCase();
    const makeModel = document.getElementById("veh-model").value.trim();
    const type = document.getElementById("veh-type").value;
    const capacityKg = Number(document.getElementById("veh-capacity").value);
    const hasColdChain = document.getElementById("veh-cold").checked;

    if (!licensePlate || !makeModel || !capacityKg || capacityKg <= 0) {
      showToast("Lütfen plaka, marka/model ve geçerli bir kapasite girin.", "error");
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "Ekleniyor...";

    try {
      const res = await authFetch("/api/vehicles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ licensePlate, makeModel, type, capacityKg, hasColdChain })
      });

      showToast(res.message || "Araç filoya eklendi.", "success");
      form.reset();
      loadKpiSummary();
      loadFleet();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Araç ekle";
    }
  });
}

// GET /api/vehicles
async function loadFleet() {
  const tbody = document.getElementById("fleet-tbody");
  if (!tbody) return;

  const isAdmin = currentUser?.role === "Admin";

  try {
    const vehicles = await authFetch("/api/vehicles");

    if (!Array.isArray(vehicles) || vehicles.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--text-muted); padding:24px;">Kayıtlı araç bulunamadı.</td></tr>`;
      return;
    }

    tbody.innerHTML = "";
    vehicles.forEach((vehicle) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td class="mono" style="font-weight:600;">${escapeHtml(vehicle.licensePlate)}</td>
        <td>${escapeHtml(vehicle.makeModel)}</td>
        <td><span class="badge">${escapeHtml(formatVehicleType(vehicle.type))}</span></td>
        <td class="mono">${vehicle.capacityKg} kg</td>
        <td>${vehicle.hasColdChain ? `<span class="badge badge-dark">Var</span>` : `<span style="color:var(--text-muted);">Yok</span>`}</td>
        <td>
          <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
            <span class="badge ${vehicle.isAvailable ? "badge-success" : "badge-warn"}">${vehicle.isAvailable ? "Müsait" : "Görevde"}</span>
            ${isAdmin ? `<button type="button" class="btn btn-secondary btn-sm toggle-avail-btn">${vehicle.isAvailable ? "Görevde Yap" : "Müsait Yap"}</button>` : ""}
          </div>
        </td>
      `;

      // PATCH /api/vehicles/{id}/availability?isAvailable=true|false (Sadece Admin)
      const toggleBtn = tr.querySelector(".toggle-avail-btn");
      if (toggleBtn) {
        toggleBtn.addEventListener("click", async () => {
          const nextAvailability = !vehicle.isAvailable;
          toggleBtn.disabled = true;
          try {
            const res = await authFetch(`/api/vehicles/${vehicle.id}/availability?isAvailable=${nextAvailability}`, { method: "PATCH" });
            showToast(res.message || "Araç durumu güncellendi.", "success");
            loadKpiSummary();
            loadFleet();
          } catch (err) {
            showToast(err.message, "error");
            toggleBtn.disabled = false;
          }
        });
      }

      tbody.appendChild(tr);
    });
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--error-text); padding:24px;">${escapeHtml(err.message)}</td></tr>`;
  }
}

/* --------------------------------------------------------------------------
   9. SEKME 4: TALEPLER & PERSONEL (SADECE ADMİN)
   -------------------------------------------------------------------------- */
const STAFF_NAME_PATTERN = /^[\p{L}]+(?:\.|['’-][\p{L}]+)*(?: [\p{L}]+(?:\.|['’-][\p{L}]+)*)*$/u;
const STAFF_EMAIL_PATTERN = /^[a-z0-9](?:[a-z0-9._%+-]*[a-z0-9])?@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
const STAFF_REPEATED_LETTER = /(\p{L})\1{2,}/u;
const STAFF_VOWEL_PATTERN = /[aeıioöuüAEIİOÖUÜ]/;
const STAFF_BLOCKED_TOKENS = new Set([
  "asdf", "asdfg", "asdfgh", "qwer", "qwert", "qwerty", "zxcv", "zxcvb",
  "jklm", "hjkl", "sdfg", "dfgh", "fghj", "yuiop"
]);

function validateStaffFields({ fullName, email, password }) {
  const errors = {};
  const normalizedName = String(fullName || "").trim().replace(/\s+/g, " ");
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const rawPassword = String(password || "");

  if (!normalizedName) {
    errors.fullName = "Ad soyad alanı zorunludur.";
  } else if (normalizedName.length < 4 || normalizedName.length > 80) {
    errors.fullName = "Ad soyad en az 4, en fazla 80 karakter olmalıdır.";
  } else if (!STAFF_NAME_PATTERN.test(normalizedName)) {
    errors.fullName = "Ad soyad yalnızca harflerden oluşmalıdır (noktalama, rakam veya sembol kullanılamaz).";
  } else {
    const words = normalizedName.split(/[^\p{L}]+/u).filter((w) => w.length >= 2);
    if (words.length < 2) {
      errors.fullName = "Lütfen geçerli bir ad ve soyad girin (Örn: Caner Demir).";
    } else {
      for (const word of words) {
        const lower = word.toLocaleLowerCase("tr-TR");
        if (STAFF_REPEATED_LETTER.test(lower) || STAFF_BLOCKED_TOKENS.has(lower)) {
          errors.fullName = "Lütfen rastgele karakterler yerine gerçek bir ad ve soyad girin.";
          break;
        }
        if (lower.length >= 4 && !STAFF_VOWEL_PATTERN.test(lower)) {
          errors.fullName = "Lütfen geçerli ve anlamlı bir ad ve soyad girin.";
          break;
        }
      }
    }
  }

  if (!normalizedEmail) {
    errors.email = "E-posta alanı zorunludur.";
  } else {
    const tld = normalizedEmail.includes(".") ? normalizedEmail.slice(normalizedEmail.lastIndexOf(".") + 1) : "";
    if (
      normalizedEmail.length > 120 ||
      normalizedEmail.includes("..") ||
      !STAFF_EMAIL_PATTERN.test(normalizedEmail) ||
      !/^[a-z]{2,}$/.test(tld)
    ) {
      errors.email = "Geçerli bir e-posta adresi girin (Örn: caner@velo35.com).";
    }
  }

  if (!rawPassword.trim() || rawPassword.length < 6) {
    errors.password = "Şifre en az 6 karakter olmalıdır (yalnızca boşluk olamaz).";
  } else if (rawPassword.length > 128) {
    errors.password = "Şifre en fazla 128 karakter olabilir.";
  } else if (new Set(rawPassword).size < 2) {
    errors.password = "Şifre tek bir tekrarlanan karakterden oluşamaz.";
  }

  return errors;
}

let allContactRequests = [];
let activeContactFilter = "all";

function getContactTriageMeta(label) {
  const key = String(label || "").trim().toLowerCase();
  if (key === "genuine") {
    return { text: "Gerçek", tagClass: "is-genuine", cardClass: "is-triage-genuine" };
  }
  if (key === "urgent") {
    return { text: "Acil", tagClass: "is-urgent", cardClass: "is-triage-urgent" };
  }
  if (key === "spam") {
    return { text: "Spam", tagClass: "is-spam", cardClass: "is-triage-spam" };
  }
  if (key === "troll") {
    return { text: "Troll", tagClass: "is-troll", cardClass: "is-triage-troll" };
  }
  if (key === "uncertain") {
    return { text: "Belirsiz", tagClass: "is-uncertain", cardClass: "is-triage-uncertain" };
  }
  return { text: "İnceleniyor", tagClass: "is-pending", cardClass: "is-triage-pending" };
}

function initAdminControls() {
  const refreshContactsBtn = document.getElementById("refresh-contacts-btn");
  const retriageContactsBtn = document.getElementById("retriage-contacts-btn");
  const contactFiltersWrap = document.getElementById("contact-triage-filters");
  const staffForm = document.getElementById("add-staff-form");
  const staffBtn = document.getElementById("add-staff-btn");

  if (refreshContactsBtn) refreshContactsBtn.addEventListener("click", loadContactRequests);
  if (retriageContactsBtn) {
    retriageContactsBtn.addEventListener("click", async () => {
      retriageContactsBtn.disabled = true;
      const originalText = retriageContactsBtn.textContent;
      retriageContactsBtn.textContent = "Analiz ediliyor...";
      try {
        const res = await authFetch("/api/contacts/retriage", { method: "POST" });
        if (Array.isArray(res?.requests)) {
          allContactRequests = res.requests;
          renderContactRequests();
        } else {
          await loadContactRequests();
        }
        showToast(res?.message || "İletişim talepleri yeniden analiz edildi.", "success");
      } catch (err) {
        showToast(err.message || "Yeniden analiz yapılamadı.", "error");
      } finally {
        retriageContactsBtn.disabled = false;
        retriageContactsBtn.textContent = originalText;
      }
    });
  }
  if (contactFiltersWrap) {
    contactFiltersWrap.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-contact-filter]");
      if (!btn) return;
      activeContactFilter = btn.getAttribute("data-contact-filter") || "all";
      contactFiltersWrap.querySelectorAll("[data-contact-filter]").forEach((pill) => {
        pill.classList.toggle("is-active", pill === btn);
      });
      renderContactRequests();
    });
  }
  if (!staffForm) return;

  const fieldMap = {
    fullName: { input: document.getElementById("staff-name"), error: document.getElementById("staff-name-error") },
    email: { input: document.getElementById("staff-email"), error: document.getElementById("staff-email-error") },
    password: { input: document.getElementById("staff-password"), error: document.getElementById("staff-password-error") }
  };

  function clearFieldError(key) {
    const entry = fieldMap[key];
    if (!entry) return;
    entry.input?.classList.remove("is-invalid");
    if (entry.error) entry.error.textContent = "";
  }

  function clearAllStaffErrors() {
    Object.keys(fieldMap).forEach(clearFieldError);
  }

  function showStaffFieldErrors(errors) {
    let firstInvalid = null;
    Object.entries(errors || {}).forEach(([key, msg]) => {
      const normalizedKey = Object.keys(fieldMap).find((k) => k.toLowerCase() === key.toLowerCase());
      if (!normalizedKey) return;
      const entry = fieldMap[normalizedKey];
      entry.input?.classList.add("is-invalid");
      if (entry.error) entry.error.textContent = msg;
      firstInvalid ??= entry.input;
    });
    firstInvalid?.focus();
  }

  Object.entries(fieldMap).forEach(([key, entry]) => {
    entry.input?.addEventListener("input", () => clearFieldError(key));
  });

  // POST /api/auth/staff
  staffForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (currentUser?.role !== "Admin") return;

    clearAllStaffErrors();

    const fullName = fieldMap.fullName.input.value.trim().replace(/\s+/g, " ");
    const email = fieldMap.email.input.value.trim().toLowerCase();
    const password = fieldMap.password.input.value;
    const role = document.getElementById("staff-role").value;

    const clientErrors = validateStaffFields({ fullName, email, password });
    const firstClientError = Object.values(clientErrors)[0];
    if (firstClientError) {
      showStaffFieldErrors(clientErrors);
      showToast(firstClientError, "error");
      return;
    }

    staffBtn.disabled = true;
    staffBtn.textContent = "Oluşturuluyor...";

    try {
      const res = await authFetch("/api/auth/staff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fullName, email, password, role })
      });

      showToast(res.message || "Personel hesabı oluşturuldu.", "success");
      staffForm.reset();
      clearAllStaffErrors();
      loadStaff();
      loadCouriers();
    } catch (err) {
      if (err?.payload?.fieldErrors) {
        showStaffFieldErrors(err.payload.fieldErrors);
      }
      showToast(err.message, "error");
    } finally {
      staffBtn.disabled = false;
      staffBtn.textContent = "Personel oluştur";
    }
  });
}

// GET /api/contacts (panelde göstermeden önce AI sınıflandırması tamamlanmış talepleri çeker)
async function loadContactRequests() {
  const listEl = document.getElementById("contacts-list");
  if (!listEl) return;

  listEl.innerHTML = `<div class="card contact-empty-state">Talepler Velo AI ile inceleniyor...</div>`;

  try {
    const requests = await authFetch("/api/contacts");
    allContactRequests = Array.isArray(requests) ? requests : [];
    renderContactRequests();
  } catch (err) {
    listEl.innerHTML = `<div class="card contact-empty-state" style="color:var(--error-text);">${escapeHtml(err.message)}</div>`;
  }
}

function renderContactRequests() {
  const listEl = document.getElementById("contacts-list");
  if (!listEl) return;

  if (allContactRequests.length === 0) {
    listEl.innerHTML = `<div class="card contact-empty-state">Gelen iletişim talebi bulunmuyor.</div>`;
    return;
  }

  const filtered = allContactRequests.filter((request) => {
    const label = String(request.aiTriageLabel || "").toLowerCase();
    if (activeContactFilter === "genuine") return label === "genuine" || label === "urgent";
    if (activeContactFilter === "junk") return label === "troll" || label === "spam";
    if (activeContactFilter === "unread") return !request.isRead;
    return true;
  });

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="card contact-empty-state">Bu filtreye uyan iletişim talebi bulunmuyor.</div>`;
    return;
  }

  listEl.innerHTML = "";
  filtered.forEach((request) => {
    const triage = getContactTriageMeta(request.aiTriageLabel);
    const reasonText = (request.aiTriageReason || "").trim();
    const card = document.createElement("article");
    card.className = `card contact-request-card ${triage.cardClass}${request.isRead ? " is-read" : ""}`;

    card.innerHTML = `
      <div class="contact-card-head">
        <div class="contact-sender-meta">
          <div class="contact-sender-name">${escapeHtml(request.fullNameOrCompany)}</div>
          <div class="contact-sender-sub mono">
            <span>${escapeHtml(request.email)}</span>
            <span aria-hidden="true">·</span>
            <span>${escapeHtml(formatDate(request.createdAt))}</span>
          </div>
        </div>
        <div class="contact-card-actions">
          ${request.isRead
            ? `<span class="badge badge-success">Okundu</span>`
            : `<button type="button" class="btn btn-primary btn-sm mark-read-btn">Okundu İşaretle</button>`
          }
          <button type="button" class="btn btn-danger-ghost btn-sm delete-contact-btn" title="Talebi sil">Sil</button>
        </div>
      </div>

      <p class="contact-card-message">${escapeHtml(request.message || "—")}</p>

      <div class="contact-card-foot">
        <span class="contact-ai-reason">${reasonText ? `Velo AI: ${escapeHtml(reasonText)}` : ""}</span>
        <span class="contact-ai-tag mono ${triage.tagClass}" title="${escapeHtml(reasonText || `Velo AI sınıflandırması: ${triage.text}`)}">
          <span class="contact-ai-tag-spark" aria-hidden="true">✦</span>
          <span>${escapeHtml(triage.text)}</span>
        </span>
      </div>
    `;

    // PATCH /api/contacts/{id}/read
    const readBtn = card.querySelector(".mark-read-btn");
    if (readBtn) {
      readBtn.addEventListener("click", async () => {
        readBtn.disabled = true;
        try {
          const res = await authFetch(`/api/contacts/${request.id}/read`, { method: "PATCH" });
          request.isRead = true;
          showToast(res.message || "Okundu olarak işaretlendi.", "success");
          renderContactRequests();
        } catch (err) {
          showToast(err.message, "error");
          readBtn.disabled = false;
        }
      });
    }

    // DELETE /api/contacts/{id}
    const deleteBtn = card.querySelector(".delete-contact-btn");
    if (deleteBtn) {
      deleteBtn.addEventListener("click", async () => {
        if (!window.confirm(`"${request.fullNameOrCompany}" iletişim talebini silmek istediğine emin misin?`)) {
          return;
        }
        deleteBtn.disabled = true;
        try {
          const res = await authFetch(`/api/contacts/${request.id}`, { method: "DELETE" });
          allContactRequests = allContactRequests.filter((item) => item.id !== request.id);
          showToast(res.message || "İletişim talebi silindi.", "success");
          renderContactRequests();
        } catch (err) {
          showToast(err.message, "error");
          deleteBtn.disabled = false;
        }
      });
    }

    listEl.appendChild(card);
  });
}

// GET /api/auth/staff
async function loadStaff() {
  const tbody = document.getElementById("staff-tbody");
  if (!tbody) return;

  try {
    const staff = await authFetch("/api/auth/staff");

    if (!Array.isArray(staff) || staff.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" style="text-align:center; color:var(--text-muted); padding:24px;">Kayıtlı personel yok.</td></tr>`;
      return;
    }

    tbody.innerHTML = "";
    const myId = Number(currentUser?.id);

    staff.forEach((member) => {
      const isSelf = Number(member.id) === myId;
      const roleLabel = formatUserRole(member.role);
      const badgeCls = member.role === "Admin" ? "badge-dark" : member.role === "Courier" ? "badge-info" : "";

      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>
          <div style="font-weight:600;">${escapeHtml(member.fullName)}</div>
          <div class="mono" style="font-size:0.78rem; color:var(--text-muted);">${escapeHtml(member.email)}</div>
        </td>
        <td><span class="badge ${badgeCls}">${escapeHtml(roleLabel)}</span></td>
        <td class="mono" style="font-size:0.8rem; color:var(--text-muted);">${escapeHtml(formatDate(member.createdAt))}</td>
        <td>
          ${isSelf
            ? `<span class="badge mono" style="font-size:0.72rem;">Siz</span>`
            : `<button type="button" class="btn btn-danger-ghost btn-sm delete-staff-btn" aria-label="${escapeHtml(member.fullName)} hesabını sil">Sil</button>`
          }
        </td>
      `;

      const deleteBtn = tr.querySelector(".delete-staff-btn");
      if (deleteBtn) {
        deleteBtn.addEventListener("click", async () => {
          const extraWarn = member.role === "Courier"
            ? " Üzerinde aktif sefer varsa açık sefer havuzuna düşecektir."
            : "";
          if (!window.confirm(`${member.fullName} (${member.email}) hesabını kalıcı olarak silmek istediğinize emin misiniz?${extraWarn}`)) {
            return;
          }

          deleteBtn.disabled = true;
          deleteBtn.textContent = "Siliniyor...";
          try {
            const res = await authFetch(`/api/auth/staff/${member.id}`, { method: "DELETE" });
            showToast(res.message || "Personel hesabı silindi.", "success");
            loadStaff();
            loadCouriers();
            if (member.role === "Courier" || res.unassignedActiveRoutes > 0) {
              loadRoutes();
            }
          } catch (err) {
            showToast(err.message, "error");
            deleteBtn.disabled = false;
            deleteBtn.textContent = "Sil";
          }
        });
      }

      tbody.appendChild(tr);
    });
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="4" style="text-align:center; color:var(--error-text); padding:24px;">${escapeHtml(err.message)}</td></tr>`;
  }
}

/* --------------------------------------------------------------------------
   10. SEKME 5: YAPAY ZEKA TEST PANELİ (SADECE ADMİN — POST /api/shipments/ai/admin-test)
   -------------------------------------------------------------------------- */
function initAdminAiTest() {
  const form = document.getElementById("admin-ai-form");
  const composerBox = document.getElementById("admin-ai-composer-box");
  const textarea = document.getElementById("admin-ai-prompt-input");
  const saveCheckbox = document.getElementById("admin-ai-save-checkbox");
  const submitBtn = document.getElementById("admin-ai-submit-btn");

  const imageUploadBtn = document.getElementById("admin-image-upload-btn");
  const imageInput = document.getElementById("admin-ai-image-input");
  const imagePreviews = document.getElementById("admin-ai-image-previews");
  const audioUploadBtn = document.getElementById("admin-audio-upload-btn");
  const audioInput = document.getElementById("admin-ai-audio-input");
  const audioPreview = document.getElementById("admin-ai-audio-preview");
  const audioNameEl = document.getElementById("admin-ai-audio-name");
  const audioSizeEl = document.getElementById("admin-ai-audio-size");
  const audioPlayer = document.getElementById("admin-ai-audio-player");
  const audioRemoveBtn = document.getElementById("admin-ai-audio-remove-btn");
  const mediaHintEl = document.getElementById("admin-ai-media-hint");
  const summaryBox = document.getElementById("admin-ai-summary");
  const summaryText = document.getElementById("admin-ai-summary-text");
  const jsonBox = document.getElementById("admin-ai-json-box");
  const jsonPre = document.getElementById("admin-ai-json-pre");

  const micBtn = document.getElementById("admin-mic-btn");
  const micLabel = document.getElementById("admin-mic-btn-label");
  const recBar = document.getElementById("admin-ai-recording-bar");
  const recTimer = document.getElementById("admin-rec-timer");
  const recStopBtn = document.getElementById("admin-rec-stop-btn");
  const recCancelBtn = document.getElementById("admin-rec-cancel-btn");
  const transcribingBar = document.getElementById("admin-ai-transcribing-bar");

  if (!form || !textarea) return;

  const MAX_IMAGES = 3;
  const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
  const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
  const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif"]);
  const AUDIO_EXTS = new Set([".webm", ".ogg", ".oga", ".opus", ".m4a", ".mp4", ".mp3", ".wav", ".aac", ".flac"]);

  let selectedImages = [];
  let selectedAudio = null;
  let isTranscribing = false;
  let mediaRecorder = null;
  let activeStream = null;
  let chunks = [];
  let timerInterval = null;
  let elapsedSec = 0;
  let cancelRequested = false;

  const extOf = (name) => {
    const dot = (name || "").lastIndexOf(".");
    return dot >= 0 ? name.slice(dot).toLowerCase() : "";
  };
  const fmtSize = (b) => b < 1024 ? `${b || 0} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`;
  const isImageFile = (f) => (f.type && f.type.startsWith("image/")) || IMAGE_EXTS.has(extOf(f.name));
  const isAudioFile = (f) => (f.type && f.type.startsWith("audio/")) || AUDIO_EXTS.has(extOf(f.name));
  const isRecording = () => Boolean(mediaRecorder && mediaRecorder.state === "recording");

  function syncSubmitLabel() {
    if (submitBtn.disabled) return;
    submitBtn.textContent = saveCheckbox?.checked ? "Test gönderisi oluştur" : "Sadece analiz et (önizle)";
  }
  saveCheckbox?.addEventListener("change", syncSubmitLabel);

  function updateMediaHint() {
    if (!mediaHintEl) return;
    const parts = [];
    if (selectedImages.length > 0) parts.push(`${selectedImages.length}/${MAX_IMAGES} görsel`);
    if (selectedAudio) parts.push("1 ses");
    mediaHintEl.textContent = parts.length > 0 ? parts.join(" · ") : "Sürükle-bırak · Ctrl+V";
  }

  function renderImages() {
    if (!imagePreviews) return;
    imagePreviews.innerHTML = "";
    if (selectedImages.length === 0) {
      imagePreviews.classList.add("hidden");
      updateMediaHint();
      return;
    }
    selectedImages.forEach((item, index) => {
      const chip = document.createElement("div");
      chip.className = "ai-image-chip";
      chip.innerHTML = `
        <img class="ai-image-thumb" src="${item.url}" alt="${escapeHtml(item.file.name)}">
        <div class="ai-image-info">
          <span class="ai-image-name" title="${escapeHtml(item.file.name)}">${escapeHtml(item.file.name)}</span>
          <span class="ai-image-size mono">${fmtSize(item.file.size)}</span>
        </div>
        <button type="button" class="ai-media-remove" aria-label="Görseli kaldır">×</button>
      `;
      chip.querySelector(".ai-media-remove")?.addEventListener("click", () => {
        URL.revokeObjectURL(item.url);
        selectedImages.splice(index, 1);
        renderImages();
      });
      imagePreviews.appendChild(chip);
    });
    imagePreviews.classList.remove("hidden");
    updateMediaHint();
  }

  function addImages(fileList) {
    for (const file of Array.from(fileList || [])) {
      if (selectedImages.length >= MAX_IMAGES) {
        showToast(`En fazla ${MAX_IMAGES} görsel ekleyebilirsiniz.`, "error");
        break;
      }
      if (!isImageFile(file) || file.size === 0 || file.size > MAX_IMAGE_BYTES) {
        showToast(`Görsel eklenemedi: ${file.name}`, "error");
        continue;
      }
      selectedImages.push({ file, url: URL.createObjectURL(file) });
    }
    renderImages();
  }

  function setAudio(file) {
    if (!file) {
      if (selectedAudio) {
        URL.revokeObjectURL(selectedAudio.url);
        selectedAudio = null;
      }
      if (audioPlayer) {
        audioPlayer.pause();
        audioPlayer.removeAttribute("src");
        audioPlayer.load();
      }
      audioPreview?.classList.add("hidden");
      updateMediaHint();
      return;
    }
    if (!isAudioFile(file) || file.size === 0 || file.size > MAX_AUDIO_BYTES) {
      showToast(`Ses dosyası eklenemedi: ${file.name}`, "error");
      return;
    }
    if (selectedAudio) URL.revokeObjectURL(selectedAudio.url);
    const url = URL.createObjectURL(file);
    selectedAudio = { file, url };
    if (audioNameEl) audioNameEl.textContent = file.name;
    if (audioSizeEl) audioSizeEl.textContent = fmtSize(file.size);
    if (audioPlayer) audioPlayer.src = url;
    audioPreview?.classList.remove("hidden");
    updateMediaHint();
  }

  function clearMedia() {
    selectedImages.forEach((i) => URL.revokeObjectURL(i.url));
    selectedImages = [];
    renderImages();
    setAudio(null);
  }

  imageUploadBtn?.addEventListener("click", () => imageInput?.click());
  imageInput?.addEventListener("change", () => {
    addImages(imageInput.files);
    imageInput.value = "";
  });

  audioUploadBtn?.addEventListener("click", () => audioInput?.click());
  audioInput?.addEventListener("change", () => {
    const file = audioInput.files?.[0];
    if (file) setAudio(file);
    audioInput.value = "";
  });
  audioRemoveBtn?.addEventListener("click", () => setAudio(null));

  if (composerBox) {
    let dragDepth = 0;
    composerBox.addEventListener("dragenter", (e) => {
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
        dragDepth++;
        composerBox.classList.add("is-dragover");
      }
    });
    composerBox.addEventListener("dragover", (e) => {
      if (e.dataTransfer?.types?.includes("Files")) e.preventDefault();
    });
    composerBox.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) composerBox.classList.remove("is-dragover");
    });
    composerBox.addEventListener("drop", (e) => {
      e.preventDefault();
      dragDepth = 0;
      composerBox.classList.remove("is-dragover");
      const files = Array.from(e.dataTransfer?.files || []);
      const imgs = files.filter(isImageFile);
      const aud = files.find(isAudioFile);
      if (imgs.length) addImages(imgs);
      if (aud) setAudio(aud);
    });
  }

  textarea.addEventListener("paste", (e) => {
    const pasted = Array.from(e.clipboardData?.items || [])
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter(Boolean);
    if (pasted.length > 0) {
      e.preventDefault();
      addImages(pasted);
      showToast("Panodaki görsel eklendi.");
    }
  });

  document.querySelectorAll(".admin-quick-sample").forEach((btn) => {
    btn.addEventListener("click", () => {
      textarea.value = btn.getAttribute("data-sample") || "";
      textarea.focus();
    });
  });

  function releaseMic() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
    if (activeStream) {
      activeStream.getTracks().forEach((t) => t.stop());
      activeStream = null;
    }
    mediaRecorder = null;
    micBtn?.classList.remove("is-listening");
    micBtn?.setAttribute("aria-pressed", "false");
    if (micLabel) micLabel.textContent = "Ses kaydet";
    recBar?.classList.add("hidden");
  }

  async function transcribeRecording(file) {
    const transcribingTextEl = transcribingBar?.querySelector("span:last-child");
    const defaultText = transcribingTextEl?.textContent || "Ses kaydı Velo AI ile metne çevriliyor...";
    isTranscribing = true;
    submitBtn.disabled = true;
    if (micBtn) micBtn.disabled = true;
    transcribingBar?.classList.remove("hidden");
    try {
      const data = await runPanelAiWithRetry(
        () => {
          const fd = new FormData();
          fd.append("audio", file, file.name);
          return authFetch("/api/shipments/ai/transcribe", {
            method: "POST",
            body: fd,
            timeoutMs: PANEL_AI_ATTEMPT_TIMEOUT_MS
          }, false);
        },
        (retryNumber, maxRetries) => {
          if (transcribingTextEl) {
            transcribingTextEl.textContent = retryNumber < maxRetries
              ? `Ses çözümlenemedi, tekrar deneniyor (${retryNumber}/${maxRetries})...`
              : `Ses çözümlenemedi, son deneme (${retryNumber}/${maxRetries})...`;
          }
        }
      );
      if (data?.text) {
        const prev = textarea.value.trim();
        textarea.value = prev ? `${prev} ${data.text}` : data.text;
        showToast("Ses kaydı metne çevrildi.", "success");
      } else {
        setAudio(file);
        showToast("Metin boş döndü; ses dosyası doğrudan eklendi.");
      }
    } catch (err) {
      setAudio(file);
      showToast(`${err.message} Ses dosyası eklendi.`, "error");
    } finally {
      isTranscribing = false;
      if (transcribingTextEl) transcribingTextEl.textContent = defaultText;
      transcribingBar?.classList.add("hidden");
      if (micBtn) micBtn.disabled = false;
      submitBtn.disabled = false;
      syncSubmitLabel();
    }
  }

  micBtn?.addEventListener("click", async () => {
    if (isRecording()) {
      cancelRequested = false;
      mediaRecorder.stop();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      showToast("Tarayıcınız canlı ses kaydını desteklemiyor.", "error");
      return;
    }
    try {
      activeStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"]
        .find((m) => MediaRecorder.isTypeSupported?.(m)) || "";
      mediaRecorder = mimeType ? new MediaRecorder(activeStream, { mimeType }) : new MediaRecorder(activeStream);
      chunks = [];
      cancelRequested = false;
      elapsedSec = 0;
      if (recTimer) recTimer.textContent = "00:00";

      mediaRecorder.addEventListener("dataavailable", (e) => {
        if (e.data?.size > 0) chunks.push(e.data);
      });
      mediaRecorder.addEventListener("stop", async () => {
        const cancelled = cancelRequested;
        const mime = mediaRecorder?.mimeType || mimeType || "audio/webm";
        const recorded = chunks;
        chunks = [];
        releaseMic();
        if (cancelled) return;
        const blob = new Blob(recorded, { type: mime });
        if (blob.size < 400) {
          showToast("Ses kaydı çok kısa.", "error");
          return;
        }
        const ext = mime.includes("ogg") ? "ogg" : mime.includes("mp4") ? "m4a" : "webm";
        await transcribeRecording(new File([blob], `voice-recording.${ext}`, { type: mime }));
      });

      mediaRecorder.start(250);
      micBtn.classList.add("is-listening");
      micBtn.setAttribute("aria-pressed", "true");
      if (micLabel) micLabel.textContent = "Kaydı bitir";
      recBar?.classList.remove("hidden");
      timerInterval = setInterval(() => {
        elapsedSec++;
        const mm = String(Math.floor(elapsedSec / 60)).padStart(2, "0");
        const ss = String(elapsedSec % 60).padStart(2, "0");
        if (recTimer) recTimer.textContent = `${mm}:${ss}`;
      }, 1000);
    } catch {
      releaseMic();
      showToast("Mikrofon başlatılamadı.", "error");
    }
  });

  recStopBtn?.addEventListener("click", () => {
    if (isRecording()) {
      cancelRequested = false;
      mediaRecorder.stop();
    }
  });
  recCancelBtn?.addEventListener("click", () => {
    if (isRecording()) {
      cancelRequested = true;
      mediaRecorder.stop();
    }
  });

  function renderAdminLabel(data, saved) {
    const modeBadge = document.getElementById("admin-lbl-mode-badge");
    if (modeBadge) {
      modeBadge.textContent = saved ? "Kaydedildi" : "Önizleme";
      modeBadge.className = `badge mono ${saved ? "badge-success" : "badge-warn"}`;
    }
    document.getElementById("admin-lbl-tracking").textContent = data.trackingCode || "—";
    document.getElementById("admin-lbl-pin").textContent = data.deliveryPin || "----";
    document.getElementById("admin-lbl-sender").textContent = data.senderName || "—";
    document.getElementById("admin-lbl-sender-phone").textContent = data.senderPhone || "—";
    document.getElementById("admin-lbl-receiver").textContent = data.recipientName || "—";
    document.getElementById("admin-lbl-receiver-phone").textContent = data.recipientPhone || "—";
    document.getElementById("admin-lbl-district").textContent = data.airCargoDestinationCode
      ? `${data.district} → ${data.airCargoDestinationCode}`
      : (data.district || "—");
    document.getElementById("admin-lbl-corridor").textContent = formatCorridor(data.corridor);
    document.getElementById("admin-lbl-address").textContent = data.streetAddress || "—";
    document.getElementById("admin-lbl-specs").textContent = `${data.contentDescription || "Test"} · ${formatPackageType(data.packageType)} · ${data.weightKg} kg`;
    document.getElementById("admin-lbl-eta").textContent = formatDate(data.estimatedDeliveryAt);
    document.getElementById("admin-lbl-price").textContent = formatCurrency(data.fee);

    const tagsWrap = document.getElementById("admin-lbl-tags");
    tagsWrap.innerHTML = "";
    const tags = [];
    if (data.isFragile) tags.push("KIRILACAK");
    if (data.isExpress) tags.push("EKSPRES");
    if (data.isColdChain) tags.push("SOĞUK ZİNCİR");
    if (data.airCargoDestinationCode) tags.push(`ADB → ${data.airCargoDestinationCode}`);
    if (tags.length > 0) {
      tags.forEach((t) => {
        const span = document.createElement("span");
        span.className = "label-tag";
        span.textContent = t;
        tagsWrap.appendChild(span);
      });
      tagsWrap.classList.remove("hidden");
    } else {
      tagsWrap.classList.add("hidden");
    }

    const warnBox = document.getElementById("admin-lbl-ai-warn");
    if (data.aiCustomerWarning) {
      warnBox.textContent = `AI Uyarısı: ${data.aiCustomerWarning}`;
      warnBox.classList.remove("hidden");
    } else {
      warnBox.classList.add("hidden");
    }
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isRecording() || isTranscribing) {
      showToast("Önce ses kaydının bitmesini bekleyin.", "error");
      return;
    }

    const text = textarea.value.trim();
    const hasMedia = selectedImages.length > 0 || selectedAudio !== null;
    if (!text && !hasMedia) {
      showToast("Test için kısa bir metin, görsel veya ses girin.", "error");
      textarea.focus();
      return;
    }

    const saveToDatabase = Boolean(saveCheckbox?.checked);
    const buildTestFormData = () => {
      const fd = new FormData();
      if (text) fd.append("text", text);
      fd.append("saveToDatabase", String(saveToDatabase));
      selectedImages.forEach((item) => fd.append("images", item.file, item.file.name));
      if (selectedAudio) fd.append("audio", selectedAudio.file, selectedAudio.file.name);
      return fd;
    };

    submitBtn.disabled = true;
    submitBtn.textContent = "Test analiz ediliyor...";

    try {
      const res = await runPanelAiWithRetry(
        () => authFetch("/api/shipments/ai/admin-test", {
          method: "POST",
          body: buildTestFormData(),
          timeoutMs: PANEL_AI_ATTEMPT_TIMEOUT_MS
        }),
        (retryNumber, maxRetries) => {
          submitBtn.textContent = retryNumber < maxRetries
            ? `Yanıt alınamadı, tekrar deneniyor (${retryNumber}/${maxRetries})...`
            : `Yanıt alınamadı, son deneme (${retryNumber}/${maxRetries})...`;
        }
      );

      renderAdminLabel(res.shipment, res.saved);
      if (summaryBox && summaryText) {
        if (res.shipment?.transcribedSummary) {
          summaryText.textContent = res.shipment.transcribedSummary;
          summaryBox.classList.remove("hidden");
        } else {
          summaryBox.classList.add("hidden");
        }
      }
      if (jsonBox && jsonPre) {
        jsonPre.textContent = JSON.stringify(res.rawAnalysis, null, 2);
        jsonBox.classList.remove("hidden");
      }
      if (hasMedia) clearMedia();

      if (res.saved) {
        showToast(`Test gönderisi kaydedildi: ${res.shipment.trackingCode}`, "success");
        loadKpiSummary();
        loadShipments();
        loadPendingOverview();
      } else {
        showToast("Önizleme tamamlandı (veritabanına kaydedilmedi).", "success");
      }
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      submitBtn.disabled = false;
      syncSubmitLabel();
    }
  });
}

// Mobilde kutuya sığmayan input ipuçlarını (placeholder) yumuşakça kaydırarak okutur
function initScrollingPlaceholders() {
  const mobileQuery = window.matchMedia ? window.matchMedia("(max-width: 768px)") : null;
  const skippedTypes = new Set(["hidden", "checkbox", "radio", "file", "password", "submit", "button"]);
  const inputs = Array.from(document.querySelectorAll("input[placeholder]")).filter((input) => {
    const type = (input.getAttribute("type") || "text").toLowerCase();
    return !skippedTypes.has(type) && (input.getAttribute("placeholder") || "").trim().length > 0;
  });

  if (inputs.length === 0) return;

  const entries = [];
  const resizeObserver = typeof ResizeObserver !== "undefined"
    ? new ResizeObserver((observed) => {
      observed.forEach((item) => {
        const entry = entries.find((e) => e.host === item.target);
        if (entry) syncEntry(entry);
      });
    })
    : null;

  function isAutofilled(input) {
    try {
      return input.matches(":-webkit-autofill") || input.matches(":autofill");
    } catch {
      return false;
    }
  }

  function syncEntry(entry) {
    const { input, host, overlay, track } = entry;
    const text = (input.getAttribute("placeholder") || "").trim();
    const isMobile = Boolean(mobileQuery && mobileQuery.matches);

    if (!isMobile || !text || input.value.length > 0 || document.activeElement === input || isAutofilled(input)) {
      host.classList.remove("is-scrolling");
      return;
    }

    if (track.textContent !== text) {
      track.textContent = text;
    }

    const cs = window.getComputedStyle(input);
    const leftInset = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.borderLeftWidth) || 0);
    const rightInset = (parseFloat(cs.paddingRight) || 0) + (parseFloat(cs.borderRightWidth) || 0);
    overlay.style.setProperty("--pm-left", `${leftInset}px`);
    overlay.style.setProperty("--pm-right", `${rightInset}px`);
    overlay.style.setProperty("--pm-font-size", cs.fontSize);
    overlay.style.setProperty("--pm-font-family", cs.fontFamily);

    const availableWidth = overlay.clientWidth;
    if (availableWidth <= 0) {
      host.classList.remove("is-scrolling");
      return;
    }

    const overflowPx = Math.ceil(track.scrollWidth - availableWidth);
    if (overflowPx > 2) {
      const shiftPx = overflowPx + 10;
      const durationSec = Math.max(4.8, Math.min(11.5, 2.8 + shiftPx / 28));
      overlay.style.setProperty("--pm-shift", `-${shiftPx}px`);
      overlay.style.setProperty("--pm-duration", `${durationSec.toFixed(2)}s`);
      host.classList.add("is-scrolling");
    } else {
      host.classList.remove("is-scrolling");
    }
  }

  function syncAll() {
    entries.forEach(syncEntry);
  }

  inputs.forEach((input) => {
    if (!input.parentElement || input.parentElement.classList.contains("placeholder-marquee-host")) return;

    const host = document.createElement("span");
    host.className = "placeholder-marquee-host";
    if (input.classList.contains("panel-search-input")) {
      host.classList.add("is-search-host");
    }

    const overlay = document.createElement("span");
    overlay.className = "placeholder-marquee-overlay";
    overlay.setAttribute("aria-hidden", "true");

    const track = document.createElement("span");
    track.className = "placeholder-marquee-track";
    track.textContent = (input.getAttribute("placeholder") || "").trim();
    overlay.appendChild(track);

    input.parentElement.insertBefore(host, input);
    host.appendChild(input);
    host.appendChild(overlay);

    const entry = { input, host, overlay, track };
    entries.push(entry);

    const scheduleSync = () => syncEntry(entry);
    input.addEventListener("input", scheduleSync);
    input.addEventListener("change", scheduleSync);
    input.addEventListener("focus", scheduleSync);
    input.addEventListener("blur", scheduleSync);
    input.form?.addEventListener("reset", () => setTimeout(scheduleSync, 0));

    resizeObserver?.observe(host);
  });

  window.addEventListener("resize", syncAll, { passive: true });
  mobileQuery?.addEventListener?.("change", syncAll);
  document.fonts?.ready?.then(syncAll);
  syncAll();
  setTimeout(syncAll, 450);
}

/* --------------------------------------------------------------------------
   11. SAYFA BAŞLATICI
   -------------------------------------------------------------------------- */
document.addEventListener("DOMContentLoaded", () => {
  initTheme();
  initLoginForm();
  initTabs();
  initShipmentControls();
  initShipmentModal();
  initRouteControls();
  initFleetControls();
  initAdminControls();
  initAdminAiTest();
  initScrollingPlaceholders();
  checkSessionOnLoad();
});