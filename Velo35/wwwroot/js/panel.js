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
let openWeighInModalFn = null;
let openCounterLookupFn = null;
let openQuickDispatchModalFn = null;
let runQuickMorningDispatchFn = null;
let stopCameraScannerFn = null;
let latestPendingOverview = null;
let isMorningDispatchRunning = false;
let activeShipmentQuickFilter = "all";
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

function formatPanelStopStatus(stop) {
  if (stop?.isAirportHandedOver) return "ADB Uçuşa Verildi";
  if (stop?.airCargoDestinationCode && stop?.status === "InTransit") return "Aktarmada (ADB)";
  return formatStatus(stop?.status);
}

function panelStopBadgeClass(stop) {
  if (stop?.isAirportHandedOver) return "badge-success";
  if (stop?.airCargoDestinationCode && stop?.status === "InTransit") return "badge-info";
  return statusBadgeClass(stop?.status);
}

function isPreApprovalCustomerWarningText(warning) {
  if (!warning) return false;
  const lowered = String(warning).toLocaleLowerCase("tr-TR");
  return lowered.includes("ön kayıt takip kodunuz") ||
    lowered.includes("kapıdan kurye ile alınamamaktadır") ||
    lowered.includes("şubeye fiziki teslim ve belge doğrulaması") ||
    lowered.includes("şube ön kontrolü sonrasında kabul edilir") ||
    lowered.includes("yalnızca velo35 şubesine fiziki kontrol") ||
    lowered.includes("ruhsatlı ateşli silah prosedürü uygulanır");
}

function isPreApprovalOperationNoteText(note) {
  if (!note) return false;
  const lowered = String(note).toLocaleLowerCase("tr-TR");
  return lowered.includes("mevzuat / şube ön kontrolü") ||
    lowered.includes("mevzuat kontrolü (6136/2521)") ||
    lowered.includes("şube ön kontrolü (6136/2521)") ||
    lowered.includes("yalnızca şubeden kabul edilir") ||
    lowered.includes("kapıdan alım yapmayın") ||
    lowered.includes("talebi onaylayın") ||
    lowered.includes("fiziki ruhsat kontrolü zorunludur");
}

// Backend'den gelen kargo durum enum değerlerini Türkçe gösterir
function formatStatus(status) {
  const map = {
    PendingApproval: "Onayınızı Bekliyor",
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
    Refrigerated: "Frigorifik",
    SecureCourier: "Özel Sevk"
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

// Admin AI Test istekleri için zaman aşımı ve yedek ağ tekrarı (sunucu tarafında 3 deneme + üst ajan geçişi yapılır)
const PANEL_AI_MAX_RETRIES = 1;
const PANEL_AI_ATTEMPT_TIMEOUT_MS = 75000;
const PANEL_AI_RETRY_DELAYS_MS = [900];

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
  document.getElementById("weigh-in-modal")?.classList.add("hidden");
  document.getElementById("counter-intake-modal")?.classList.add("hidden");
  document.getElementById("quick-dispatch-modal")?.classList.add("hidden");
  document.getElementById("camera-scan-modal")?.classList.add("hidden");
  stopCameraScannerFn?.();
  document.getElementById("ops-queue-strip")?.classList.add("hidden");
  const mapBriefBox = document.getElementById("map-ai-brief");
  const mapBriefText = document.getElementById("map-ai-brief-text");
  const mapProviderBadge = document.getElementById("map-provider-badge");
  if (mapBriefText) mapBriefText.textContent = "";
  if (mapProviderBadge) mapProviderBadge.textContent = "";
  mapBriefBox?.classList.add("hidden");
  routeLayerGroup?.clearLayers();
  stopMarkersByShipmentId.clear();
  activeShipmentQuickFilter = "all";
  routeFilter = "all";
  selectedDispatchCorridors.clear();
  latestPendingOverview = null;
  ["kpi-total", "kpi-pending", "kpi-active", "kpi-delivered", "kpi-revenue", "kpi-fleet"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = "—";
  });
  ["filter-search", "filter-status", "filter-corridor", "counter-scan-input"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });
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
  const adminPromptInput = document.getElementById("admin-ai-prompt-input");
  if (adminPromptInput) adminPromptInput.value = "";
  ["admin-lbl-tracking", "admin-lbl-sender", "admin-lbl-sender-phone", "admin-lbl-receiver", "admin-lbl-receiver-phone", "admin-lbl-district", "admin-lbl-corridor", "admin-lbl-address", "admin-lbl-specs", "admin-lbl-eta", "admin-lbl-price"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = "—";
  });
  const adminPinEl = document.getElementById("admin-lbl-pin");
  if (adminPinEl) adminPinEl.textContent = "----";
  const adminWarnEl = document.getElementById("admin-lbl-ai-warn");
  if (adminWarnEl) {
    adminWarnEl.textContent = "";
    adminWarnEl.classList.add("hidden");
  }
  const adminTagsEl = document.getElementById("admin-lbl-tags");
  if (adminTagsEl) {
    adminTagsEl.innerHTML = "";
    adminTagsEl.classList.add("hidden");
  }
  const adminModeBadge = document.getElementById("admin-lbl-mode-badge");
  if (adminModeBadge) {
    adminModeBadge.textContent = "Önizleme";
    adminModeBadge.className = "badge mono";
  }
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

  // Admin ve Personel (Staff) rota planlayabilir ve şubede kabul edilmiş kargoları dağıtıma çıkarabilir
  const canPlanRoutes = isAdmin || currentUser?.role === "Staff";
  const kpiRevLabel = document.getElementById("kpi-revenue-label");
  if (kpiRevLabel) kpiRevLabel.textContent = isAdmin ? "Toplam Ciro" : "Kabul Bekleyen";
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
      populatePanelDistrictSelect(document.getElementById("sm-origin-district"), panelDistricts, 1);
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
    const isAdmin = currentUser?.role === "Admin";
    document.getElementById("kpi-total").textContent = summary.totalShipments ?? 0;
    document.getElementById("kpi-pending").textContent = summary.pendingShipments ?? 0;
    document.getElementById("kpi-transit").textContent = summary.outForDeliveryShipments ?? 0;
    document.getElementById("kpi-delivered").textContent = summary.deliveredShipments ?? 0;

    const pendingPickupCount = Number(summary.pendingPickupShipments ?? 0);
    const pendingDropoffCount = Number(summary.pendingBranchDropoffShipments ?? 0);
    const heldBranchCount = Number(summary.heldAtBranchShipments ?? 0);

    const kpiRevLabel = document.getElementById("kpi-revenue-label");
    const kpiRevVal = document.getElementById("kpi-revenue");
    if (isAdmin && summary.totalRevenue !== null && summary.totalRevenue !== undefined) {
      if (kpiRevLabel) kpiRevLabel.textContent = "Toplam Ciro";
      if (kpiRevVal) kpiRevVal.textContent = formatCurrency(summary.totalRevenue ?? 0);
    } else {
      if (kpiRevLabel) kpiRevLabel.textContent = "Kabul Bekleyen";
      if (kpiRevVal) kpiRevVal.textContent = String(pendingPickupCount + pendingDropoffCount);
    }

    document.getElementById("kpi-fleet").textContent = `${summary.availableVehicleCount ?? 0} / ${summary.totalVehicleCount ?? 0}`;

    const readyDispatchCount = Number(summary.pendingShipments ?? 0);
    const opsStrip = document.getElementById("ops-queue-strip");
    const qfReadyBtn = document.getElementById("qf-ready-btn");
    const qfReadyCount = document.getElementById("qf-ready-count");
    const qfDispatchAllBtn = document.getElementById("qf-dispatch-all-btn");
    const qfDropoffBtn = document.getElementById("qf-dropoff-btn");
    const qfDropoffCount = document.getElementById("qf-dropoff-count");
    const qfPickupBtn = document.getElementById("qf-pickup-btn");
    const qfPickupCount = document.getElementById("qf-pickup-count");
    const qfHeldBtn = document.getElementById("qf-held-btn");
    const qfHeldCount = document.getElementById("qf-held-count");
    const airPartnerCount = Number(summary.airCargoPartnerShipments ?? 0);
    const qfAirPartnerBtn = document.getElementById("qf-air-partner-btn");
    const qfAirPartnerCount = document.getElementById("qf-air-partner-count");

    if (qfReadyCount) qfReadyCount.textContent = String(readyDispatchCount);
    if (qfDropoffCount) qfDropoffCount.textContent = String(pendingDropoffCount);
    if (qfPickupCount) qfPickupCount.textContent = String(pendingPickupCount);
    if (qfHeldCount) qfHeldCount.textContent = String(heldBranchCount);
    if (qfAirPartnerCount) qfAirPartnerCount.textContent = String(airPartnerCount);
    qfReadyBtn?.classList.toggle("hidden", readyDispatchCount === 0);
    qfDispatchAllBtn?.classList.toggle("hidden", readyDispatchCount === 0);
    qfDropoffBtn?.classList.toggle("hidden", pendingDropoffCount === 0);
    qfPickupBtn?.classList.toggle("hidden", pendingPickupCount === 0);
    qfHeldBtn?.classList.toggle("hidden", heldBranchCount === 0);
    qfAirPartnerBtn?.classList.toggle("hidden", airPartnerCount === 0);
    opsStrip?.classList.toggle(
      "hidden",
      readyDispatchCount === 0 && pendingDropoffCount === 0 && pendingPickupCount === 0 && heldBranchCount === 0 && airPartnerCount === 0
    );

    if ((activeShipmentQuickFilter === "ready-dispatch" && readyDispatchCount === 0) ||
        (activeShipmentQuickFilter === "pending-dropoff" && pendingDropoffCount === 0) ||
        (activeShipmentQuickFilter === "pending-pickup" && pendingPickupCount === 0) ||
        (activeShipmentQuickFilter === "held-branch" && heldBranchCount === 0) ||
        (activeShipmentQuickFilter === "air-partner" && airPartnerCount === 0)) {
      activeShipmentQuickFilter = "all";
      document.querySelectorAll("#ops-queue-strip [data-quick-filter]").forEach((btn) => {
        btn.classList.toggle("is-active", btn.getAttribute("data-quick-filter") === "all");
      });
      loadShipments();
    }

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

  if (statusSelect) statusSelect.addEventListener("change", () => {
    if (activeShipmentQuickFilter !== "all") {
      activeShipmentQuickFilter = "all";
      document.querySelectorAll("#ops-queue-strip [data-quick-filter]").forEach((btn) => {
        btn.classList.toggle("is-active", btn.getAttribute("data-quick-filter") === "all");
      });
    }
    loadShipments();
  });
  if (corridorSelect) corridorSelect.addEventListener("change", loadShipments);
  if (refreshBtn) refreshBtn.addEventListener("click", () => {
    loadKpiSummary();
    loadShipments();
  });

  filterPendingBtn?.addEventListener("click", () => {
    activeShipmentQuickFilter = "all";
    document.querySelectorAll("#ops-queue-strip [data-quick-filter]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.getAttribute("data-quick-filter") === "all");
    });
    if (statusSelect) statusSelect.value = "PendingApproval";
    loadShipments();
  });

  document.getElementById("ops-queue-strip")?.addEventListener("click", (e) => {
    const pill = e.target.closest("[data-quick-filter]");
    if (!pill) return;
    activeShipmentQuickFilter = pill.getAttribute("data-quick-filter") || "all";
    document.querySelectorAll("#ops-queue-strip [data-quick-filter]").forEach((btn) => {
      btn.classList.toggle("is-active", btn === pill);
    });
    if (activeShipmentQuickFilter !== "all" && statusSelect && statusSelect.value) {
      statusSelect.value = "";
    }
    loadShipments();
  });

  const qfDispatchAllBtn = document.getElementById("qf-dispatch-all-btn");
  qfDispatchAllBtn?.addEventListener("click", async () => {
    if (typeof runQuickMorningDispatchFn === "function") {
      await runQuickMorningDispatchFn(qfDispatchAllBtn, true);
    } else {
      setActiveTab("routes", true);
    }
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
    const fetched = await authFetch(`/api/shipments${queryStr}`);
    let shipments = Array.isArray(fetched) ? fetched : [];

    if (activeShipmentQuickFilter === "ready-dispatch") {
      shipments = shipments.filter((s) =>
        !s.dispatchCode &&
        (s.status === "Received" || s.status === "InTransit") &&
        Boolean(s.isPickedUp) &&
        !s.isAirportHandedOver &&
        Number(s.deliveryAttemptCount || 0) < 2
      );
    } else if (activeShipmentQuickFilter === "pending-dropoff") {
      shipments = shipments.filter((s) =>
        !s.isDoorPickup &&
        !s.isPickedUp &&
        s.status !== "PendingApproval" &&
        s.status !== "Cancelled" &&
        s.status !== "Delivered"
      );
    } else if (activeShipmentQuickFilter === "pending-pickup") {
      shipments = shipments.filter((s) =>
        s.isDoorPickup &&
        !s.isPickedUp &&
        s.status !== "PendingApproval" &&
        s.status !== "Cancelled" &&
        s.status !== "Delivered"
      );
    } else if (activeShipmentQuickFilter === "held-branch") {
      shipments = shipments.filter((s) =>
        Number(s.deliveryAttemptCount || 0) >= 2 &&
        s.status !== "Delivered" &&
        s.status !== "Cancelled"
      );
    } else if (activeShipmentQuickFilter === "air-partner") {
      shipments = shipments.filter((s) =>
        Boolean(s.isAirportHandedOver) &&
        s.status !== "Delivered" &&
        s.status !== "Cancelled"
      );
    }

    if (shipments.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--text-muted); padding:28px;">Filtreye uygun kargo bulunamadı.</td></tr>`;
      return;
    }

    tbody.innerHTML = "";
    const isAdmin = currentUser?.role === "Admin";
    shipments.forEach((shipment) => {
      const tr = document.createElement("tr");
      const isAirCargo = Boolean(shipment.airCargoDestinationCode);
      const isAirInTransitToAdb = isAirCargo && Boolean(shipment.dispatchCode) && shipment.status === "InTransit" && !shipment.isAirportHandedOver;
      const isPendingApproval = shipment.status === "PendingApproval";
      const isEditable = isAdmin &&
        shipment.status !== "Delivered" &&
        shipment.status !== "Cancelled" &&
        shipment.status !== "OutForDelivery" &&
        !isAirInTransitToAdb;
      const canWeighIn = shipment.status === "Received" || shipment.status === "PendingApproval";
      const canConfirmPickup = Boolean(shipment.isDoorPickup) &&
        !shipment.isPickedUp &&
        !isPendingApproval &&
        shipment.status !== "Cancelled" &&
        shipment.status !== "Delivered";
      const isAwaitingBranchDropoff = !shipment.isDoorPickup &&
        !shipment.isPickedUp &&
        !isPendingApproval &&
        shipment.status === "Received";
      const canPrintLabel = shipment.status !== "Cancelled";
      const attempts = Number(shipment.deliveryAttemptCount || 0);
      const isHeldAtBranch = attempts >= 2 && shipment.status !== "Delivered" && shipment.status !== "Cancelled";
      const canBranchDeliver = isHeldAtBranch && shipment.status === "InTransit" && !shipment.isAirportHandedOver && !shipment.dispatchCode;
      const isReadyForDispatch = !shipment.dispatchCode &&
        (shipment.status === "Received" || shipment.status === "InTransit") &&
        Boolean(shipment.isPickedUp) &&
        !shipment.isAirportHandedOver &&
        attempts < 2;

      if (isPendingApproval) tr.classList.add("is-pending-approval");

      // Özel taşıma rozetleri
      const flags = [];
      if (shipment.isFragile) flags.push("Kırılacak");
      if (shipment.isExpress) flags.push("Ekspres");
      if (shipment.isColdChain) flags.push("Soğuk Zincir");
      if (shipment.airCargoDestinationCode) flags.push(`ADB→${shipment.airCargoDestinationCode}`);

      const sourceLabel = formatSubmissionSource(shipment.submissionSource);

      // Operasyon durum ek rozetleri (Şubeye Teslim / Kapıdan Alım / Havalimanı Devri / 2 Deneme Limiti)
      const opsBadges = [];
      if (shipment.isDoorPickup) {
        if (!shipment.isPickedUp && shipment.status !== "Cancelled" && shipment.status !== "Delivered") {
          opsBadges.push(`<span class="badge badge-warn">Alım Bekliyor · ${escapeHtml(shipment.originDistrict || "Konak")}</span>`);
        } else {
          opsBadges.push(`<span class="badge badge-info">Kapıdan Alındı · ${escapeHtml(shipment.originDistrict || "Konak")}</span>`);
        }
      } else if (isAwaitingBranchDropoff) {
        opsBadges.push(`<span class="badge badge-warn">Şubeye Teslim Bekliyor</span>`);
      }
      if (shipment.isAirportHandedOver) {
        opsBadges.push(`<span class="badge badge-success">ADB Uçuşa Verildi</span>`);
      } else if (isAirInTransitToAdb) {
        opsBadges.push(`<span class="badge badge-info">ADB'ye Aktarmada</span>`);
      }
      if (isHeldAtBranch) {
        opsBadges.push(`<span class="badge badge-error">Şubeden Teslim Bekliyor (2/2)</span>`);
      } else if (attempts === 1 && shipment.status !== "Delivered" && shipment.status !== "Cancelled") {
        opsBadges.push(`<span class="badge badge-warn">1/2 Deneme</span>`);
      }
      if (isReadyForDispatch) {
        opsBadges.push(`<span class="badge badge-success">Dağıtıma Hazır</span>`);
      }

      const branchToolsHtml = `
        <div class="row-control-btns" style="margin-top:4px; flex-wrap:wrap;">
          ${isReadyForDispatch ? `<button type="button" class="btn btn-primary btn-sm row-quick-dispatch-btn">${isAirCargo ? "ADB Aktarmaya Çıkar" : "Dağıtıma Çıkar"}</button>` : ""}
          ${isAwaitingBranchDropoff ? `<button type="button" class="btn btn-primary btn-sm row-counter-open-btn">Banko Kabul</button>` : ""}
          ${canBranchDeliver ? `<button type="button" class="btn btn-primary btn-sm row-counter-open-btn">Şubeden Teslim</button>` : ""}
          ${canConfirmPickup ? `<button type="button" class="btn btn-primary btn-sm row-confirm-pickup-btn">Kapıdan Alındı</button>` : ""}
          ${canWeighIn ? `<button type="button" class="btn btn-secondary btn-sm row-weigh-in-btn">Tartım</button>` : ""}
          ${canPrintLabel ? `<button type="button" class="btn btn-ghost btn-sm row-print-label-btn">Etiket</button>` : ""}
        </div>
      `;

      let actionCellHtml = "";
      if (isPendingApproval) {
        actionCellHtml = `
          <div class="status-control">
            <span class="badge badge-warn">Onayınızı bekliyor</span>
            <button type="button" class="btn btn-primary btn-sm row-review-btn">İncele &amp; Onayla</button>
            <div class="row-control-btns">
              ${canWeighIn ? `<button type="button" class="btn btn-secondary btn-sm row-weigh-in-btn">Tartım</button>` : ""}
              ${canPrintLabel ? `<button type="button" class="btn btn-ghost btn-sm row-print-label-btn">Etiket</button>` : ""}
              <button type="button" class="btn btn-danger-ghost btn-sm row-reject-btn">Reddet</button>
            </div>
          </div>
        `;
      } else if (isAdmin) {
        actionCellHtml = `
          <div class="status-control">
            <select class="form-select row-status-select" aria-label="Yeni kargo durumu">
              <option value="Received" ${shipment.status === "Received" ? "selected" : ""}>Alındı</option>
              <option value="InTransit" ${shipment.status === "InTransit" ? "selected" : ""}>Aktarmada</option>
              ${!isAirCargo ? `<option value="OutForDelivery" ${shipment.status === "OutForDelivery" ? "selected" : ""}>Dağıtımda</option>` : ""}
              <option value="Delivered" ${shipment.status === "Delivered" ? "selected" : ""}>Teslim Edildi</option>
              <option value="Cancelled" ${shipment.status === "Cancelled" ? "selected" : ""}>İptal Edildi</option>
            </select>
            <input type="text" class="form-input mono row-pin-input hidden" placeholder="PIN (isteğe bağlı)" maxlength="6">
            <div class="row-control-btns">
              <button type="button" class="btn btn-primary btn-sm row-update-btn">Güncelle</button>
              ${isEditable ? `<button type="button" class="btn btn-secondary btn-sm row-edit-btn">Düzenle</button>` : ""}
              <button type="button" class="btn btn-danger-ghost btn-sm row-delete-btn" aria-label="${escapeHtml(shipment.trackingCode)} kargosunu sil">Sil</button>
            </div>
            ${branchToolsHtml}
          </div>
        `;
      } else {
        // Personel (Staff) rol izolasyonu: şube dışı (Dağıtımda / ADB Aktarmada / Teslim Edildi / Kapandı) durumlara müdahale edemez
        const staffLocked = shipment.status === "OutForDelivery" ||
          isAirInTransitToAdb ||
          Boolean(shipment.isAirportHandedOver) ||
          shipment.status === "Delivered" ||
          shipment.status === "Cancelled";
        if (staffLocked) {
          const lockLabel = shipment.status === "OutForDelivery"
            ? "Dağıtıcı üzerinde"
            : (isAirInTransitToAdb
              ? "ADB aktarmasında"
              : (shipment.isAirportHandedOver
                ? "ADB uçuşa verildi"
                : (shipment.status === "Delivered" ? "Teslim tamamlandı" : "İptal edildi")));
          actionCellHtml = `
            <div class="status-control">
              <span class="badge ${shipment.isAirportHandedOver ? "badge-success" : (isAirInTransitToAdb ? "badge-info" : statusBadgeClass(shipment.status))}">${escapeHtml(lockLabel)}</span>
              ${branchToolsHtml}
            </div>
          `;
        } else {
          actionCellHtml = `
            <div class="status-control">
              <select class="form-select row-status-select" aria-label="Şube kargo durumu">
                <option value="Received" ${shipment.status === "Received" ? "selected" : ""}>Alındı</option>
                <option value="InTransit" ${shipment.status === "InTransit" ? "selected" : ""}>Aktarmada</option>
                <option value="Cancelled" ${shipment.status === "Cancelled" ? "selected" : ""}>İptal Edildi</option>
              </select>
              <div class="row-control-btns">
                <button type="button" class="btn btn-primary btn-sm row-update-btn">Güncelle</button>
              </div>
              ${branchToolsHtml}
            </div>
          `;
        }
      }

      const hasPin = Boolean(shipment.hasDeliveryPin) || (Boolean(shipment.deliveryPin) && shipment.deliveryPin !== "----");
      const canResendPin = isAdmin && !isAirCargo && !isPendingApproval && shipment.status !== "Delivered" && shipment.status !== "Cancelled";

      let pinCellHtml = "";
      if (isAirCargo) {
        pinCellHtml = `
          <div class="mono pin-cell-row"><span>ADB Terminal Devri (PIN gerekmez)</span></div>
        `;
      } else if (!hasPin) {
        const pendingPinLabel = shipment.submissionSource === "AiBranchApproval" && isPendingApproval
          ? "Şube onayında"
          : (isPendingApproval
            ? "Onayınızı bekliyor"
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
            ${opsBadges.join("")}
          </div>
        </td>
        <td>
          <div style="font-weight:600;">${escapeHtml(shipment.recipientName)} ${shipment.recipientPhone ? `<span class="mono" style="font-size:0.76rem; color:var(--text-muted); font-weight:400;">(${escapeHtml(shipment.recipientPhone)})</span>` : ""}</div>
          ${shipment.recipientEmail ? `<div class="mono" style="font-size:0.75rem; color:var(--text-muted); margin-top:1px;">✉ ${escapeHtml(shipment.recipientEmail)}</div>` : ""}
          <div style="font-size:0.8rem; color:var(--text-muted);">${escapeHtml(shipment.streetAddress || "Adres belirtilmedi")}</div>
          <div style="font-size:0.78rem; color:var(--text-muted); margin-top:3px;">Gönderici: ${escapeHtml(shipment.senderName)}${shipment.senderPhone ? ` (${escapeHtml(shipment.senderPhone)})` : ""}</div>
          ${shipment.isDoorPickup ? `<div style="font-size:0.76rem; color:var(--text-body); margin-top:2px;">Alım: <strong>${escapeHtml(shipment.originDistrict || "Konak")}</strong>${shipment.pickupAddress ? ` — ${escapeHtml(shipment.pickupAddress)}` : ""}</div>` : ""}
        </td>
        <td>
          <div><strong>${escapeHtml(shipment.district)}</strong> · ${escapeHtml(formatCorridor(shipment.corridor))}</div>
          <div style="font-size:0.8rem; color:var(--text-body); margin-top:2px;">${escapeHtml(shipment.contentDescription || "")}</div>
          <div class="mono" style="font-size:0.78rem; color:var(--text-muted); margin-top:3px;">${escapeHtml(formatPackageType(shipment.packageType))} · ${shipment.weightKg} kg · ${shipment.volumetricWeight} desi · ${formatCurrency(shipment.fee)} · ${shipment.isDoorPickup ? "Adresten Alım" : "Şubeye Elden"}</div>
          ${flags.length ? `<div style="margin-top:6px; display:flex; gap:4px; flex-wrap:wrap;">${flags.map((flag) => `<span class="badge">${escapeHtml(flag)}</span>`).join("")}</div>` : ""}
        </td>
        <td>
          ${shipment.dispatchCode
            ? `<div class="mono" style="font-weight:600;">${escapeHtml(shipment.dispatchCode)}</div><div class="mono" style="font-size:0.78rem; color:var(--text-muted);">${escapeHtml(shipment.vehiclePlate || "")}</div>`
            : `<span style="color:var(--text-muted); font-size:0.82rem;">${isPendingApproval ? "Onayınızı bekliyor" : "Sefer bekleniyor"}</span>`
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

      if (isPendingApproval) {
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
          pinInput?.classList.toggle("hidden", isAirCargo || selectEl.value !== "Delivered");
        });

        updateBtn?.addEventListener("click", async () => {
          const newStatus = selectEl.value;
          const deliveryPin = newStatus === "Delivered" ? pinInput.value.trim() : null;

          // Rotaya atanmamış gönderi doğrudan 'Dağıtımda' seçilirse araç/dağıtıcı atama modalını aç
          if (newStatus === "OutForDelivery" && !shipment.dispatchCode) {
            if (!shipment.isPickedUp) {
              showToast("Gönderiyi dağıtıma çıkarmadan önce şube kabulünü veya kapıdan alım onayını tamamlayın.", "error");
              return;
            }
            openQuickDispatchModalFn?.(shipment);
            selectEl.value = shipment.status;
            return;
          }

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

      // Şube Kabul Araçları: Kapıdan Alım Teyidi, Tartım & Etiket Yazdır (Admin + Staff)
      const confirmPickupBtn = tr.querySelector(".row-confirm-pickup-btn");
      confirmPickupBtn?.addEventListener("click", async () => {
        confirmPickupBtn.disabled = true;
        confirmPickupBtn.textContent = "Onaylanıyor...";
        try {
          const res = await authFetch(`/api/shipments/${shipment.id}/confirm-pickup`, { method: "PATCH" });
          showToast(res.message || `${shipment.trackingCode} kapıdan alındı olarak işaretlendi.`, "success");
          loadKpiSummary();
          loadShipments();
          loadPendingOverview();
        } catch (err) {
          showToast(err.message, "error");
          confirmPickupBtn.disabled = false;
          confirmPickupBtn.textContent = "Kapıdan Alındı";
        }
      });

      tr.querySelector(".row-quick-dispatch-btn")?.addEventListener("click", () => {
        openQuickDispatchModalFn?.(shipment);
      });

      tr.querySelector(".row-counter-open-btn")?.addEventListener("click", () => {
        openCounterLookupFn?.(shipment.trackingCode);
      });

      tr.querySelector(".row-weigh-in-btn")?.addEventListener("click", () => {
        openWeighInModalFn?.(shipment);
      });

      tr.querySelector(".row-print-label-btn")?.addEventListener("click", () => {
        printPanelThermalLabel(shipment);
      });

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

  const pickupModeEl = document.getElementById("sm-pickup-mode");
  const pickupFieldsWrap = document.getElementById("sm-pickup-fields");
  const originDistrictSelect = document.getElementById("sm-origin-district");
  const pickupAddressInput = document.getElementById("sm-pickup-address");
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
    const isDoor = pickupModeEl?.value === "door";
    districtWrap?.classList.toggle("hidden", isAir);
    airWrap?.classList.toggle("hidden", !isAir);
    pickupFieldsWrap?.classList.toggle("hidden", !isDoor);
    syncModalPackageLimits();
    recalcModalFee(true);
  }

  deliveryModeEl?.addEventListener("change", syncModeVisibility);
  pickupModeEl?.addEventListener("change", syncModeVisibility);

  async function fetchModalFee() {
    if (!liveFeeEl) return;
    const isAir = deliveryModeEl?.value === "air";
    const isDoorPickup = pickupModeEl?.value === "door";
    const districtId = isAir ? 19 : (Number(districtSelect?.value) || 1);
    const originDistrictId = isDoorPickup ? (Number(originDistrictSelect?.value) || 1) : null;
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
          isDoorPickup,
          originDistrictId,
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
  [districtSelect, originDistrictSelect, airSelect, fragileChk, expressChk, coldChk].forEach((el) =>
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
      eyebrowEl.textContent = "Onayınızı Bekliyor · Adres & Bilgi Kontrolü";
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
      if (pickupModeEl) pickupModeEl.value = shipment.isDoorPickup ? "door" : "branch";
      populatePanelDistrictSelect(districtSelect, panelDistricts, isAir ? 3 : (shipment.districtId || 3));
      populatePanelDistrictSelect(originDistrictSelect, panelDistricts, shipment.originDistrictId || 1);
      if (pickupAddressInput) pickupAddressInput.value = shipment.pickupAddress || "";
      if (airSelect) airSelect.value = shipment.airCargoDestinationCode || "IST";
      document.getElementById("sm-address").value = shipment.streetAddress || "";
      document.getElementById("sm-content").value = shipment.contentDescription || "";
      pkgSelect.value = shipment.packageType || "Box";
      weightInput.value = String(shipment.weightKg ?? 1);
      desiInput.value = String(shipment.volumetricWeight ?? 1);
      fragileChk.checked = Boolean(shipment.isFragile);
      expressChk.checked = Boolean(shipment.isExpress);
      coldChk.checked = Boolean(shipment.isColdChain);
      const rawOpNote = shipment.aiOperationNote || "";
      const rawCustWarn = shipment.aiCustomerWarning || "";
      document.getElementById("sm-op-note").value =
        (isApprove && (shipment.submissionSource === "AiBranchApproval" || isPreApprovalOperationNoteText(rawOpNote)))
          ? "6136/2521 şube fiziki ve ruhsat kontrolü tamamlandı; teslimatta alıcı kimlik ve PIN teyidi yapılır."
          : rawOpNote;
      document.getElementById("sm-cust-warn").value =
        (isApprove && isPreApprovalCustomerWarningText(rawCustWarn))
          ? ""
          : rawCustWarn;
      document.getElementById("sm-approval-note").value = "";
    } else {
      form.reset();
      deliveryModeEl.value = "izmir";
      if (pickupModeEl) pickupModeEl.value = "branch";
      populatePanelDistrictSelect(districtSelect, panelDistricts, 3);
      populatePanelDistrictSelect(originDistrictSelect, panelDistricts, 1);
      if (pickupAddressInput) pickupAddressInput.value = "";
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
    const isDoorPickup = pickupModeEl?.value === "door";

    const basePayload = {
      senderName: document.getElementById("sm-sender-name").value.trim(),
      senderPhone: document.getElementById("sm-sender-phone").value.trim() || null,
      recipientName: document.getElementById("sm-recipient-name").value.trim(),
      recipientPhone: document.getElementById("sm-recipient-phone").value.trim() || null,
      recipientEmail: document.getElementById("sm-recipient-email")?.value?.trim() || "",
      districtId: isAir ? 19 : (Number(districtSelect.value) || 1),
      airCargoDestinationCode: isAir ? (airSelect.value || "IST") : null,
      isDoorPickup,
      originDistrictId: isDoorPickup ? (Number(originDistrictSelect?.value) || 1) : null,
      pickupAddress: isDoorPickup ? (pickupAddressInput?.value?.trim() || null) : null,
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
   6C. ŞUBE KABUL TARTIM MODALI (PATCH /api/shipments/{id}/weigh-in) & ETİKET YAZDIR
   -------------------------------------------------------------------------- */
function initWeighInModal() {
  const modal = document.getElementById("weigh-in-modal");
  const form = document.getElementById("weigh-in-form");
  const titleEl = document.getElementById("weigh-in-modal-title");
  const metaEl = document.getElementById("weigh-in-meta");
  const closeBtn = document.getElementById("weigh-in-modal-close");
  const cancelBtn = document.getElementById("wi-cancel-btn");
  const submitBtn = document.getElementById("wi-submit-btn");
  const pkgSelect = document.getElementById("wi-pkg-type");
  const weightInput = document.getElementById("wi-weight");
  const desiInput = document.getElementById("wi-desi");
  const noteInput = document.getElementById("wi-note");
  const hintEl = document.getElementById("wi-pkg-limit-hint");
  const diffLabelEl = document.getElementById("wi-fee-diff-label");
  const liveFeeEl = document.getElementById("wi-live-fee");

  if (!modal || !form) return;

  let activeShipment = null;
  let quoteTimer = null;

  function syncLimits() {
    const limits = getPanelPackageLimits(pkgSelect?.value || "Box");
    if (hintEl) hintEl.textContent = limits.hint;
    if (weightInput) weightInput.max = String(limits.maxWeight);
    if (desiInput) desiInput.max = String(limits.maxDesi);
  }

  async function refreshWeighInFee() {
    if (!activeShipment || !liveFeeEl) return;
    const pkgType = pkgSelect?.value || activeShipment.packageType || "Box";
    const w = Number(weightInput?.value);
    const d = Number(desiInput?.value);
    const specErr = validatePanelPackageSpecs(pkgType, Number.isFinite(w) ? w : 0, Number.isFinite(d) ? d : 0);
    if (specErr) {
      if (diffLabelEl) diffLabelEl.textContent = "Limit dışı";
      liveFeeEl.textContent = "—";
      return;
    }

    try {
      const data = await authFetch("/api/shipments/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          districtId: activeShipment.airCargoDestinationCode ? 19 : (activeShipment.districtId || 1),
          airCargoDestinationCode: activeShipment.airCargoDestinationCode || null,
          isDoorPickup: Boolean(activeShipment.isDoorPickup),
          originDistrictId: activeShipment.isDoorPickup ? (activeShipment.originDistrictId || 1) : null,
          packageType: pkgType,
          weightKg: w,
          volumetricWeight: d,
          isFragile: Boolean(activeShipment.isFragile),
          isExpress: Boolean(activeShipment.isExpress),
          isColdChain: Boolean(activeShipment.isColdChain)
        })
      }, false);

      const oldFee = Number(activeShipment.fee || 0);
      const newFee = Number(data.totalFee || 0);
      const delta = Math.round((newFee - oldFee) * 100) / 100;
      if (diffLabelEl) {
        if (Math.abs(delta) < 0.01) diffLabelEl.textContent = "Ücret değişmedi";
        else if (delta > 0) diffLabelEl.textContent = `Yeni Ücret (+${formatCurrency(delta)})`;
        else diffLabelEl.textContent = `Yeni Ücret (${formatCurrency(delta)})`;
      }
      liveFeeEl.textContent = formatCurrency(newFee);
    } catch {
      if (diffLabelEl) diffLabelEl.textContent = "Güncel Ücret";
      liveFeeEl.textContent = "— ₺";
    }
  }

  function scheduleFee(immediate = false) {
    if (quoteTimer) clearTimeout(quoteTimer);
    if (immediate) refreshWeighInFee();
    else quoteTimer = setTimeout(refreshWeighInFee, 200);
  }

  pkgSelect?.addEventListener("change", () => {
    syncLimits();
    scheduleFee(true);
  });
  [weightInput, desiInput].forEach((el) => el?.addEventListener("input", () => scheduleFee(false)));

  function closeModal() {
    modal.classList.add("hidden");
    document.body.style.overflow = "";
    activeShipment = null;
  }

  openWeighInModalFn = (shipment) => {
    activeShipment = shipment;
    if (titleEl) titleEl.textContent = `${shipment.trackingCode} — Kabul Tartımı`;
    if (metaEl) {
      metaEl.innerHTML = [
        `<span>Alıcı: <strong>${escapeHtml(shipment.recipientName)}</strong> (${escapeHtml(shipment.district)})</span>`,
        `<span>Beyan: <strong class="mono">${escapeHtml(formatPackageType(shipment.packageType))} · ${shipment.weightKg} kg · ${shipment.volumetricWeight} desi</strong></span>`,
        `<span>Mevcut Ücret: <strong class="mono">${formatCurrency(shipment.fee)}</strong></span>`
      ].join("");
    }
    if (pkgSelect) pkgSelect.value = shipment.packageType || "Box";
    if (weightInput) weightInput.value = String(shipment.weightKg ?? 1);
    if (desiInput) desiInput.value = String(shipment.volumetricWeight ?? 1);
    if (noteInput) noteInput.value = "";
    syncLimits();
    scheduleFee(true);

    modal.classList.remove("hidden");
    document.body.style.overflow = "hidden";
    weightInput?.focus();
    weightInput?.select();
  };

  closeBtn?.addEventListener("click", closeModal);
  cancelBtn?.addEventListener("click", closeModal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.classList.contains("hidden")) closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.classList.contains("hidden")) closeModal();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!activeShipment) return;
    const packageType = pkgSelect?.value || activeShipment.packageType || "Box";
    const weightKg = Number(weightInput?.value) || 0;
    const volumetricWeight = Number(desiInput?.value) || 0;
    const note = noteInput?.value?.trim() || null;

    const specErr = validatePanelPackageSpecs(packageType, weightKg, volumetricWeight);
    if (specErr) {
      showToast(specErr, "error");
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "Güncelleniyor...";
    try {
      const res = await authFetch(`/api/shipments/${activeShipment.id}/weigh-in`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ weightKg, volumetricWeight, packageType, note })
      });
      showToast(res.message || "Tartım ve ücret güncellendi.", "success");
      closeModal();
      loadKpiSummary();
      loadShipments();
      loadPendingOverview();
      loadRoutes();
    } catch (err) {
      showToast(err.message || "Tartım güncellenemedi.", "error");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Tartımı Kaydet";
    }
  });
}

// Termal Kargo Etiketi Yazdırma (Güvenlik: Teslimat PIN kodu etikete ASLA basılmaz)
function printPanelThermalLabel(shipment) {
  if (!shipment) return;
  const printWin = window.open("", "_blank", "width=460,height=680");
  if (!printWin) {
    showToast("Yazdırma penceresi tarayıcı tarafından engellendi. Açılır pencereye izin verin.", "error");
    return;
  }

  const badges = [];
  if (shipment.isExpress) badges.push("EKSPRES");
  if (shipment.isFragile) badges.push("KIRILACAK");
  if (shipment.isColdChain) badges.push("SOĞUK ZİNCİR");
  if (shipment.airCargoDestinationCode) badges.push(`HAVA KARGO ADB→${shipment.airCargoDestinationCode}`);
  badges.push(shipment.isDoorPickup ? `ADRESTEN ALIM (${shipment.originDistrict || "İzmir"})` : "ŞUBEYE ELDEN");

  const destLabel = shipment.airCargoDestinationCode
    ? `ADB Havalimanı → ${shipment.airCargoDestinationCode}`
    : `${shipment.district} / İzmir (${formatCorridor(shipment.corridor)})`;
  const barcodeSvg = window.VeloBarcode
    ? window.VeloBarcode.renderCode128Svg(shipment.trackingCode, { height: 60, quietZone: 12 })
    : "";
  const qrSvg = window.VeloBarcode
    ? window.VeloBarcode.renderQrSvg(shipment.trackingCode, { ecc: "Q", quietZone: 2 })
    : "";

  const html = `<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8">
  <title>Velo35 Etiket — ${escapeHtml(shipment.trackingCode)}</title>
  <style>
    @page { size: 105mm 148mm; margin: 6mm; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #fff; color: #000; padding: 14px; }
    .label { width: 100%; max-width: 100mm; margin: 0 auto; border: 2px solid #000; border-radius: 6px; padding: 14px; }
    .head { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #000; padding-bottom: 10px; margin-bottom: 12px; }
    .brand { font-size: 18px; font-weight: 800; letter-spacing: -0.02em; }
    .corridor { font-family: monospace; font-size: 12px; font-weight: 700; border: 1.5px solid #000; padding: 3px 8px; border-radius: 4px; }
    .code-box { border: 1.5px dashed #000; border-radius: 5px; padding: 10px; margin-bottom: 12px; }
    .code-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 8px; }
    .code-label { font-size: 10px; letter-spacing: 0.08em; text-transform: uppercase; margin-bottom: 3px; }
    .code-val { font-family: monospace; font-size: 19px; font-weight: 800; letter-spacing: 0.08em; }
    .qr-box { width: 70px; height: 70px; flex-shrink: 0; background: #fff; border: 1px solid #d4d4d4; border-radius: 4px; padding: 3px; }
    .qr-box svg { width: 100%; height: 100%; display: block; }
    .bars { height: 50px; display: flex; align-items: center; justify-content: center; background: #fff; }
    .bars svg { width: 100%; height: 100%; display: block; }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; border-bottom: 1px solid #d4d4d4; padding: 8px 0; }
    .row-full { border-bottom: 1px solid #d4d4d4; padding: 8px 0; }
    .k { font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: #525252; margin-bottom: 2px; }
    .v { font-size: 12.5px; font-weight: 600; line-height: 1.35; word-break: break-word; }
    .mono { font-family: monospace; }
    .tags { display: flex; flex-wrap: wrap; gap: 4px; padding: 8px 0; border-bottom: 1px solid #d4d4d4; }
    .tag { font-family: monospace; font-size: 10px; font-weight: 700; border: 1px solid #000; padding: 2px 6px; border-radius: 3px; }
    .foot { display: flex; justify-content: space-between; align-items: flex-end; padding-top: 10px; }
    .price { font-family: monospace; font-size: 18px; font-weight: 800; }
    .pin-note { font-size: 9.5px; color: #404040; margin-top: 8px; text-align: center; border-top: 1px dashed #a3a3a3; padding-top: 6px; }
  </style>
</head>
<body>
  <article class="label">
    <div class="head">
      <div class="brand">velo35</div>
      <div class="corridor">${escapeHtml(formatCorridor(shipment.corridor).toUpperCase())}</div>
    </div>
    <div class="code-box">
      <div class="code-top">
        <div>
          <div class="code-label">TAKİP KODU (QR + CODE 128)</div>
          <div class="code-val">${escapeHtml(shipment.trackingCode)}</div>
        </div>
        ${qrSvg ? `<div class="qr-box">${qrSvg}</div>` : ""}
      </div>
      <div class="bars">${barcodeSvg}</div>
    </div>
    <div class="row">
      <div>
        <div class="k">Gönderici</div>
        <div class="v">${escapeHtml(shipment.senderName)}</div>
        ${shipment.senderPhone ? `<div class="v mono" style="font-size:11px;font-weight:400;">${escapeHtml(shipment.senderPhone)}</div>` : ""}
      </div>
      <div>
        <div class="k">Alıcı</div>
        <div class="v">${escapeHtml(shipment.recipientName)}</div>
        ${shipment.recipientPhone ? `<div class="v mono" style="font-size:11px;font-weight:400;">${escapeHtml(shipment.recipientPhone)}</div>` : ""}
      </div>
    </div>
    <div class="row-full">
      <div class="k">Varış / Teslimat Adresi</div>
      <div class="v">${escapeHtml(destLabel)}</div>
      <div class="v" style="font-weight:400; margin-top:2px;">${escapeHtml(shipment.streetAddress || "Adres belirtilmedi")}</div>
    </div>
    <div class="row">
      <div>
        <div class="k">Paket &amp; İçerik</div>
        <div class="v">${escapeHtml(formatPackageType(shipment.packageType))} · ${escapeHtml(shipment.contentDescription || "—")}</div>
        <div class="v mono" style="font-size:11px;">${shipment.weightKg} kg · ${shipment.volumetricWeight} desi</div>
      </div>
      <div>
        <div class="k">Tahmini Teslimat</div>
        <div class="v mono" style="font-size:11.5px;">${escapeHtml(formatDate(shipment.estimatedDeliveryAt))}</div>
      </div>
    </div>
    <div class="tags">${badges.map((b) => `<span class="tag">${escapeHtml(b)}</span>`).join("")}</div>
    <div class="foot">
      <div>
        <div class="k">Toplam Ücret (KDV Dahil)</div>
        <div class="price">${escapeHtml(formatCurrency(shipment.fee))}</div>
      </div>
      <div class="mono" style="font-size:10px; text-align:right;">
        <div>KONAK HUB</div>
        <div>${escapeHtml(formatDate(shipment.createdAt))}</div>
      </div>
    </div>
    <div class="pin-note">Teslimat PIN kodu gönderiniz dağıtıma çıktığında alıcıya e-posta ile iletilir.</div>
  </article>
  <script>window.onload = function () { window.focus(); window.print(); };</script>
</body>
</html>`;

  printWin.document.open();
  printWin.document.write(html);
  printWin.document.close();
}

/* --------------------------------------------------------------------------
   6D. ŞUBE BANKOSU: HIZLI BARKOD / VL KODU SORGULAMA, KAMERA & KABUL KARTI
   -------------------------------------------------------------------------- */
function playScanBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 1046;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.11);
    setTimeout(() => ctx.close().catch(() => {}), 220);
  } catch {
    // Ses engellendiyse sessiz devam et
  }
}

function initCounterDesk() {
  const scanForm = document.getElementById("counter-scan-form");
  const scanInput = document.getElementById("counter-scan-input");
  const scanBtn = document.getElementById("counter-scan-btn");
  const cameraBtn = document.getElementById("counter-camera-btn");

  const modal = document.getElementById("counter-intake-modal");
  const closeBtn = document.getElementById("ci-close-btn");
  const doneBtn = document.getElementById("ci-done-btn");
  const nextScanBtn = document.getElementById("ci-next-scan-btn");
  const printBtn = document.getElementById("ci-print-label-btn");
  const dispatchBtn = document.getElementById("ci-dispatch-btn");

  const titleEl = document.getElementById("ci-title");
  const statusBadge = document.getElementById("ci-status-badge");
  const opsBadge = document.getElementById("ci-ops-badge");
  const barcodeBox = document.getElementById("ci-barcode-box");
  const qrBox = document.getElementById("ci-qr-box");
  const summaryGrid = document.getElementById("ci-summary-grid");
  const opNoteEl = document.getElementById("ci-op-note");

  const intakeForm = document.getElementById("ci-intake-form");
  const intakeHeading = document.getElementById("ci-intake-heading");
  const intakeSub = document.getElementById("ci-intake-sub");
  const pkgSelect = document.getElementById("ci-pkg-type");
  const weightInput = document.getElementById("ci-weight");
  const desiInput = document.getElementById("ci-desi");
  const noteInput = document.getElementById("ci-note");
  const limitHintEl = document.getElementById("ci-pkg-limit-hint");
  const feeDiffLabel = document.getElementById("ci-fee-diff-label");
  const liveFeeEl = document.getElementById("ci-live-fee");
  const intakeSubmitBtn = document.getElementById("ci-intake-submit-btn");
  const adminApproveBtn = document.getElementById("ci-admin-approve-btn");

  const deliverForm = document.getElementById("ci-branch-deliver-form");
  const deliverPinInput = document.getElementById("ci-deliver-pin");
  const deliverNoteInput = document.getElementById("ci-deliver-note");
  const deliverSubmitBtn = document.getElementById("ci-deliver-submit-btn");

  const readonlyBanner = document.getElementById("ci-readonly-banner");
  const eventsList = document.getElementById("ci-events-list");

  // Kamera Modalı Elemanları
  const camModal = document.getElementById("camera-scan-modal");
  const camVideo = document.getElementById("camera-scan-video");
  const camStatus = document.getElementById("camera-scan-status");
  const camClose = document.getElementById("camera-scan-close");
  const camCancel = document.getElementById("camera-scan-cancel");
  const camFileBtn = document.getElementById("camera-file-btn");
  const camFileInput = document.getElementById("camera-file-input");
  const camMirrorBtn = document.getElementById("camera-mirror-btn");

  if (!scanForm || !modal) return;

  let activeShipment = null;
  let feeTimer = null;
  let cameraStream = null;
  let cameraScanTimer = null;

  function syncCounterLimits() {
    const limits = getPanelPackageLimits(pkgSelect?.value || "Box");
    if (limitHintEl) limitHintEl.textContent = limits.hint;
    if (weightInput) weightInput.max = String(limits.maxWeight);
    if (desiInput) desiInput.max = String(limits.maxDesi);
  }

  async function refreshCounterFee() {
    if (!activeShipment || !liveFeeEl) return;
    const pkgType = pkgSelect?.value || activeShipment.packageType || "Box";
    const w = Number(weightInput?.value);
    const d = Number(desiInput?.value);
    const err = validatePanelPackageSpecs(pkgType, Number.isFinite(w) ? w : 0, Number.isFinite(d) ? d : 0);
    if (err) {
      if (feeDiffLabel) feeDiffLabel.textContent = "Limit dışı";
      liveFeeEl.textContent = "—";
      return;
    }

    try {
      const data = await authFetch("/api/shipments/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          districtId: activeShipment.airCargoDestinationCode ? 19 : (activeShipment.districtId || 1),
          airCargoDestinationCode: activeShipment.airCargoDestinationCode || null,
          isDoorPickup: Boolean(activeShipment.isDoorPickup),
          originDistrictId: activeShipment.isDoorPickup ? (activeShipment.originDistrictId || 1) : null,
          packageType: pkgType,
          weightKg: w,
          volumetricWeight: d,
          isFragile: Boolean(activeShipment.isFragile),
          isExpress: Boolean(activeShipment.isExpress),
          isColdChain: Boolean(activeShipment.isColdChain)
        })
      }, false);

      const oldFee = Number(activeShipment.fee || 0);
      const newFee = Number(data.totalFee || 0);
      const delta = Math.round((newFee - oldFee) * 100) / 100;
      if (feeDiffLabel) {
        if (Math.abs(delta) < 0.01) feeDiffLabel.textContent = "Güncel Ücret";
        else if (delta > 0) feeDiffLabel.textContent = `Yeni Ücret (+${formatCurrency(delta)})`;
        else feeDiffLabel.textContent = `Yeni Ücret (${formatCurrency(delta)})`;
      }
      liveFeeEl.textContent = formatCurrency(newFee);
    } catch {
      if (feeDiffLabel) feeDiffLabel.textContent = "Güncel Ücret";
      liveFeeEl.textContent = formatCurrency(activeShipment.fee);
    }
  }

  function scheduleCounterFee(immediate = false) {
    if (feeTimer) clearTimeout(feeTimer);
    if (immediate) refreshCounterFee();
    else feeTimer = setTimeout(refreshCounterFee, 200);
  }

  pkgSelect?.addEventListener("change", () => {
    syncCounterLimits();
    scheduleCounterFee(true);
  });
  [weightInput, desiInput].forEach((el) => el?.addEventListener("input", () => scheduleCounterFee(false)));

  function closeCounterModal(focusScan = false) {
    modal.classList.add("hidden");
    document.body.style.overflow = "";
    activeShipment = null;
    if (focusScan && scanInput) {
      scanInput.value = "";
      scanInput.focus();
    }
  }

  function renderCounterCard(shipment) {
    activeShipment = shipment;
    const isAdmin = currentUser?.role === "Admin";
    const isPendingApproval = shipment.status === "PendingApproval";
    const isReceived = shipment.status === "Received";
    const isAwaitingPhysical = !shipment.isPickedUp && isReceived;
    const attempts = Number(shipment.deliveryAttemptCount || 0);
    const isBranchShelf = attempts >= 2 && shipment.status === "InTransit" && !shipment.isAirportHandedOver && !shipment.dispatchCode;

    if (titleEl) titleEl.textContent = shipment.trackingCode;
    if (statusBadge) {
      statusBadge.className = `badge ${shipment.isAirportHandedOver ? "badge-success" : statusBadgeClass(shipment.status)}`;
      statusBadge.textContent = shipment.isAirportHandedOver ? "ADB Uçuşa Verildi" : formatStatus(shipment.status);
    }

    if (opsBadge) {
      if (isAwaitingPhysical) {
        opsBadge.className = "badge badge-warn";
        opsBadge.textContent = shipment.isDoorPickup ? "Kapıdan Alım Bekliyor" : "Şubeye Teslim Bekliyor";
        opsBadge.classList.remove("hidden");
      } else if (isBranchShelf) {
        opsBadge.className = "badge badge-error";
        opsBadge.textContent = "Şubeden Teslim Bekliyor (2/2)";
        opsBadge.classList.remove("hidden");
      } else if (shipment.isPickedUp && isReceived) {
        opsBadge.className = "badge badge-success";
        opsBadge.textContent = "Dağıtım Havuzunda";
        opsBadge.classList.remove("hidden");
      } else {
        opsBadge.classList.add("hidden");
      }
    }

    if (window.VeloBarcode) {
      if (barcodeBox) window.VeloBarcode.renderCode128Into(barcodeBox, shipment.trackingCode, { height: 64, quietZone: 12 });
      if (qrBox) window.VeloBarcode.renderQrInto(qrBox, shipment.trackingCode, { ecc: "Q", quietZone: 2 });
    }

    const flags = [];
    if (shipment.isExpress) flags.push("Ekspres");
    if (shipment.isFragile) flags.push("Kırılacak");
    if (shipment.isColdChain) flags.push("Soğuk Zincir");
    if (shipment.airCargoDestinationCode) flags.push(`Hava Kargo ADB→${shipment.airCargoDestinationCode}`);
    flags.push(shipment.isDoorPickup ? `Adresten Alım (${shipment.originDistrict || "Konak"})` : "Şubeye Elden");

    if (summaryGrid) {
      summaryGrid.innerHTML = `
        <div class="ci-info-box">
          <span class="kpi-label" style="margin-bottom:4px;">Gönderici</span>
          <div style="font-weight:700; font-size:0.92rem;">${escapeHtml(shipment.senderName)}</div>
          ${shipment.senderPhone ? `<div class="mono" style="font-size:0.78rem; color:var(--text-muted);">${escapeHtml(shipment.senderPhone)}</div>` : ""}
          ${shipment.isDoorPickup && shipment.pickupAddress ? `<div style="font-size:0.78rem; color:var(--text-body); margin-top:4px;">Alım: ${escapeHtml(shipment.originDistrict || "")} — ${escapeHtml(shipment.pickupAddress)}</div>` : ""}
        </div>
        <div class="ci-info-box">
          <span class="kpi-label" style="margin-bottom:4px;">Alıcı &amp; Varış</span>
          <div style="font-weight:700; font-size:0.92rem;">${escapeHtml(shipment.recipientName)}</div>
          ${shipment.recipientPhone ? `<div class="mono" style="font-size:0.78rem; color:var(--text-muted);">${escapeHtml(shipment.recipientPhone)}</div>` : ""}
          <div style="font-size:0.8rem; color:var(--text-body); margin-top:3px;"><strong>${escapeHtml(shipment.airCargoDestinationCode ? `ADB → ${shipment.airCargoDestinationCode}` : shipment.district)}</strong> — ${escapeHtml(shipment.streetAddress || "—")}</div>
        </div>
        <div class="ci-info-box" style="grid-column:1 / -1;">
          <div style="display:flex; flex-wrap:wrap; justify-content:space-between; gap:8px; align-items:center;">
            <div>
              <span class="kpi-label" style="margin-bottom:2px;">İçerik &amp; Beyan</span>
              <div style="font-weight:600; font-size:0.88rem;">${escapeHtml(shipment.contentDescription || "—")} · <span class="mono">${escapeHtml(formatPackageType(shipment.packageType))} · ${shipment.weightKg} kg · ${shipment.volumetricWeight} desi</span></div>
            </div>
            <div style="text-align:right;">
              <span class="kpi-label" style="margin-bottom:2px;">Kayıtlı Ücret</span>
              <div class="mono" style="font-weight:700; font-size:0.98rem;">${formatCurrency(shipment.fee)}</div>
            </div>
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:5px; margin-top:8px;">
            ${flags.map((f) => `<span class="badge">${escapeHtml(f)}</span>`).join("")}
            ${shipment.dispatchCode ? `<span class="badge badge-dark mono">Sefer: ${escapeHtml(shipment.dispatchCode)} (${escapeHtml(shipment.vehiclePlate || "")})</span>` : ""}
          </div>
        </div>
      `;
    }

    if (opNoteEl) {
      const noteParts = [];
      if (shipment.aiOperationNote) noteParts.push(`Operasyon: ${shipment.aiOperationNote}`);
      if (shipment.aiCustomerWarning) noteParts.push(`Müşteri Uyarısı: ${shipment.aiCustomerWarning}`);
      if (noteParts.length > 0) {
        opNoteEl.textContent = noteParts.join(" · ");
        opNoteEl.classList.remove("hidden");
      } else {
        opNoteEl.classList.add("hidden");
      }
    }

    // Duruma göre dinamik banko aksiyon paneli
    intakeForm?.classList.add("hidden");
    deliverForm?.classList.add("hidden");
    readonlyBanner?.classList.add("hidden");
    adminApproveBtn?.classList.add("hidden");

    if (isReceived || isPendingApproval) {
      if (pkgSelect) pkgSelect.value = shipment.packageType || "Box";
      if (weightInput) weightInput.value = String(shipment.weightKg ?? 1);
      if (desiInput) desiInput.value = String(shipment.volumetricWeight ?? 1);
      if (noteInput) noteInput.value = "";
      syncCounterLimits();
      scheduleCounterFee(true);

      if (isPendingApproval) {
        if (intakeHeading) intakeHeading.textContent = "Onayınızı Bekleyen Gönderi — Kantar Ön Ölçümü";
        if (intakeSub) intakeSub.textContent = "Tartımı güncelleyebilir veya doğrudan 'İncele & Onayla' ile talebi onaylayabilirsiniz.";
        if (intakeSubmitBtn) intakeSubmitBtn.textContent = "Tartımı Kaydet";
        adminApproveBtn?.classList.remove("hidden");
      } else if (isAwaitingPhysical) {
        if (intakeHeading) intakeHeading.textContent = shipment.isDoorPickup
          ? "Kapıdan Alım Kaydı — Şube Bankosunda Teslim Al"
          : "Şube Fiziksel Kabul & Kantar Tartımı";
        if (intakeSub) intakeSub.textContent = "Paketi kantarda kontrol edin; onayladığınız anda dağıtım havuzuna alınır.";
        if (intakeSubmitBtn) intakeSubmitBtn.textContent = "Paketi Şubede Teslim Al ve Havuza Ekle";
      } else {
        if (intakeHeading) intakeHeading.textContent = "Paket Şubede (Havuza Alınmış) — Tartım Güncelle";
        if (intakeSub) intakeSub.textContent = "Bu paket zaten dağıtım havuzunda. Gerekirse ağırlık/desi düzeltmesi yapabilirsiniz.";
        if (intakeSubmitBtn) intakeSubmitBtn.textContent = "Tartımı Güncelle";
      }

      intakeForm?.classList.remove("hidden");
    } else if (isBranchShelf) {
      if (deliverPinInput) {
        deliverPinInput.value = "";
        deliverPinInput.placeholder = isAdmin ? "PIN (isteğe bağlı)" : "PIN (4 hane)";
      }
      if (deliverNoteInput) deliverNoteInput.value = "";
      deliverForm?.classList.remove("hidden");
    } else if (readonlyBanner) {
      let msg = `Bu gönderi şu an '${formatStatus(shipment.status)}' durumunda.`;
      if (shipment.status === "OutForDelivery") {
        msg = `Bu gönderi şu an sahada dağıtıcıda (${shipment.dispatchCode || "aktif sefer"}). Teslimat kurye panelinden PIN doğrulaması ile yapılır.`;
      } else if (shipment.airCargoDestinationCode && shipment.dispatchCode && shipment.status === "InTransit" && !shipment.isAirportHandedOver) {
        msg = `Bu hava kargo gönderisi şu an ADB Havalimanı Kargo Terminaline aktarma aracında (${shipment.dispatchCode}). Terminal devri kurye panelinden yapılır.`;
      } else if (shipment.isAirportHandedOver) {
        msg = `Bu hava kargo gönderisi ADB Havalimanı Kargo Terminaline devredildi (${shipment.airCargoDestinationCode} uçuşu için aktarmada).`;
      } else if (shipment.status === "Delivered") {
        msg = "Bu gönderinin teslimatı tamamlandı.";
      } else if (shipment.status === "Cancelled") {
        msg = "Bu gönderi iptal edilmiş / reddedilmiş durumda.";
      }
      readonlyBanner.textContent = msg;
      readonlyBanner.classList.remove("hidden");
    }

    const isReadyInCounter = !shipment.dispatchCode &&
      (shipment.status === "Received" || shipment.status === "InTransit") &&
      Boolean(shipment.isPickedUp) &&
      !shipment.isAirportHandedOver &&
      attempts < 2;
    if (dispatchBtn) {
      dispatchBtn.classList.toggle("hidden", !isReadyInCounter);
    }

    if (printBtn) {
      printBtn.classList.toggle("hidden", shipment.status === "Cancelled");
    }

    if (eventsList) {
      const evs = Array.isArray(shipment.events) ? shipment.events : [];
      eventsList.innerHTML = evs.length > 0
        ? evs.map((e) => `
          <li>
            <span class="mono ci-ev-time">${escapeHtml(formatDate(e.timestamp))}</span>
            <span class="ci-ev-desc">${escapeHtml(e.description)}</span>
          </li>
        `).join("")
        : `<li style="color:var(--text-muted);">Hareket kaydı bulunmuyor.</li>`;
    }

    modal.classList.remove("hidden");
    document.body.style.overflow = "hidden";
    if (isBranchShelf) deliverPinInput?.focus();
  }

  async function lookupAndOpen(rawCode, fromScanner = false) {
    const code = String(rawCode || "").trim();
    if (!code) {
      showToast("Lütfen bir barkod okutun veya VL takip kodu girin.", "error");
      scanInput?.focus();
      return;
    }

    if (scanBtn) {
      scanBtn.disabled = true;
      scanBtn.textContent = "Aranıyor...";
    }

    try {
      const shipment = await authFetch(`/api/shipments/lookup/${encodeURIComponent(code)}`);
      if (fromScanner) playScanBeep();
      if (scanInput) scanInput.value = shipment.trackingCode;
      renderCounterCard(shipment);
    } catch (err) {
      showToast(err.message || "Gönderi bulunamadı.", "error");
      scanInput?.select();
    } finally {
      if (scanBtn) {
        scanBtn.disabled = false;
        scanBtn.textContent = "Kodu Aç";
      }
    }
  }

  openCounterLookupFn = (code) => lookupAndOpen(code, false);

  scanForm.addEventListener("submit", (e) => {
    e.preventDefault();
    lookupAndOpen(scanInput?.value || "", false);
  });

  // Fiziksel kabul + tartım formu gönderimi
  intakeForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!activeShipment) return;

    const packageType = pkgSelect?.value || activeShipment.packageType || "Box";
    const weightKg = Number(weightInput?.value) || 0;
    const volumetricWeight = Number(desiInput?.value) || 0;
    const note = noteInput?.value?.trim() || null;

    const specErr = validatePanelPackageSpecs(packageType, weightKg, volumetricWeight);
    if (specErr) {
      showToast(specErr, "error");
      return;
    }

    const isPendingApproval = activeShipment.status === "PendingApproval";
    const endpoint = isPendingApproval
      ? `/api/shipments/${activeShipment.id}/weigh-in`
      : `/api/shipments/${activeShipment.id}/branch-intake`;

    const origText = intakeSubmitBtn.textContent;
    let intakeSucceeded = false;
    intakeSubmitBtn.disabled = true;
    intakeSubmitBtn.textContent = "Kaydediliyor...";
    try {
      const res = await authFetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ weightKg, volumetricWeight, packageType, note })
      });
      intakeSucceeded = true;
      showToast(res.message || "Şube kabul işlemi tamamlandı.", "success");
      loadKpiSummary();
      loadShipments();
      loadPendingOverview();
      loadRoutes();
      // Kartı güncel verilerle anında tazele ki personel hemen Etiket Yazdır diyebilsin
      const refreshed = await authFetch(`/api/shipments/lookup/${encodeURIComponent(activeShipment.trackingCode)}`);
      renderCounterCard(refreshed);
    } catch (err) {
      showToast(err.message || "İşlem tamamlanamadı.", "error");
    } finally {
      intakeSubmitBtn.disabled = false;
      if (!intakeSucceeded) {
        intakeSubmitBtn.textContent = origText;
      }
    }
  });

  adminApproveBtn?.addEventListener("click", () => {
    if (!activeShipment) return;
    const target = activeShipment;
    closeCounterModal(false);
    openShipmentModalFn?.("approve", target);
  });

  // 2/2 Şubeden Alıcıya PIN ile Elden Teslim
  deliverForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!activeShipment) return;
    const isAdmin = currentUser?.role === "Admin";
    const pin = (deliverPinInput?.value || "").trim();

    if (!isAdmin && !/^\d{4}$/.test(pin)) {
      showToast("Şubeden elden teslim için alıcının 4 haneli PIN kodunu girin.", "error");
      deliverPinInput?.focus();
      return;
    }

    deliverSubmitBtn.disabled = true;
    deliverSubmitBtn.textContent = "Doğrulanıyor...";
    try {
      const res = await authFetch(`/api/shipments/${activeShipment.id}/branch-deliver`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deliveryPin: pin || null,
          note: deliverNoteInput?.value?.trim() || null
        })
      });
      showToast(res.message || "Gönderi şubeden teslim edildi!", "success");
      loadKpiSummary();
      loadShipments();
      loadPendingOverview();
      const refreshed = await authFetch(`/api/shipments/lookup/${encodeURIComponent(activeShipment.trackingCode)}`);
      renderCounterCard(refreshed);
    } catch (err) {
      showToast(err.message || "Teslim doğrulanamadı.", "error");
      deliverPinInput?.select();
    } finally {
      deliverSubmitBtn.disabled = false;
      deliverSubmitBtn.textContent = "Şubeden Teslim Et";
    }
  });

  printBtn?.addEventListener("click", () => {
    if (activeShipment) printPanelThermalLabel(activeShipment);
  });
  dispatchBtn?.addEventListener("click", () => {
    if (!activeShipment) return;
    const target = activeShipment;
    closeCounterModal(false);
    openQuickDispatchModalFn?.(target);
  });
  nextScanBtn?.addEventListener("click", () => closeCounterModal(true));
  closeBtn?.addEventListener("click", () => closeCounterModal(false));
  doneBtn?.addEventListener("click", () => closeCounterModal(false));
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeCounterModal(false);
  });

  // Endüstri standardı ZXing-C++ WebAssembly Barkod Okuyucu (Self-hosted — Windows PC, macOS, Android, iOS)
  const scanCanvas = document.createElement("canvas");
  const scanCtx = scanCanvas.getContext("2d", { willReadFrequently: true });
  let zxingReadyPromise = null;

  const ZXING_READER_OPTIONS = {
    formats: ["QRCode", "Code128", "Code39", "EAN13", "DataMatrix"],
    tryHarder: true,
    tryRotate: true,
    tryInvert: true,
    tryDownscale: true,
    tryDenoise: false,
    maxNumberOfSymbols: 3
  };

  function ensureZxingReaderReady() {
    if (!window.ZXingWASM || typeof window.ZXingWASM.readBarcodes !== "function") {
      return Promise.reject(new Error("ZXing barkod motoru yüklenemedi. Sayfayı Ctrl+F5 ile yenileyin."));
    }
    if (!zxingReadyPromise) {
      zxingReadyPromise = Promise.resolve()
        .then(() => window.ZXingWASM.prepareZXingModule({
          overrides: {
            locateFile: (filePath, prefix) =>
              filePath.endsWith(".wasm") ? "/lib/zxing/zxing_reader.wasm?v=3.1.9" : (prefix + filePath)
          },
          fireImmediately: true
        }))
        .catch((err) => {
          zxingReadyPromise = null;
          throw err;
        });
    }
    return zxingReadyPromise;
  }

  function pickBestBarcodeText(results) {
    if (!Array.isArray(results) || results.length === 0) return null;
    const valid = results
      .map((r) => (r && typeof r.text === "string" ? r.text.trim() : ""))
      .filter((t) => t.length >= 4);
    if (valid.length === 0) return null;
    // Tam ekran görüntüsünde birden fazla barkod varsa Velo35 (VL-...) kodunu önceliklendir
    const veloMatch = valid.find((t) => /^VL-/i.test(t));
    return veloMatch || valid[0];
  }

  async function scanDrawableBothOrientations(sourceEl, targetW, targetH, options, drawConfig = {}) {
    if (!scanCtx || !sourceEl || !targetW || !targetH) return null;
    const { smoothing = true, filter = "none" } = drawConfig;
    if (scanCanvas.width !== targetW || scanCanvas.height !== targetH) {
      scanCanvas.width = targetW;
      scanCanvas.height = targetH;
    }

    const drawSource = () => {
      scanCtx.imageSmoothingEnabled = smoothing;
      scanCtx.filter = filter;
      scanCtx.fillStyle = "#FFFFFF";
      scanCtx.fillRect(0, 0, targetW, targetH);
      scanCtx.drawImage(sourceEl, 0, 0, targetW, targetH);
      scanCtx.filter = "none";
    };

    // 1) Düz (normal) kare taraması
    scanCtx.setTransform(1, 0, 0, 1, 0, 0);
    drawSource();
    const normalData = scanCtx.getImageData(0, 0, targetW, targetH);
    const normalHit = pickBestBarcodeText(await window.ZXingWASM.readBarcodes(normalData, options));
    if (normalHit) return normalHit;

    // 2) Yatay aynalı (mirrored webcam / ön kamera) kare taraması
    scanCtx.setTransform(-1, 0, 0, 1, targetW, 0);
    drawSource();
    scanCtx.setTransform(1, 0, 0, 1, 0, 0);
    const mirroredData = scanCtx.getImageData(0, 0, targetW, targetH);
    return pickBestBarcodeText(await window.ZXingWASM.readBarcodes(mirroredData, options));
  }

  async function decodeBarcodeFromBlobOrFile(blobOrFile) {
    await ensureZxingReaderReady();
    // 1. Geçiş: Orijinal ham görsel üzerinde yüksek çözünürlüklü tam tarama
    const directResults = await window.ZXingWASM.readBarcodes(blobOrFile, {
      ...ZXING_READER_OPTIONS,
      tryDenoise: true
    });
    const directHit = pickBestBarcodeText(directResults);
    if (directHit) return directHit;

    // 2. Geçiş: Düz + Yatay Aynalı (selfie/webcam) + küçük görsel 2x büyütmeli tarama
    const imgUrl = URL.createObjectURL(blobOrFile);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Görsel çözümlenemedi."));
        el.src = imgUrl;
      });

      const w = img.naturalWidth || 0;
      const h = img.naturalHeight || 0;
      if (w > 0 && h > 0 && scanCtx) {
        const scale = w < 900 ? 2 : 1;
        const cw = Math.min(2400, Math.round(w * scale));
        const ch = Math.min(2400, Math.round(h * scale));
        const hit = await scanDrawableBothOrientations(img, cw, ch, {
          ...ZXING_READER_OPTIONS,
          tryDenoise: true
        }, { smoothing: false, filter: "contrast(1.2)" });
        if (hit) return hit;
      }
    } finally {
      URL.revokeObjectURL(imgUrl);
    }

    return null;
  }

  function stopCameraScanner() {
    if (cameraScanTimer) {
      clearInterval(cameraScanTimer);
      cameraScanTimer = null;
    }
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
      cameraStream = null;
    }
    if (camVideo) camVideo.srcObject = null;
    camModal?.classList.add("hidden");
  }

  stopCameraScannerFn = stopCameraScanner;

  async function openCameraScanner() {
    if (!camModal || !camVideo) return;
    camModal.classList.remove("hidden");

    if (camStatus) camStatus.textContent = "ZXing barkod motoru hazırlanıyor...";
    try {
      await ensureZxingReaderReady();
    } catch (err) {
      if (camStatus) camStatus.textContent = err?.message || "Barkod motoru başlatılamadı.";
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (camStatus) camStatus.textContent = "Canlı kamera yalnızca HTTPS veya localhost üzerinde açılır. 'Fotoğraftan Oku' veya Ctrl+V ile ekran görüntüsü yapıştırabilirsiniz.";
      return;
    }

    if (camStatus) camStatus.textContent = "Kamera izni bekleniyor...";
    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        },
        audio: false
      });

      // Kullanıcı izin penceresini onaylarken modalı kapattıysa kamerayı hemen serbest bırak
      if (camModal.classList.contains("hidden")) {
        cameraStream.getTracks().forEach((t) => t.stop());
        cameraStream = null;
        return;
      }

      // Destekleyen kameralarda sürekli otomatik odaklamayı aç
      const videoTrack = cameraStream.getVideoTracks()[0];
      if (videoTrack && typeof videoTrack.getCapabilities === "function") {
        const caps = videoTrack.getCapabilities();
        if (Array.isArray(caps.focusMode) && caps.focusMode.includes("continuous")) {
          videoTrack.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {});
        }
      }

      // Ön kamera / laptop webcam'de doğal yön için önizleme aynalamasını otomatik aç (arka kamerada düz bırak)
      const trackSettings = videoTrack && typeof videoTrack.getSettings === "function" ? videoTrack.getSettings() : {};
      const isRearCamera = trackSettings.facingMode === "environment";
      camVideo.classList.toggle("is-mirrored", !isRearCamera);
      if (camMirrorBtn) {
        camMirrorBtn.textContent = !isRearCamera ? "Aynalama: Açık" : "Aynalama: Kapalı";
      }

      camVideo.srcObject = cameraStream;
      await camVideo.play();

      if (camStatus) {
        camStatus.textContent = "Canlı tarama aktif (Düz + Aynalı · QR & Code 128) — Etiketteki karekodu veya barkodu kameraya tutun...";
      }

      let busy = false;
      let frameTick = 0;
      cameraScanTimer = setInterval(async () => {
        if (busy || !camVideo || camVideo.readyState < 2 || !camVideo.videoWidth) return;
        busy = true;
        try {
          const vw = camVideo.videoWidth;
          const vh = camVideo.videoHeight;
          const useEnhancedPass = (frameTick++ % 2 === 1);
          let hit = null;

          if (useEnhancedPass) {
            // Uzak/bulanık 480p-720p laptop webcam'ler için kontrast + ölçek büyütmeli tam kare (düz + aynalı) tarama
            const boostScale = vw <= 720 ? 1.85 : 1.25;
            const outW = Math.min(1280, Math.round(vw * boostScale));
            const outH = Math.round((vh / vw) * outW);
            hit = await scanDrawableBothOrientations(
              camVideo,
              outW,
              outH,
              { ...ZXING_READER_OPTIONS, tryDenoise: true },
              { smoothing: true, filter: "contrast(1.38)" }
            );
          } else {
            const targetW = Math.min(1280, vw);
            const targetH = Math.round((vh / vw) * targetW);
            hit = await scanDrawableBothOrientations(
              camVideo,
              targetW,
              targetH,
              ZXING_READER_OPTIONS,
              { smoothing: true, filter: "none" }
            );
          }

          if (hit) {
            stopCameraScanner();
            lookupAndOpen(hit, true);
          }
        } catch {
          // Kare atlandı, taramaya devam et
        } finally {
          busy = false;
        }
      }, 240);
    } catch (err) {
      if (camStatus) {
        camStatus.textContent = `Kamera açılamadı (${err?.message || "izin reddedildi veya kamera yok"}). 'Fotoğraftan Oku' ya da Ctrl+V ile barkod görseli okutabilirsiniz.`;
      }
    }
  }

  async function handleBarcodeImageFile(file) {
    if (!file) return;
    if (camStatus) camStatus.textContent = "Görsel ZXing motoru ile taranıyor...";
    try {
      const decoded = await decodeBarcodeFromBlobOrFile(file);
      if (decoded) {
        stopCameraScanner();
        lookupAndOpen(decoded, true);
      } else {
        if (camStatus) camStatus.textContent = "Görselde geçerli bir Code 128 / QR barkodu bulunamadı.";
        showToast("Görselde okunabilir bir barkod bulunamadı. Barkodun kesilmediğinden ve net olduğundan emin olun.", "error");
      }
    } catch (err) {
      if (camStatus) camStatus.textContent = err?.message || "Görsel okunamadı.";
      showToast(err?.message || "Görsel barkod taraması başarısız oldu.", "error");
    }
  }

  // Fotoğraf / Ekran Görüntüsünden Barkod Okutma (Dosya seçimi + Ctrl+V yapıştırma)
  camMirrorBtn?.addEventListener("click", () => {
    const mirrored = camVideo?.classList.toggle("is-mirrored");
    if (camMirrorBtn) camMirrorBtn.textContent = mirrored ? "Aynalama: Açık" : "Aynalama: Kapalı";
  });

  camFileBtn?.addEventListener("click", () => camFileInput?.click());
  camFileInput?.addEventListener("change", () => {
    const file = camFileInput.files?.[0];
    camFileInput.value = "";
    handleBarcodeImageFile(file);
  });

  document.addEventListener("paste", (e) => {
    if (!camModal || camModal.classList.contains("hidden")) return;
    const items = Array.from(e.clipboardData?.items || []);
    const imgItem = items.find((it) => it.kind === "file" && it.type.startsWith("image/"));
    if (imgItem) {
      e.preventDefault();
      handleBarcodeImageFile(imgItem.getAsFile());
    }
  });

  cameraBtn?.addEventListener("click", openCameraScanner);
  camClose?.addEventListener("click", stopCameraScanner);
  camCancel?.addEventListener("click", stopCameraScanner);
  camModal?.addEventListener("click", (e) => {
    if (e.target === camModal) stopCameraScanner();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (camModal && !camModal.classList.contains("hidden")) stopCameraScanner();
      else if (!modal.classList.contains("hidden")) closeCounterModal(false);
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
    const routesToDraw = activeRoutes;

    if (routesToDraw.length === 0) {
      titleEl.textContent = "Aktif sefer bulunmuyor";
      metaEl.textContent = "Sabah dağıtımını başlattığında tüm koridor rotaları burada görünür.";
      gmapsLink?.classList.add("hidden");
      if (briefText) briefText.textContent = "";
      if (providerBadge) providerBadge.textContent = "";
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
        const isStopDone = stop.status === "Delivered" || Boolean(stop.isAirportHandedOver);
        const marker = window.L.marker(pt, {
          icon: createStopIcon(stop.sequence, color, isStopDone)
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
    if (briefText) briefText.textContent = "";
    if (providerBadge) providerBadge.textContent = "";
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
    if (briefText) briefText.textContent = "";
    if (providerBadge) providerBadge.textContent = "";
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
    const isStopDone = stop.status === "Delivered" || Boolean(stop.isAirportHandedOver);
    const legInfo = stop.legDistanceKm != null
      ? `<br><small>Önceki noktadan: ${Number(stop.legDistanceKm).toFixed(1)} km · ~${stop.legDurationMinutes ?? 0} dk</small>`
      : "";
    const pinSummary = stop.airCargoDestinationCode
      ? `ADB → ${stop.airCargoDestinationCode} (Terminal Devri)`
      : (isAdminMap ? "Alıcı e-postasında (Yetkili işlem)" : "Alıcıdan alınacak");
    const marker = window.L.marker(pt, {
      icon: createStopIcon(stop.sequence, color, isStopDone)
    }).bindPopup(`
      <div style="min-width:205px; font-family:Inter,sans-serif; line-height:1.45;">
        <strong>${stop.sequence}. Durak · ${escapeHtml(stop.trackingCode)}</strong><br>
        <span>${escapeHtml(stop.recipientName)}</span><br>
        <small>${escapeHtml(stop.district)} — ${escapeHtml(stop.streetAddress || "Adres belirtilmedi")}</small><br>
        <small>PIN: <strong>${escapeHtml(pinSummary)}</strong> · ${stop.weightKg} kg · ${escapeHtml(formatPanelStopStatus(stop))}</small>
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
      briefText.textContent = "";
      if (providerBadge) providerBadge.textContent = "";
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
  const deliveredCount = route.stops.filter((s) => s.status === "Delivered" || Boolean(s.isAirportHandedOver)).length;
  if (titleEl) titleEl.textContent = `${route.dispatchCode} · ${route.vehiclePlate}`;
  if (progressEl) progressEl.textContent = `${deliveredCount} / ${route.stops.length} Tamam`;

  listEl.innerHTML = "";
  route.stops.forEach((stop) => {
    const isAirHanded = Boolean(stop.isAirportHandedOver);
    const isDelivered = stop.status === "Delivered" || isAirHanded;
    const flags = [];
    if (stop.isExpress) flags.push("Ekspres");
    if (stop.isFragile) flags.push("Kırılacak");
    if (stop.isColdChain) flags.push("Soğuk Zincir");
    if (stop.airCargoDestinationCode) flags.push(`ADB→${stop.airCargoDestinationCode}`);
    if (stop.isDoorPickup) flags.push(`Alım: ${stop.originDistrict || "İzmir"}`);
    if (Number(stop.deliveryAttemptCount || 0) >= 2 && !isDelivered) flags.push("2/2 Şubede Bekliyor");

    const stopStatusText = formatPanelStopStatus(stop);
    const stopStatusClass = panelStopBadgeClass(stop);

    const li = document.createElement("li");
    li.className = `courier-stop-item${isDelivered ? " is-delivered" : ""}`;
    li.innerHTML = `
      <div class="courier-stop-top">
        <div style="display:flex; align-items:center; gap:8px;">
          <span class="courier-stop-num" style="background:${isDelivered ? "#15803D" : color};">${isDelivered ? "✓" : stop.sequence}</span>
          <strong class="mono" style="font-size:0.86rem;">${escapeHtml(stop.trackingCode)}</strong>
        </div>
        <span class="badge ${stopStatusClass}">${escapeHtml(stopStatusText)}</span>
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
        ${stop.airCargoDestinationCode
          ? `<span class="mono" style="font-size:0.76rem; color:var(--text-muted);">Hava Kargo · ADB Terminal Devri</span>`
          : (isAdminManifest
            ? `<span class="mono pin-cell-row" style="margin-top:0;">PIN: <strong class="stop-pin-mask" data-revealed="false">••••</strong>${stop.deliveryPin ? `<button type="button" class="pin-inline-btn stop-pin-reveal-btn">Göster</button>` : ""}</span>`
            : `<span class="mono" style="font-size:0.78rem; color:var(--text-muted);">Teslimat sahada kurye PIN'i ile yapılır</span>`)
        }
        <div style="display:flex; gap:6px; align-items:center;">
          <button type="button" class="btn btn-ghost btn-sm focus-stop-btn">Haritada gör</button>
          ${!isDelivered && isAdminManifest ? `<button type="button" class="btn btn-primary btn-sm deliver-stop-btn">${stop.airCargoDestinationCode ? "ADB Devrini Tamamla" : "Yönetici Teslimi"}</button>` : ""}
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
      if (currentUser?.role !== "Admin") return;
      const isAirStop = Boolean(stop.airCargoDestinationCode);
      deliverBtn.disabled = true;
      deliverBtn.textContent = "Kaydediliyor...";
      try {
        const res = await authFetch(`/api/shipments/${stop.shipmentId}/status`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(isAirStop
            ? {
                newStatus: "InTransit",
                isAirportHandover: true,
                description: `${route.dispatchCode} seferinde ADB Havalimanı Kargo Terminaline devredildi (Yönetici onayı).`
              }
            : {
                newStatus: "Delivered",
                description: `${route.dispatchCode} seferinde ${stop.sequence}. durakta teslim edildi.`,
                deliveryPin: null
              })
        });
        showToast(res.message || `${stop.trackingCode} güncellendi.`, "success");
        loadKpiSummary();
        loadShipments();
        await loadRoutes();
      } catch (err) {
        showToast(err.message, "error");
        deliverBtn.disabled = false;
        deliverBtn.textContent = isAirStop ? "ADB Devrini Tamamla" : "Yönetici Teslimi";
      }
    });

    listEl.appendChild(li);
  });
}

// Dağıtıcı ve araç seçim kutularını pending-overview yanıtıyla besler
function parseCourierSelectionValue(rawValue) {
  if (rawValue === "open") return { courierUserId: null, autoAssignCourier: false };
  if (!rawValue || rawValue === "auto") return { courierUserId: null, autoAssignCourier: true };
  const id = Number(rawValue);
  return Number.isFinite(id) && id > 0
    ? { courierUserId: id, autoAssignCourier: false }
    : { courierUserId: null, autoAssignCourier: true };
}

function populateDispatchVehicleSelect(selectEl, vehicles, defaultLabel = "Otomatik En Uygun Araç") {
  if (!selectEl) return;
  const prev = selectEl.value;
  const list = Array.isArray(vehicles) ? vehicles : [];
  const options = [`<option value="">${escapeHtml(defaultLabel)}</option>`];

  list.forEach((v) => {
    const coldTag = v.hasColdChain ? " · Soğuk Zincir" : "";
    const statusTag = v.isAvailable ? "" : " (Görevde)";
    options.push(
      `<option value="${v.id}" ${v.isAvailable ? "" : "disabled"}>` +
      `${escapeHtml(v.licensePlate)} — ${escapeHtml(v.makeModel)} · ${escapeHtml(v.typeLabel || formatVehicleType(v.type))} · ${v.capacityKg} kg${coldTag}${statusTag}` +
      `</option>`
    );
  });

  selectEl.innerHTML = options.join("");
  if (prev && list.some((v) => String(v.id) === prev && v.isAvailable)) {
    selectEl.value = prev;
  }
}

function populateDispatchCourierSelect(selectEl, couriers) {
  if (!selectEl) return;
  const prev = selectEl.value;
  const list = Array.isArray(couriers) ? couriers : [];
  const idleCouriers = list.filter((c) => !c.hasActiveRoute);
  const autoHint = idleCouriers.length > 0
    ? `Otomatik Ata (${idleCouriers[0].fullName})`
    : "Otomatik Ata (Açık Havuz)";

  const options = [
    `<option value="auto">${escapeHtml(autoHint)}</option>`,
    ...list.map((c) => {
      const busyNote = c.hasActiveRoute ? ` — Seferde (${c.activeDispatchCode || "Aktif"})` : " — Müsait";
      return `<option value="${c.id}" ${c.hasActiveRoute ? "disabled" : ""}>${escapeHtml(c.fullName)}${escapeHtml(busyNote)}</option>`;
    }),
    `<option value="open">Atamadan Açık Sefer Havuzuna Bırak</option>`
  ];

  selectEl.innerHTML = options.join("");
  if (prev && [...selectEl.options].some((o) => o.value === prev && !o.disabled)) {
    selectEl.value = prev;
  }
}

// GET /api/routes/pending-overview
async function loadPendingOverview() {
  const grid = document.getElementById("pending-corridors-grid");
  const badge = document.getElementById("pending-summary-badge");
  const allBtn = document.getElementById("morning-dispatch-all-btn");
  const selBtn = document.getElementById("morning-dispatch-selected-btn");
  const routeVehicleSelect = document.getElementById("route-vehicle-select");
  const plannerCourierSelect = document.getElementById("planner-courier-select");
  if (!grid) return;

  try {
    const overview = await authFetch("/api/routes/pending-overview");
    latestPendingOverview = overview;
    if (badge) {
      badge.textContent = `${overview.totalPendingShipments} hazır kargo (${overview.totalPendingWeightKg} kg) · ${overview.availableVehicleCount}/${overview.totalVehicleCount} müsait araç · ${overview.availableCourierCount ?? 0}/${overview.totalCourierCount ?? 0} müsait dağıtıcı`;
    }

    populateDispatchVehicleSelect(routeVehicleSelect, overview.vehicles, "Otomatik En Uygun Araç");
    populateDispatchCourierSelect(plannerCourierSelect, overview.couriers);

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
      if (c.airCargoCount > 0) tags.push(`${c.airCargoCount} ADB Hava`);
      if (c.highSecurityCount > 0) tags.push(`${c.highSecurityCount} Özel Sevk`);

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
        const singleCorridorSelect = document.getElementById("route-corridor-select");
        if (singleCorridorSelect && c.pendingCount > 0) {
          singleCorridorSelect.value = c.corridor;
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
  if (isMorningDispatchRunning) {
    selBtn.disabled = true;
    return;
  }
  const count = selectedDispatchCorridors.size;
  const noVehicles = latestPendingOverview && Number(latestPendingOverview.availableVehicleCount || 0) === 0;
  selBtn.disabled = count === 0 || Boolean(noVehicles);
  selBtn.textContent = count > 0 ? `Seçili Koridorları Başlat (${count})` : "Seçili Koridorları Başlat";
}

function initRouteControls() {
  const form = document.getElementById("create-route-form");
  const select = document.getElementById("route-corridor-select");
  const vehicleSelect = document.getElementById("route-vehicle-select");
  const plannerCourierSelect = document.getElementById("planner-courier-select");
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
    renderCurrentMapView();
  });

  async function runMorningDispatch(corridorsList, triggerBtn, switchToRoutesTab = false) {
    if (isMorningDispatchRunning) return;
    isMorningDispatchRunning = true;
    const originalText = triggerBtn.textContent;
    triggerBtn.disabled = true;
    triggerBtn.textContent = "Optimize ediliyor & atanıyor...";

    const courierChoice = parseCourierSelectionValue(plannerCourierSelect?.value || "auto");

    try {
      const res = await authFetch("/api/routes/morning-dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          corridors: corridorsList && corridorsList.length > 0 ? corridorsList : null,
          includeAiBrief: true,
          courierUserId: courierChoice.courierUserId,
          autoAssignCourier: courierChoice.autoAssignCourier
        })
      });

      showToast(res.message || "Dağıtım optimize edildi ve seferler başlatıldı!", "success");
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
      if (switchToRoutesTab) {
        setActiveTab("routes", false);
        refreshRouteMapLayout();
      }
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      isMorningDispatchRunning = false;
      triggerBtn.disabled = false;
      triggerBtn.textContent = originalText;
      updateSelectedDispatchButton();
    }
  }

  runQuickMorningDispatchFn = (btn, switchTab = true) => runMorningDispatch(null, btn, switchTab);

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
    const rawVeh = vehicleSelect?.value || "";
    const vehicleId = rawVeh ? Number(rawVeh) : null;
    const courierChoice = parseCourierSelectionValue(plannerCourierSelect?.value || "auto");

    submitBtn.disabled = true;
    submitBtn.textContent = "Başlatılıyor...";

    try {
      const route = await authFetch("/api/routes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          corridor,
          vehicleId,
          courierUserId: courierChoice.courierUserId,
          autoAssignCourier: courierChoice.autoAssignCourier
        })
      });

      showToast(route.message || `${route.dispatchCode} seferi ${route.vehicle.licensePlate} ile başlatıldı!`, "success");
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

// Hızlı Dağıtıma Çıkar & Araç/Dağıtıcı Seçim Modalı (Tablo satırı & Şube Bankosu)
function initQuickDispatchModal() {
  const modal = document.getElementById("quick-dispatch-modal");
  const form = document.getElementById("quick-dispatch-form");
  const titleEl = document.getElementById("qd-modal-title");
  const metaBar = document.getElementById("qd-meta-bar");
  const closeBtn = document.getElementById("qd-close-btn");
  const cancelBtn = document.getElementById("qd-cancel-btn");
  const submitBtn = document.getElementById("qd-submit-btn");

  const corridorRadio = document.getElementById("qd-scope-corridor");
  const singleRadio = document.getElementById("qd-scope-single");
  const corridorCard = document.getElementById("qd-scope-corridor-card");
  const singleCard = document.getElementById("qd-scope-single-card");
  const corridorTitle = document.getElementById("qd-scope-corridor-title");
  const corridorSub = document.getElementById("qd-scope-corridor-sub");
  const singleTitle = document.getElementById("qd-scope-single-title");
  const singleSub = document.getElementById("qd-scope-single-sub");

  const vehicleSelect = document.getElementById("qd-vehicle-select");
  const courierSelect = document.getElementById("qd-courier-select");

  if (!modal || !form) return;

  let targetShipment = null;

  function syncScopeSelection() {
    const isCorridor = Boolean(corridorRadio?.checked);
    corridorCard?.classList.toggle("is-selected", isCorridor);
    singleCard?.classList.toggle("is-selected", !isCorridor);
  }

  corridorRadio?.addEventListener("change", syncScopeSelection);
  singleRadio?.addEventListener("change", syncScopeSelection);

  function closeModal() {
    modal.classList.add("hidden");
    document.body.style.overflow = "";
    targetShipment = null;
  }

  openQuickDispatchModalFn = async (shipment) => {
    if (!shipment) return;
    targetShipment = shipment;

    if (titleEl) titleEl.textContent = `${shipment.trackingCode} — ${shipment.airCargoDestinationCode ? "ADB Aktarmaya Çıkar" : "Dağıtıma Çıkar"}`;
    const destText = shipment.airCargoDestinationCode
      ? `ADB Havalimanı → ${shipment.airCargoDestinationCode}`
      : `${shipment.district} (${formatCorridor(shipment.corridor)} Koridoru)`;
    if (metaBar) {
      metaBar.innerHTML = `
        <div>Alıcı: <strong>${escapeHtml(shipment.recipientName)}</strong> · Varış: <strong>${escapeHtml(destText)}</strong></div>
        <div class="mono" style="margin-top:3px; font-size:0.8rem; color:var(--text-muted);">
          ${escapeHtml(formatPackageType(shipment.packageType))} · ${shipment.weightKg} kg · ${shipment.volumetricWeight} desi
        </div>
      `;
    }

    // Güncel filo & müsait dağıtıcı durumunu tazele
    try {
      latestPendingOverview = await authFetch("/api/routes/pending-overview");
    } catch {
      // Önbellekteki son özet varsa onu kullan
    }

    const overview = latestPendingOverview;
    populateDispatchVehicleSelect(vehicleSelect, overview?.vehicles || []);
    populateDispatchCourierSelect(courierSelect, overview?.couriers || []);
    if (vehicleSelect) vehicleSelect.value = "";
    if (courierSelect) courierSelect.value = "auto";

    const corridorStats = (overview?.corridors || []).find((c) => c.corridor === shipment.corridor);
    const corridorCount = corridorStats ? Number(corridorStats.pendingCount || 1) : 1;
    const corridorKg = corridorStats ? corridorStats.totalWeightKg : shipment.weightKg;
    const corridorLabel = formatCorridor(shipment.corridor);

    if (corridorTitle) {
      corridorTitle.textContent = `${corridorLabel} Koridorundaki Tüm Hazır Kargolar (${corridorCount} kargo)`;
    }
    if (corridorSub) {
      corridorSub.textContent = `Toplam ${corridorKg} kg yük tek seferde optimize edilip aynı araca yüklenir.`;
    }
    if (singleTitle) {
      singleTitle.textContent = `Yalnızca ${shipment.trackingCode} (1 kargo)`;
    }
    if (singleSub) {
      singleSub.textContent = `${destText} · ${shipment.weightKg} kg için münferit sefer başlatılır.`;
    }

    const isAirTarget = Boolean(shipment.airCargoDestinationCode);
    const qdInfoNote = document.getElementById("qd-info-note");
    if (qdInfoNote) {
      qdInfoNote.innerHTML = isAirTarget
        ? "Onayladığınızda hava kargo <strong>Aktarmada</strong> durumuna geçer ve ADB Havalimanı Kargo Terminali çözüm ortağına sevk edilir; teslimat PIN kodu üretilmez."
        : "Onayladığınızda kargolar <strong>Dağıtımda</strong> durumuna geçer, ORS yol rotası oluşturulur ve alıcılara 4 haneli teslimat PIN kodu e-posta ile iletilir.";
    }
    if (submitBtn) {
      const noVeh = Number(overview?.availableVehicleCount || 0) === 0;
      submitBtn.disabled = noVeh;
      submitBtn.textContent = noVeh
        ? "Müsait Araç Yok"
        : (isAirTarget ? "Seferi Başlat & ADB Aktarmaya Çıkar" : "Seferi Başlat & Dağıtıma Çıkar");
    }
    if (corridorCount > 1) {
      if (corridorRadio) corridorRadio.checked = true;
      corridorCard?.classList.remove("hidden");
    } else {
      if (singleRadio) singleRadio.checked = true;
      corridorCard?.classList.add("hidden");
    }
    syncScopeSelection();

    modal.classList.remove("hidden");
    document.body.style.overflow = "hidden";
  };

  closeBtn?.addEventListener("click", closeModal);
  cancelBtn?.addEventListener("click", closeModal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.classList.contains("hidden")) closeModal();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!targetShipment) return;

    const useSingle = Boolean(singleRadio?.checked);
    const rawVeh = vehicleSelect?.value || "";
    const vehicleId = rawVeh ? Number(rawVeh) : null;
    const courierChoice = parseCourierSelectionValue(courierSelect?.value || "auto");

    submitBtn.disabled = true;
    submitBtn.textContent = "Sefer başlatılıyor...";
    try {
      const route = await authFetch("/api/routes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          corridor: targetShipment.corridor,
          shipmentIds: useSingle ? [targetShipment.id] : null,
          vehicleId,
          courierUserId: courierChoice.courierUserId,
          autoAssignCourier: courierChoice.autoAssignCourier
        })
      });

      showToast(route.message || `${route.dispatchCode} seferi başlatıldı!`, "success");
      selectedRouteId = route.id;
      showAllActiveOnMap = false;
      closeModal();

      loadKpiSummary();
      loadPendingOverview();
      await loadRoutes();
      loadShipments();
      loadFleet();
    } catch (err) {
      showToast(err.message || "Sefer başlatılamadı.", "error");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Seferi Başlat & Dağıtıma Çıkar";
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
    } else if (allRoutes.length === 0) {
      selectedRouteId = null;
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
    selectedRouteId = null;
    grid.innerHTML = `<div class="card" style="grid-column:1 / -1; color:var(--text-muted);">Bu filtreye uygun dağıtım seferi bulunmuyor.</div>`;
    return;
  }

  if (!showAllActiveOnMap && !filtered.some((r) => r.id === selectedRouteId)) {
    selectedRouteId = filtered[0].id;
  }

  grid.innerHTML = "";
  filtered.forEach((route) => {
    const card = document.createElement("article");
    const isSelected = route.id === selectedRouteId && !showAllActiveOnMap;
    card.className = `route-card${isSelected ? " is-selected" : ""}`;

    const color = getCorridorColor(route.corridor);
    const stopsHtml = (route.stops || []).map((stop) => {
      return `
      <li class="route-stop-row">
        <span class="mono">${stop.sequence}. ${escapeHtml(stop.trackingCode)} · ${escapeHtml(stop.district)}</span>
        <span class="badge ${panelStopBadgeClass(stop)}">${escapeHtml(formatPanelStopStatus(stop))}</span>
      </li>
    `;
    }).join("");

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
        loadPendingOverview();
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

  const vehTypeSelect = document.getElementById("veh-type");
  const vehColdChk = document.getElementById("veh-cold");
  vehTypeSelect?.addEventListener("change", () => {
    if (vehTypeSelect.value === "Refrigerated" && vehColdChk) {
      vehColdChk.checked = true;
    }
  });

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
        <td><span class="badge${vehicle.type === "SecureCourier" ? " badge-dark" : ""}">${escapeHtml(formatVehicleType(vehicle.type))}</span></td>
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
      warnBox.textContent = "";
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

    if (summaryText) summaryText.textContent = "";
    summaryBox?.classList.add("hidden");
    if (jsonPre) jsonPre.textContent = "";
    jsonBox?.classList.add("hidden");
    const adminWarnBox = document.getElementById("admin-lbl-ai-warn");
    if (adminWarnBox) {
      adminWarnBox.textContent = "";
      adminWarnBox.classList.add("hidden");
    }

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
  initWeighInModal();
  initCounterDesk();
  initQuickDispatchModal();
  initRouteControls();
  initFleetControls();
  initAdminControls();
  initAdminAiTest();
  initScrollingPlaceholders();
  checkSessionOnLoad();
});