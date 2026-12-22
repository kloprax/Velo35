/* ==========================================================================
   VELO35 - MÜŞTERİ VİTRİNİ JAVASCRIPT (js/app.js)
   Sadece index.html sayfasının etkileşimlerini ve müşteri API çağrılarını yönetir.
   ========================================================================== */

// Göreli API adresi: ASP.NET Core wwwroot içinde port değişse bile doğrudan çalışır
const API_BASE = "";

// localStorage anahtar isimleri (tema anahtarı panel.html ile ortaktır)
const THEME_STORAGE_KEY = "velo35_theme";
const RECENT_SHIPMENTS_KEY = "velo35_recent_shipments";

// Tüm İzmir ilçe/nokta verisini filtreleme için bellekte tutarız
let allDistricts = [];

/* --------------------------------------------------------------------------
   1. YARDIMCI FONKSİYONLAR (ENUM ÇEVİRİ, TARİH, PARA, GÜVENLİK, BİLDİRİM)
   -------------------------------------------------------------------------- */

// Backend'den gelen koridor enum değerlerini Türkçe karşılığına çevirir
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

// Backend'den gelen kargo durum enum değerlerini Türkçe karşılığına çevirir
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

// Backend'den gelen paket tipi enum değerlerini Türkçe karşılığına çevirir
function formatPackageType(packageType) {
  const map = {
    Envelope: "Zarf",
    Box: "Koli",
    Pallet: "Palet"
  };
  return map[packageType] || packageType || "Koli";
}

// Hava kargo hedef kodlarını müşteri yüzünde okunaklı şehir adına çevirir
const AIR_CITY_LABELS = {
  IST: "İstanbul",
  ESB: "Ankara",
  AYT: "Antalya",
  COV: "Adana / Mersin",
  TZX: "Trabzon",
  GZT: "Gaziantep",
  DIY: "Diyarbakır",
  ASR: "Kayseri",
  SZF: "Samsun",
  BJV: "Muğla / Bodrum",
  DLM: "Muğla / Dalaman",
  VAN: "Van",
  ERZ: "Erzurum",
  ADB: "İzmir"
};

function formatAirCity(code) {
  if (!code) return "";
  const key = String(code).trim().toUpperCase();
  return AIR_CITY_LABELS[key] || key;
}

// Havalimanı kargo terminali adını müşteri yüzünde kısaltmasız (ADB olmadan) gösterir
function formatDistrictDisplay(name, districtId = null) {
  if (Number(districtId) === 19 || /^ADB\b/i.test(String(name || "").trim())) {
    return "Adnan Menderes Havalimanı Kargo";
  }
  return name || "—";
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

  // ISO benzeri tarih-saat metninde zaman dilimi (Z veya +/-HH:MM) yoksa UTC kabul et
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

// Müşteri bilgilendirmesinin mevzuat / şube ön kontrolü gerektirip gerektirmediğini belirler (yalnızca bu durumda amber vurgu uygulanır)
function isCriticalCustomerWarning(data) {
  if (!data || !data.aiCustomerWarning) return false;
  if (data.requiresBranchApproval || data.submissionSource === "AiBranchApproval") return true;
  return /ruhsat|şube ön kontrol|6136|2521/i.test(data.aiCustomerWarning);
}

// HTML enjeksiyonunu (XSS) ve attribute kırılmalarını önlemek için 5 özel karakteri (&, <, >, ", ') güvenli hale getirir
function escapeHtml(text) {
  if (text === null || text === undefined) return "";
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Ekranın sağ altında şık bildirim (toast) kutusu gösterir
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

  // 4,5 saniye sonra otomatik kapat
  setTimeout(() => {
    if (toast.isConnected) toast.remove();
  }, 4500);
}

// Tüm fetch istekleri için ortak hata yakalayıcı ve isteğe bağlı zaman aşımı
async function apiFetch(path, options = {}) {
  const { timeoutMs, ...fetchOptions } = options;
  let controller = null;
  let timeoutId = null;

  if (typeof timeoutMs === "number" && timeoutMs > 0 && !fetchOptions.signal && typeof AbortController !== "undefined") {
    controller = new AbortController();
    fetchOptions.signal = controller.signal;
    timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  }

  try {
    const response = await fetch(`${API_BASE}${path}`, fetchOptions);
    let data = null;

    // Yanıt JSON ise ayrıştır, değilse boş bırak
    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      data = await response.json();
    }

    if (!response.ok) {
      if (data && data.detail) {
        console.error("Velo35 API hatası:", path, data);
      }
      const errorMessage = (data && data.message) ? data.message : `İşlem başarısız oldu (Kod: ${response.status}).`;
      const error = new Error(errorMessage);
      error.status = response.status;
      error.payload = data;
      throw error;
    }

    return data;
  } catch (err) {
    if (err?.name === "AbortError") {
      const timeoutErr = new Error("Velo AI yanıt süresi doldu.");
      timeoutErr.isTimeout = true;
      throw timeoutErr;
    }
    // Sunucu kapalıysa veya yerel önizleme (file://) yapılıyorsa kullanıcı dostu mesaj üret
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

// Velo AI istekleri için zaman aşımı ve yedek ağ tekrarı (sunucu tarafında 3 deneme + Helium/Hydrogen üst ajan geçişi yapılır)
const AI_MAX_RETRIES = 1;
const AI_ATTEMPT_TIMEOUT_MS = 75000;
const AI_RETRY_DELAYS_MS = [900];

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableAiError(err) {
  if (!err) return false;
  if (err.isTimeout || err.isNetworkError || err.name === "AbortError") return true;
  if (typeof err.status !== "number") return true;
  return err.status === 408 || err.status >= 500;
}

async function runWithAiRetry(requestFn, onRetry) {
  let lastError = null;
  for (let attempt = 0; attempt <= AI_MAX_RETRIES; attempt++) {
    try {
      return await requestFn(attempt);
    } catch (err) {
      lastError = err;
      if (attempt >= AI_MAX_RETRIES || !isRetryableAiError(err)) {
        throw err;
      }
      const retryNumber = attempt + 1;
      if (typeof onRetry === "function") {
        onRetry(retryNumber, AI_MAX_RETRIES, err);
      }
      await waitMs(AI_RETRY_DELAYS_MS[attempt] || 1200);
    }
  }
  throw lastError;
}

// Mobil ve tablet (tek sütunlu) görünümde gönderi etiketine yumuşakça kaydırır
function isStackedLabelLayout() {
  return Boolean(window.matchMedia && window.matchMedia("(max-width: 1024px)").matches);
}

function scrollToShippingLabel(force = false) {
  if (!force && !isStackedLabelLayout()) return;
  const labelEl = document.getElementById("shipping-label");
  if (!labelEl) return;
  if (document.activeElement && typeof document.activeElement.blur === "function") {
    document.activeElement.blur();
  }
  labelEl.scrollIntoView({ behavior: "smooth", block: "start" });
}

function setLabelAnalyzingState(active, message = "Velo AI gönderi etiketini hazırlıyor...") {
  const labelEl = document.getElementById("shipping-label");
  const bannerEl = document.getElementById("lbl-analyzing-banner");
  const textEl = document.getElementById("lbl-analyzing-text");
  labelEl?.classList.toggle("is-analyzing", active);
  if (bannerEl) bannerEl.classList.toggle("hidden", !active);
  if (textEl && message) textEl.textContent = message;
}

/* --------------------------------------------------------------------------
   2. TEMA YÖNETİMİ (AYDINLIK / KARANLIK MOD — index.html & panel.html ORTAK)
   -------------------------------------------------------------------------- */
function initTheme() {
  const toggleBtn = document.getElementById("theme-toggle");
  const sunIcon = document.getElementById("theme-icon-sun");
  const moonIcon = document.getElementById("theme-icon-moon");

  // Temayı HTML etiketine uygular ve ikonları günceller
  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    if (sunIcon && moonIcon) {
      sunIcon.classList.toggle("hidden", theme === "dark");
      moonIcon.classList.toggle("hidden", theme !== "dark");
    }
  }

  // Kayıtlı tema yoksa işletim sistemi tercihini izle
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
   3. NAVBAR KAYDIRMA DAVRANIŞI VE MOBİL HAMBURGER MENÜ
   -------------------------------------------------------------------------- */
function initNavbar() {
  const header = document.getElementById("site-header");
  const hamburgerBtn = document.getElementById("hamburger-btn");
  const mobileMenu = document.getElementById("mobile-menu");

  // Aşağı kaydırırken navbar'ı gizle, yukarı kaydırırken geri getir
  let lastScrollY = window.scrollY;
  window.addEventListener("scroll", () => {
    const currentY = window.scrollY;
    const menuOpen = mobileMenu && mobileMenu.classList.contains("is-open");

    if (!menuOpen && currentY > 90 && currentY > lastScrollY) {
      header.classList.add("nav-hidden");
    } else {
      header.classList.remove("nav-hidden");
    }
    lastScrollY = currentY;
  }, { passive: true });

  if (!hamburgerBtn || !mobileMenu) return;

  function closeMobileMenu() {
    mobileMenu.classList.remove("is-open");
    hamburgerBtn.setAttribute("aria-expanded", "false");
  }

  hamburgerBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const isOpen = mobileMenu.classList.toggle("is-open");
    hamburgerBtn.setAttribute("aria-expanded", String(isOpen));
  });

  // Link seçilince menüyü kapat
  mobileMenu.querySelectorAll(".mobile-nav-link").forEach((link) => {
    link.addEventListener("click", closeMobileMenu);
  });

  // Menü dışına tıklanınca kapat
  document.addEventListener("click", (e) => {
    if (mobileMenu.classList.contains("is-open") && !mobileMenu.contains(e.target) && !hamburgerBtn.contains(e.target)) {
      closeMobileMenu();
    }
  });

  // Escape tuşuna basınca kapat
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMobileMenu();
  });
}

/* --------------------------------------------------------------------------
   4. HERO SLAYT GEÇİŞİ (6 SANİYEDE BİR SENKRON BAŞLIK + SİNEMATİK 2.5D HAREKET)
   -------------------------------------------------------------------------- */
function initHeroSlider() {
  const slides = document.querySelectorAll(".hero-slide");
  const titles = document.querySelectorAll(".hero-title-item");
  const dots = document.querySelectorAll(".hero-dot");
  const voiceBubble = document.getElementById("hero-voice-bubble");
  if (slides.length === 0) return;

  // Geçiş sırasında kare düşüşü yaşanmaması için tüm slayt görsellerini önceden decode et
  document.querySelectorAll(".hero-slide img").forEach((img) => {
    if (typeof img.decode === "function") {
      img.decode().catch(() => {});
    }
  });

  function syncVoiceBubble(index) {
    if (!voiceBubble) return;
    if (index === 0) {
      voiceBubble.classList.remove("is-active");
      void voiceBubble.offsetWidth;
      voiceBubble.classList.add("is-active");
    } else {
      voiceBubble.classList.remove("is-active");
    }
  }

  let activeIndex = 0;
  let timerId = null;
  const leaveTimers = new WeakMap();

  function goToSlide(nextIndex) {
    if (nextIndex === activeIndex) return;

    const prevSlide = slides[activeIndex];
    const nextSlide = slides[nextIndex];

    const pendingNextLeave = leaveTimers.get(nextSlide);
    if (pendingNextLeave) {
      clearTimeout(pendingNextLeave);
      leaveTimers.delete(nextSlide);
    }

    prevSlide.classList.remove("is-active");
    prevSlide.classList.add("is-leaving");
    titles[activeIndex]?.classList.remove("is-active");
    dots[activeIndex]?.classList.remove("is-active");

    const pendingPrevLeave = leaveTimers.get(prevSlide);
    if (pendingPrevLeave) {
      clearTimeout(pendingPrevLeave);
    }
    const tid = setTimeout(() => {
      prevSlide.classList.remove("is-leaving");
      leaveTimers.delete(prevSlide);
    }, 1200);
    leaveTimers.set(prevSlide, tid);

    nextSlide.classList.remove("is-leaving");
    // Animasyonu baştan temiz başlatmak için reflow
    void nextSlide.offsetWidth;
    nextSlide.classList.add("is-active");
    titles[nextIndex]?.classList.add("is-active");
    dots[nextIndex]?.classList.add("is-active");
    syncVoiceBubble(nextIndex);

    activeIndex = nextIndex;
  }

  function startAutoPlay() {
    if (timerId) clearInterval(timerId);
    timerId = setInterval(() => {
      goToSlide((activeIndex + 1) % slides.length);
    }, 6000);
  }

  dots.forEach((dot, index) => {
    dot.addEventListener("click", () => {
      goToSlide(index);
      startAutoPlay();
    });
  });

  slides[0].classList.remove("is-active");
  void slides[0].offsetWidth;
  slides[0].classList.add("is-active");
  syncVoiceBubble(0);

  startAutoPlay();
}

/* --------------------------------------------------------------------------
   5. CANLI KARGO TAKİBİ (GET /api/shipments/track/{trackingCode})
   -------------------------------------------------------------------------- */
function initTracking() {
  const form = document.getElementById("track-form");
  const input = document.getElementById("track-code-input");
  const submitBtn = document.getElementById("track-submit-btn");
  const closeBtn = document.getElementById("tr-close-btn");
  const resultCard = document.getElementById("track-result-card");

  if (!form || !input) return;

  if (closeBtn) {
    closeBtn.addEventListener("click", () => {
      resetTrackingResultCard();
    });
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = input.value.trim().toUpperCase();

    if (!code) {
      showToast("Lütfen bir takip kodu girin (Örn: VL-10482).", "error");
      input.focus();
      return;
    }

    await fetchAndRenderTracking(code, submitBtn);
  });
}

let hasCompletedLabel = false;
let lastCompletedLabelData = null;
let activeTrackingRequestSeq = 0;
let activeTrackingCode = "";
let otpCooldownInterval = null;
let handleBulkFileDropFn = null;

function clearOtpCooldown() {
  if (otpCooldownInterval) {
    clearInterval(otpCooldownInterval);
    otpCooldownInterval = null;
  }
}

function startOtpCooldown(seconds) {
  clearOtpCooldown();
  const sendBtn = document.getElementById("tr-otp-send-btn");
  if (!sendBtn) return;
  let remaining = Math.max(1, Math.round(seconds || 45));
  sendBtn.disabled = true;
  sendBtn.textContent = `Tekrar gönder (${remaining}s)`;
  otpCooldownInterval = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      clearOtpCooldown();
      sendBtn.disabled = false;
      sendBtn.textContent = "Yeni Kod Gönder";
    } else {
      sendBtn.textContent = `Tekrar gönder (${remaining}s)`;
    }
  }, 1000);
}

function resetTrackingStepperLabels() {
  const stepper = document.getElementById("tr-stepper");
  if (!stepper) return;
  const defaults = { 1: "Alındı", 2: "Aktarmada", 3: "Dağıtımda", 4: "Teslim Edildi" };
  stepper.querySelectorAll(".step-item").forEach((item) => {
    const stepNo = Number(item.getAttribute("data-step"));
    item.classList.remove("hidden", "is-done", "is-current");
    const txt = item.querySelector(".step-text");
    if (txt && defaults[stepNo]) txt.textContent = defaults[stepNo];
  });
}

function resetTrackingResultCard() {
  clearOtpCooldown();
  const resultCard = document.getElementById("track-result-card");
  if (resultCard) resultCard.classList.add("hidden");

  const clearText = (id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = "";
  };

  clearText("tr-code");
  clearText("tr-parties");
  clearText("tr-route");
  clearText("tr-vehicle");
  clearText("tr-eta");
  clearText("tr-pending-badge");
  clearText("tr-pending-text");
  clearText("tr-rejected-text");
  clearText("tr-ai-warning-text");
  clearText("tr-otp-status");

  const vehicleLabelEl = document.getElementById("tr-vehicle-label");
  if (vehicleLabelEl) vehicleLabelEl.textContent = "Atanan Araç";

  const statusBadge = document.getElementById("tr-status-badge");
  if (statusBadge) {
    statusBadge.textContent = "";
    statusBadge.className = "badge";
  }

  const pendingNoticeEl = document.getElementById("tr-pending-notice");
  if (pendingNoticeEl) {
    pendingNoticeEl.classList.remove("is-info");
    pendingNoticeEl.classList.add("hidden");
  }
  document.getElementById("tr-rejected-notice")?.classList.add("hidden");
  document.getElementById("tr-otp-gate")?.classList.add("hidden");
  document.getElementById("tr-otp-form")?.classList.add("hidden");
  const otpInput = document.getElementById("tr-otp-input");
  if (otpInput) otpInput.value = "";
  const sendBtn = document.getElementById("tr-otp-send-btn");
  if (sendBtn) {
    sendBtn.disabled = false;
    sendBtn.textContent = "Doğrulama Kodu Gönder";
  }

  const aiWarnBox = document.getElementById("tr-ai-warning");
  if (aiWarnBox) {
    aiWarnBox.classList.remove("is-critical");
    aiWarnBox.classList.add("hidden");
  }

  resetTrackingStepperLabels();

  document.getElementById("tr-meta-grid")?.classList.remove("hidden");
  document.getElementById("tr-timeline-heading")?.classList.remove("hidden");
  const timeline = document.getElementById("tr-timeline");
  if (timeline) {
    timeline.classList.remove("hidden");
    timeline.innerHTML = "";
  }
}

function renderTrackingPayload(shipment) {
  const resultCard = document.getElementById("track-result-card");
  if (!resultCard || !shipment) return;

  activeTrackingCode = shipment.trackingCode || activeTrackingCode;

  const isAirCargo = Boolean(shipment.airCargoDestinationCode) || Boolean(shipment.isAirCargo);
  const airCode = String(shipment.airCargoDestinationCode || "").trim().toUpperCase();
  const airCity = isAirCargo ? formatAirCity(airCode) : "";
  const isDirectIst = airCode === "IST";
  const isAdbHanded = Boolean(shipment.isAirportHandedOver);
  const isHighSecurity = Boolean(shipment.isHighSecurity);
  const isOtpLocked = Boolean(shipment.requiresOtpVerification);
  const isRejected = Boolean(shipment.isRejected) ||
    (shipment.status === "Cancelled" && shipment.submissionSource === "ManualRejected");

  document.getElementById("tr-code").textContent = shipment.trackingCode;
  const statusBadge = document.getElementById("tr-status-badge");
  if (isRejected) {
    statusBadge.textContent = "Onaylanmadı";
  } else if (isAirCargo && isAdbHanded && shipment.status !== "Delivered" && shipment.status !== "Cancelled") {
    statusBadge.textContent = "Çözüm Ortağına Devredildi";
  } else if (isAirCargo && shipment.status === "InTransit" && !isAdbHanded) {
    statusBadge.textContent = "ADB Transferde";
  } else {
    statusBadge.textContent = formatStatus(shipment.status);
  }
  statusBadge.className = "badge";
  if (shipment.status === "Cancelled") {
    statusBadge.classList.add("badge-error");
  } else if (shipment.status === "Delivered" || (isAirCargo && isAdbHanded)) {
    statusBadge.classList.add("badge-success");
  } else if (shipment.status === "PendingApproval") {
    statusBadge.classList.add("badge-warn");
  } else {
    statusBadge.classList.add("badge-dark");
  }

  // Yüksek güvenlikli gönderi OTP doğrulama kapısı
  const otpGate = document.getElementById("tr-otp-gate");
  const otpDesc = document.getElementById("tr-otp-desc");
  const otpSendBtn = document.getElementById("tr-otp-send-btn");
  const otpForm = document.getElementById("tr-otp-form");
  const otpStatus = document.getElementById("tr-otp-status");
  if (otpGate) {
    otpGate.classList.toggle("hidden", !isOtpLocked);
    if (isOtpLocked) {
      if (otpDesc) {
        otpDesc.textContent = shipment.hasRecipientEmail
          ? `Gönderi detaylarını ve hareket geçmişini görmek için alıcı e-postası (${shipment.maskedRecipientEmail}) üzerinden doğrulama yapabilirsiniz.`
          : "Gönderi detayları gizlilik kapsamında sınırlı gösterilmektedir.";
      }
      if (otpSendBtn) otpSendBtn.classList.toggle("hidden", !shipment.hasRecipientEmail);
      if (otpForm && !shipment.hasRecipientEmail) otpForm.classList.add("hidden");
      if (otpSendBtn && !otpSendBtn.dataset.bound) {
        otpSendBtn.dataset.bound = "1";
        otpSendBtn.addEventListener("click", async () => {
          if (!activeTrackingCode) return;
          otpSendBtn.disabled = true;
          otpSendBtn.textContent = "Gönderiliyor...";
          if (otpStatus) otpStatus.textContent = "";
          try {
            const res = await apiFetch(`/api/shipments/track/${encodeURIComponent(activeTrackingCode)}/request-otp`, { method: "POST" });
            otpForm?.classList.remove("hidden");
            if (otpStatus) otpStatus.textContent = res.message || "Doğrulama kodu e-postanıza gönderildi.";
            startOtpCooldown(res.cooldownSeconds || 45);
            document.getElementById("tr-otp-input")?.focus();
          } catch (err) {
            if (otpStatus) otpStatus.textContent = err.message || "Kod gönderilemedi.";
            const waitSec = err?.payload?.cooldownRemaining;
            if (waitSec) startOtpCooldown(waitSec);
            else {
              otpSendBtn.disabled = false;
              otpSendBtn.textContent = "Doğrulama Kodu Gönder";
            }
          }
        });
      }
      if (otpForm && !otpForm.dataset.bound) {
        otpForm.dataset.bound = "1";
        otpForm.addEventListener("submit", async (ev) => {
          ev.preventDefault();
          const code = (document.getElementById("tr-otp-input")?.value || "").trim();
          if (!/^\d{6}$/.test(code)) {
            if (otpStatus) otpStatus.textContent = "Lütfen 6 haneli kodu girin.";
            return;
          }
          const verifyBtn = document.getElementById("tr-otp-verify-btn");
          if (verifyBtn) {
            verifyBtn.disabled = true;
            verifyBtn.textContent = "Doğrulanıyor...";
          }
          try {
            const unlocked = await apiFetch(`/api/shipments/track/${encodeURIComponent(activeTrackingCode)}/verify-otp`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ otp: code })
            });
            clearOtpCooldown();
            renderTrackingPayload(unlocked);
            showToast("Doğrulama tamamlandı. Güvenli takip detayları açıldı.", "success");
          } catch (err) {
            if (otpStatus) otpStatus.textContent = err.message || "Kod doğrulanamadı.";
          } finally {
            if (verifyBtn) {
              verifyBtn.disabled = false;
              verifyBtn.textContent = "Doğrula";
            }
          }
        });
      }
    }
  }

  const pendingNotice = document.getElementById("tr-pending-notice");
  const pendingBadgeEl = document.getElementById("tr-pending-badge");
  const pendingTextEl = document.getElementById("tr-pending-text");
  const isPendingApproval = shipment.status === "PendingApproval";
  const isAwaitingBranchDropoff = !isPendingApproval && shipment.status === "Received" && shipment.isDoorPickup === false && shipment.isPickedUp === false;
  const isAwaitingDoorPickup = !isPendingApproval && shipment.status === "Received" && shipment.isDoorPickup === true && shipment.isPickedUp === false;
  const isBranchHold = Number(shipment.deliveryAttemptCount || 0) >= 2 && shipment.status === "InTransit" && !isAdbHanded;
  const isAirTransferEnRoute = !isPendingApproval && !isAdbHanded && isAirCargo && shipment.status === "InTransit" && !isBranchHold;

  const showNotice = isPendingApproval || isAwaitingBranchDropoff || isAwaitingDoorPickup || isBranchHold || isAdbHanded || isAirTransferEnRoute;
  const isInfoNotice = isAwaitingBranchDropoff || isAwaitingDoorPickup || isAdbHanded || isAirTransferEnRoute;
  pendingNotice?.classList.toggle("hidden", !showNotice);
  pendingNotice?.classList.toggle("is-info", showNotice && isInfoNotice);
  if (!showNotice) {
    if (pendingBadgeEl) pendingBadgeEl.textContent = "";
    if (pendingTextEl) pendingTextEl.textContent = "";
  } else if (isPendingApproval) {
    const isBranchCheck = shipment.submissionSource === "AiBranchApproval";
    if (pendingBadgeEl) {
      pendingBadgeEl.textContent = isBranchCheck ? "Şube / Mevzuat Kontrolü" : "Operasyon Onayı Bekliyor";
    }
    if (pendingTextEl) {
      pendingTextEl.textContent = isBranchCheck
        ? "Ön kayıt takip kodunuz oluşturulmuştur. Bu gönderi yalnızca gerekli ruhsat/kimlik belgeleri ile Velo35 şubesinden fiziki kontrol sonrası kabul edilebilir. Teslimat PIN kodu gönderiniz dağıtıma çıktığında alıcının e-posta adresine iletilecektir."
        : "Ön gönderi talebiniz alındı. Operasyon ekibimiz adres ve paket bilgilerini teyit ettikten sonra gönderiniz merkez şube kabulüne ve dağıtım sırasına alınacaktır.";
    }
  } else if (isAwaitingBranchDropoff) {
    if (pendingBadgeEl) pendingBadgeEl.textContent = "Şubeye Teslim Bekleniyor";
    if (pendingTextEl) pendingTextEl.textContent = "Ön kaydınız hazır. Paketinizi takip kodu veya barkod ile Konak Merkez Şubesine teslim ettiğinizde tartım onayı yapılıp dağıtım/aktarma havuzuna alınacaktır.";
  } else if (isAwaitingDoorPickup) {
    if (pendingBadgeEl) pendingBadgeEl.textContent = "Kurye Alımı Bekleniyor";
    if (pendingTextEl) pendingTextEl.textContent = "Gönderi kaydınız oluşturuldu. Kuryemiz paketi belirttiğiniz adresten teslim aldığında dağıtım/aktarma havuzuna alınacak ve bilgilendirileceksiniz.";
  } else if (isBranchHold) {
    if (pendingBadgeEl) pendingBadgeEl.textContent = "Şubeden Teslim Bekliyor (2/2)";
    if (pendingTextEl) pendingTextEl.textContent = "İki dağıtım denemesinde teslimat gerçekleştirilemedi. Gönderinizi e-postanıza iletilen 4 haneli teslimat PIN koduyla Konak Merkez Şubesinden elden teslim alabilirsiniz.";
  } else if (isAdbHanded) {
    const flightDesc = isDirectIst
      ? "İstanbul direkt uçuşu"
      : `İstanbul Hub aktarmalı ${airCity} uçuşu`;
    if (pendingBadgeEl) pendingBadgeEl.textContent = "Çözüm Ortağına Devredildi";
    if (pendingTextEl) pendingTextEl.textContent = `Gönderiniz ADB Havalimanı Kargo Terminali'nde hava kargo çözüm ortağımıza devredildi (${flightDesc}). ${airCity} varış noktasında teslim alındığında e-posta ile bilgilendirileceksiniz.`;
  } else if (isAirTransferEnRoute) {
    const flightDesc = isDirectIst
      ? "İstanbul direkt uçuşu"
      : `İstanbul Hub aktarmalı ${airCity} uçuşu`;
    if (pendingBadgeEl) pendingBadgeEl.textContent = "ADB Havalimanına Transferde";
    if (pendingTextEl) pendingTextEl.textContent = `Gönderiniz Velo35 transfer aracıyla ADB Havalimanı Kargo Terminaline sevk edilmektedir. Terminalde çözüm ortağımıza devredildiğinde (${flightDesc}) bilgilendirileceksiniz.`;
  }

  const rejectedNotice = document.getElementById("tr-rejected-notice");
  const rejectedTextEl = document.getElementById("tr-rejected-text");
  if (rejectedNotice) {
    rejectedNotice.classList.toggle("hidden", !isRejected);
    if (isRejected && rejectedTextEl) {
      rejectedTextEl.textContent = shipment.rejectionNote ||
        "Ön gönderi talebiniz onaylanamadı. Detaylı bilgi için şubemizle iletişime geçebilirsiniz.";
    } else if (rejectedTextEl) {
      rejectedTextEl.textContent = "";
    }
  }

  // Durum çubuğu: Hava kargoda 3 adımlı Çözüm Ortağı akışı, İzmir içinde 4 adımlı akış
  const stepper = document.getElementById("tr-stepper");
  resetTrackingStepperLabels();
  if (shipment.status === "Cancelled") {
    stepper.classList.add("hidden");
  } else {
    stepper.classList.remove("hidden");
    let currentStep = shipment.status === "PendingApproval" ? 0 : (Number(shipment.statusCode) || 1);

    if (isAirCargo) {
      const airLabels = { 1: "Alındı", 2: "ADB Transferde", 3: "Çözüm Ortağına Devredildi", 4: "Varışta Teslim" };
      stepper.querySelectorAll(".step-item").forEach((item) => {
        const stepNo = Number(item.getAttribute("data-step"));
        const txt = item.querySelector(".step-text");
        if (txt && airLabels[stepNo]) txt.textContent = airLabels[stepNo];
        if (stepNo === 4 && shipment.status !== "Delivered") item.classList.add("hidden");
      });
      if (shipment.status === "PendingApproval") currentStep = 0;
      else if (shipment.status === "Received") currentStep = 1;
      else if (shipment.status === "Delivered") currentStep = 4;
      else if (isAdbHanded) currentStep = 3;
      else currentStep = 2;
    }

    stepper.querySelectorAll(".step-item").forEach((item) => {
      const stepNo = Number(item.getAttribute("data-step"));
      item.classList.remove("is-done", "is-current");
      if (currentStep > 0 && stepNo < currentStep) item.classList.add("is-done");
      if (currentStep > 0 && stepNo === currentStep) {
        item.classList.add("is-current");
        if (isAirCargo && isAdbHanded && stepNo === 3) item.classList.add("is-done");
      }
    });
  }

  // Özet bilgiler (OTP kilitliyse gizle)
  const metaGridEl = document.getElementById("tr-meta-grid");
  metaGridEl?.classList.toggle("hidden", isOtpLocked);
  document.getElementById("tr-parties").textContent = `${shipment.senderName} → ${shipment.recipientName}`;
  const destinationText = isOtpLocked
    ? (isAirCargo ? `Hava Kargo → ${airCity}` : "Doğrulama sonrası görünür")
    : (isAirCargo
      ? `Hava Kargo → ${airCity}`
      : `${formatDistrictDisplay(shipment.district, shipment.districtId)} (${formatCorridor(shipment.corridor)})`);
  document.getElementById("tr-route").textContent = destinationText;

  const vehicleLabelEl = document.getElementById("tr-vehicle-label");
  if (vehicleLabelEl) {
    vehicleLabelEl.textContent = isHighSecurity ? "Taşıma Bilgisi" : (isAirCargo ? "Taşıma Aşaması" : "Atanan Araç");
  }
  document.getElementById("tr-vehicle").textContent = shipment.vehicleStatusLabel ||
    (shipment.status === "Cancelled" ? "—" : (shipment.assignedVehicle || "Atama bekleniyor"));

  document.getElementById("tr-eta").textContent = (shipment.status === "Cancelled" || isOtpLocked)
    ? (isOtpLocked ? "Doğrulama gerekir" : "—")
    : formatDate(shipment.estimatedDeliveryAt);

  // Müşteri bilgilendirmesi varsa önem derecesine göre göster
  const aiWarnBox = document.getElementById("tr-ai-warning");
  const aiWarnPrefix = document.getElementById("tr-ai-warning-prefix");
  const aiWarnText = document.getElementById("tr-ai-warning-text");
  if (shipment.aiCustomerWarning) {
    const isCritical = isCriticalCustomerWarning(shipment);
    if (aiWarnPrefix) {
      aiWarnPrefix.innerHTML = `<span class="warn-dot" aria-hidden="true"></span>${isCritical ? "Önemli Bilgi:" : "Bilgilendirme:"}`;
    }
    if (aiWarnText) aiWarnText.textContent = shipment.aiCustomerWarning;
    aiWarnBox.classList.toggle("is-critical", isCritical);
    aiWarnBox.classList.remove("hidden");
  } else {
    if (aiWarnText) aiWarnText.textContent = "";
    aiWarnBox.classList.remove("is-critical");
    aiWarnBox.classList.add("hidden");
  }

  // Kronolojik hareket geçmişi (OTP kilitliyse gizle)
  const timelineHeading = document.getElementById("tr-timeline-heading");
  const timeline = document.getElementById("tr-timeline");
  timeline.innerHTML = "";
  if (isOtpLocked) {
    timelineHeading?.classList.add("hidden");
    timeline.classList.add("hidden");
  } else {
    timelineHeading?.classList.remove("hidden");
    timeline.classList.remove("hidden");
    const events = Array.isArray(shipment.events) ? shipment.events : [];

    if (events.length === 0) {
      timeline.innerHTML = `<li class="timeline-item"><p class="timeline-desc">Henüz hareket kaydı bulunmuyor.</p></li>`;
    } else {
      events.forEach((ev) => {
        const li = document.createElement("li");
        li.className = "timeline-item";
        const badgeLabel = (isAirCargo && isAdbHanded && ev.status === "InTransit" && /havaliman|terminal|uçuş/i.test(ev.description || ""))
          ? "Çözüm Ortağına Devredildi"
          : formatStatus(ev.status);
        li.innerHTML = `
          <div class="timeline-head">
            <span class="badge">${escapeHtml(badgeLabel)}</span>
            <span class="timeline-time">${escapeHtml(formatDate(ev.timestamp))}</span>
          </div>
          <p class="timeline-desc">${escapeHtml(ev.description)}</p>
        `;
        timeline.appendChild(li);
      });
    }
  }

  resultCard.classList.remove("hidden");
  resultCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// Takip kodunu API'den sorgular ve sonuç kartını doldurur (Son gönderiler listesi de bunu çağırır)
async function fetchAndRenderTracking(trackingCode, btnElement = null) {
  const reqSeq = ++activeTrackingRequestSeq;
  const originalText = btnElement ? btnElement.innerHTML : null;

  resetTrackingResultCard();

  if (btnElement) {
    btnElement.disabled = true;
    btnElement.textContent = "Sorgulanıyor...";
  }

  try {
    const shipment = await apiFetch(`/api/shipments/track/${encodeURIComponent(trackingCode)}`);
    if (reqSeq !== activeTrackingRequestSeq) return;

    if (shipment && shipment.trackingCode && !shipment.requiresOtpVerification && shipment.fee != null) {
      try {
        const parsed = JSON.parse(localStorage.getItem(RECENT_SHIPMENTS_KEY) || "[]");
        if (Array.isArray(parsed)) {
          const idx = parsed.findIndex((i) => i && i.trackingCode === shipment.trackingCode);
          if (idx >= 0) {
            parsed[idx] = { ...parsed[idx], fee: shipment.fee };
            localStorage.setItem(RECENT_SHIPMENTS_KEY, JSON.stringify(parsed));
            renderRecentShipments();
          }
        }
      } catch {}
    }

    renderTrackingPayload(shipment);
  } catch (err) {
    if (reqSeq !== activeTrackingRequestSeq) return;
    if (err?.status === 404) {
      try {
        const parsed = JSON.parse(localStorage.getItem(RECENT_SHIPMENTS_KEY) || "[]");
        if (Array.isArray(parsed)) {
          const upper = String(trackingCode || "").trim().toUpperCase();
          const filtered = parsed.filter((i) => i && String(i.trackingCode || "").toUpperCase() !== upper);
          if (filtered.length !== parsed.length) {
            localStorage.setItem(RECENT_SHIPMENTS_KEY, JSON.stringify(filtered));
            renderRecentShipments();
          }
        }
      } catch {}
    }
    showToast(err.message, "error");
  } finally {
    if (btnElement && originalText !== null && reqSeq === activeTrackingRequestSeq) {
      btnElement.disabled = false;
      btnElement.innerHTML = originalText;
    }
  }
}

/* --------------------------------------------------------------------------
   6. VELO AI HIZLI GÖNDERİ (METİN + GÖRSEL + SES KAYDI) & TERMAL ETİKET
   -------------------------------------------------------------------------- */
const MAX_AI_IMAGES = 3;
const MAX_AI_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_AI_AUDIO_BYTES = 15 * 1024 * 1024;
const MAX_RECORDING_SECONDS = 120;

const ALLOWED_IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif"]);
const ALLOWED_AUDIO_EXTS = new Set([".webm", ".ogg", ".oga", ".opus", ".m4a", ".mp4", ".mp3", ".wav", ".aac", ".flac"]);

function formatFileSize(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getFileExtension(name) {
  const dot = (name || "").lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}

function isSupportedImageFile(file) {
  return (file.type && file.type.startsWith("image/")) || ALLOWED_IMAGE_EXTS.has(getFileExtension(file.name));
}

function isSupportedAudioFile(file) {
  return (file.type && file.type.startsWith("audio/")) || ALLOWED_AUDIO_EXTS.has(getFileExtension(file.name));
}

function pickSupportedRecorderMime() {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/ogg",
    "audio/mp4"
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

function extensionForAudioMime(mime) {
  const base = (mime || "").split(";")[0].trim().toLowerCase();
  if (base === "audio/ogg") return "ogg";
  if (base === "audio/mp4") return "m4a";
  if (base === "audio/mpeg") return "mp3";
  if (base === "audio/wav") return "wav";
  return "webm";
}

function formatDuration(totalSeconds) {
  const mins = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
  const secs = String(totalSeconds % 60).padStart(2, "0");
  return `${mins}:${secs}`;
}

function initAiShipment() {
  const form = document.getElementById("ai-shipment-form");
  const composerBox = document.getElementById("ai-composer-box");
  const textarea = document.getElementById("ai-prompt-input");
  const errorEl = document.getElementById("ai-prompt-error");
  const submitBtn = document.getElementById("ai-submit-btn");
  const sampleIzmirBtn = document.getElementById("sample-izmir-btn");
  const sampleAirBtn = document.getElementById("sample-air-btn");
  const printBtn = document.getElementById("print-label-btn");

  const imageUploadBtn = document.getElementById("image-upload-btn");
  const imageInput = document.getElementById("ai-image-input");
  const imagePreviews = document.getElementById("ai-image-previews");
  const audioUploadBtn = document.getElementById("audio-upload-btn");
  const audioInput = document.getElementById("ai-audio-input");
  const audioPreview = document.getElementById("ai-audio-preview");
  const audioNameEl = document.getElementById("ai-audio-name");
  const audioSizeEl = document.getElementById("ai-audio-size");
  const audioPlayer = document.getElementById("ai-audio-player");
  const audioRemoveBtn = document.getElementById("ai-audio-remove-btn");
  const mediaHintEl = document.getElementById("ai-media-hint");
  const summaryBox = document.getElementById("ai-detected-summary");
  const summaryText = document.getElementById("ai-detected-summary-text");
  const missingCard = document.getElementById("ai-missing-card");
  const missingEyebrow = document.getElementById("ai-missing-eyebrow");
  const missingTitle = document.getElementById("ai-missing-title");
  const missingDesc = document.getElementById("ai-missing-desc");
  const missingChips = document.getElementById("ai-missing-chips");
  const missingDetected = document.getElementById("ai-missing-detected");
  const missingCloseBtn = document.getElementById("ai-missing-close-btn");
  const shippingLabelEl = document.getElementById("shipping-label");

  const LABEL_DEFAULTS = {
    sender: "Örnek Gönderici",
    senderPhone: "—",
    receiver: "Örnek Alıcı",
    receiverPhone: "—",
    receiverEmail: "—",
    district: "Konak",
    corridor: "Merkez",
    address: "Yeni bir gönderi oluşturduğunda adres burada görünür.",
    specs: "Koli · 1 kg · 1 desi"
  };

  const FIELD_SNIPPETS = {
    senderName: "gönderici: ",
    senderPhone: "gönderici tel: ",
    recipientName: "alıcı: ",
    recipientPhone: "alıcı tel: ",
    recipientEmail: "alıcı mail: ",
    district: "ilçe: ",
    corridor: "ilçe: ",
    streetAddress: "adres: ",
    contentDescription: "içerik: "
  };

  if (!form || !textarea) return;

  // Ekli medya durumu
  let selectedImages = []; // { file: File, url: string }
  let selectedAudio = null; // { file: File, url: string } | null
  let isTranscribing = false;

  function appendSnippetToPrompt(snippet) {
    const current = textarea.value.trim();
    const separator = !current ? "" : /[,.\n;:]$/.test(current) ? " " : ", ";
    textarea.value = `${current}${separator}${snippet}`;
    if (isStackedLabelLayout()) {
      textarea.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }

  function clearLabelMissingState(restoreDefaults = false) {
    shippingLabelEl?.classList.remove("has-missing");
    shippingLabelEl?.querySelectorAll(".label-field-slot").forEach((slot) => {
      slot.classList.remove("is-missing", "is-detected");
      slot.removeAttribute("title");
    });

    if (restoreDefaults) {
      if (hasCompletedLabel && lastCompletedLabelData) {
        updateShippingLabel(lastCompletedLabelData);
      } else {
        document.getElementById("lbl-tracking").textContent = "VL-00000";
        document.getElementById("lbl-eta").textContent = "—";
        document.getElementById("lbl-price").textContent = "— ₺";
        document.getElementById("lbl-sender").textContent = LABEL_DEFAULTS.sender;
        document.getElementById("lbl-sender-phone").textContent = LABEL_DEFAULTS.senderPhone;
        document.getElementById("lbl-receiver").textContent = LABEL_DEFAULTS.receiver;
        document.getElementById("lbl-receiver-phone").textContent = LABEL_DEFAULTS.receiverPhone;
        const receiverEmailEl = document.getElementById("lbl-receiver-email");
        if (receiverEmailEl) receiverEmailEl.textContent = LABEL_DEFAULTS.receiverEmail;
        document.getElementById("lbl-district").textContent = LABEL_DEFAULTS.district;
        document.getElementById("lbl-corridor").textContent = LABEL_DEFAULTS.corridor;
        document.getElementById("lbl-address").textContent = LABEL_DEFAULTS.address;
        document.getElementById("lbl-specs").textContent = LABEL_DEFAULTS.specs;
      }
    }
  }

  function highlightLabelMissingFields(missingFields, detected) {
    if (!shippingLabelEl) return;
    clearLabelMissingState(false);

    const missingKeys = new Set((missingFields || []).map((f) => f.key).filter(Boolean));
    if (missingKeys.size === 0) return;

    shippingLabelEl.classList.add("has-missing");
    document.getElementById("lbl-tracking").textContent = "VL-00000";
    document.getElementById("lbl-eta").textContent = "—";
    document.getElementById("lbl-price").textContent = "— ₺";
    document.getElementById("lbl-pending-banner")?.classList.add("hidden");
    const mw = document.getElementById("lbl-ai-warn");
    if (mw) { mw.innerHTML = ""; mw.classList.remove("is-critical"); mw.classList.add("hidden"); }
    const d = detected || {};

    const applySlot = (key, valueElId, detectedText, missingText) => {
      const slot = shippingLabelEl.querySelector(`[data-label-field="${key}"]`);
      const valEl = document.getElementById(valueElId);
      if (!slot || !valEl) return;
      if (missingKeys.has(key) || (key === "corridor" && missingKeys.has("district"))) {
        slot.classList.add("is-missing");
        slot.setAttribute("title", "Tıklayıp talimat kutusuna ekle");
        valEl.textContent = missingText;
      } else if (detectedText) {
        slot.classList.add("is-detected");
        valEl.textContent = detectedText;
      }
    };

    const districtText = d.district
      ? (d.airCargoDestinationCode
        ? `Hava Kargo → ${formatAirCity(d.airCargoDestinationCode)}`
        : formatDistrictDisplay(d.district))
      : null;
    const corridorText = d.corridor ? formatCorridor(d.corridor) : null;
    const specsText = d.contentDescription
      ? `${d.contentDescription}${d.weightKg ? ` · ${d.weightKg} kg` : ""}`
      : null;

    applySlot("senderName", "lbl-sender", d.senderName, "Eksik · Ad Soyad");
    applySlot("senderPhone", "lbl-sender-phone", d.senderPhone, "Eksik · Telefon");
    applySlot("recipientName", "lbl-receiver", d.recipientName, "Eksik · Ad Soyad");
    applySlot("recipientPhone", "lbl-receiver-phone", d.recipientPhone, "Eksik · Telefon");
    applySlot("recipientEmail", "lbl-receiver-email", d.recipientEmail, "Eksik · Alıcı E-postası (PIN için)");
    applySlot("district", "lbl-district", districtText, "Eksik · İlçe / Şehir");
    applySlot("corridor", "lbl-corridor", corridorText, "Bekleniyor");
    applySlot("streetAddress", "lbl-address", d.streetAddress, "Eksik · Mahalle, cadde/sokak ve bina no");
    applySlot("contentDescription", "lbl-specs", specsText, "Eksik · Somut ürün içeriği");
  }

  // Etikette kırmızı yanıp sönen herhangi bir alana tıklanınca talimat kutusuna ilgili şablonu ekle
  shippingLabelEl?.querySelectorAll(".label-field-slot").forEach((slot) => {
    slot.addEventListener("click", () => {
      if (!slot.classList.contains("is-missing")) return;
      const key = slot.getAttribute("data-label-field");
      const snippet = FIELD_SNIPPETS[key];
      if (snippet) {
        appendSnippetToPrompt(snippet);
      }
    });
  });

  const fallbackManualRow = document.getElementById("ai-fallback-manual-row");
  const fallbackHintEl = document.getElementById("ai-fallback-hint");
  const aiRetryBtn = document.getElementById("ai-retry-btn");
  const aiSwitchManualBtnRef = document.getElementById("ai-switch-manual-btn");
  const waitBarEl = document.getElementById("ai-wait-bar");
  const waitTextEl = document.getElementById("ai-wait-text");
  const waitTimerEl = document.getElementById("ai-wait-timer");
  const waitProgressFill = document.getElementById("ai-wait-progress-fill");
  const waitManualBtn = document.getElementById("ai-wait-manual-btn");

  function hideMissingCard(restoreLabel = false) {
    composerBox?.classList.remove("is-needs-info");
    if (restoreLabel) clearLabelMissingState(true);
    fallbackManualRow?.classList.add("hidden");
    if (!missingCard) return;
    missingCard.classList.remove("is-open", "is-error");
    missingCard.setAttribute("aria-hidden", "true");
  }

  function showInlineNotice(message, isError = false, options = {}) {
    if (!missingCard || !missingChips) return;
    const {
      eyebrow = isError ? "Bağlantı / Analiz Uyarısı" : "Velo AI Asistan",
      desc = isError
        ? "Girdiğiniz metin ve ekli dosyalar korundu. Birkaç saniye sonra tekrar deneyebilir veya aşağıdaki manuel gönderi formuyla devam edebilirsiniz."
        : "",
      showManualFallback = isError,
      fallbackHint = "Gönderi oluşturmakta sorun mu yaşıyorsunuz?",
      manualBtnText = "Manuel formu dene →",
      showRetry = false
    } = options;
    clearLabelMissingState(false);
    missingCard.classList.toggle("is-error", isError);
    if (missingEyebrow) missingEyebrow.textContent = eyebrow;
    if (missingTitle) missingTitle.textContent = message;
    if (missingDesc) {
      missingDesc.textContent = desc;
      missingDesc.classList.toggle("hidden", !desc);
    }
    if (fallbackHintEl) fallbackHintEl.textContent = fallbackHint;
    if (aiSwitchManualBtnRef) aiSwitchManualBtnRef.textContent = manualBtnText;
    aiRetryBtn?.classList.toggle("hidden", !showRetry);
    missingChips.innerHTML = "";
    missingChips.classList.add("hidden");
    missingDetected?.classList.add("hidden");
    fallbackManualRow?.classList.toggle("hidden", !showManualFallback);
    missingCard.classList.add("is-open");
    missingCard.setAttribute("aria-hidden", "false");
    if (isError && isStackedLabelLayout()) {
      missingCard.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  function showMissingCard(payload, showManualFallback = true, keepLabelInView = false) {
    if (!missingCard || !missingChips) return;

    missingCard.classList.remove("is-error");
    if (fallbackHintEl) fallbackHintEl.textContent = "Gönderi oluşturmakta sorun mu yaşıyorsunuz?";
    if (aiSwitchManualBtnRef) aiSwitchManualBtnRef.textContent = "Manuel formu dene →";
    aiRetryBtn?.classList.add("hidden");
    fallbackManualRow?.classList.toggle("hidden", !showManualFallback);
    if (missingEyebrow) missingEyebrow.textContent = "Velo AI Asistan";
    if (missingTitle) {
      missingTitle.textContent = payload?.message || "Gönderinizi hazırlayabilmemiz için birkaç bilgiyi daha paylaşabilir misiniz?";
    }
    if (missingDesc) {
      missingDesc.textContent = "Eksik alanları sağdaki etikette işaretledik. Aşağıdaki başlıklardan veya etikette yanıp sönen alanlardan birine tıklayarak hemen ekleyebilirsiniz.";
      missingDesc.classList.remove("hidden");
    }

    missingChips.innerHTML = "";
    missingChips.classList.remove("hidden");
    const fields = Array.isArray(payload?.missingFields) ? payload.missingFields : [];
    fields.forEach((field, index) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "ai-missing-chip";
      chip.style.setProperty("--delay", `${75 + index * 65}ms`);
      chip.innerHTML = `
        <span class="ai-missing-chip-plus" aria-hidden="true">+</span>
        <span class="ai-missing-chip-label">${escapeHtml(field.label)}</span>
        <span class="ai-missing-chip-hint">${escapeHtml(field.hint || "")}</span>
      `;
      chip.addEventListener("click", () => {
        const snippet = field.snippet || FIELD_SNIPPETS[field.key] || `${field.label.toLowerCase("tr-TR")}: `;
        appendSnippetToPrompt(snippet);
        chip.classList.add("is-inserted");
      });
      missingChips.appendChild(chip);
    });

    if (missingDetected) {
      const d = payload?.detected || {};
      const found = [];
      if (d.senderName) found.push({ label: "Gönderici", value: d.senderName });
      if (d.senderPhone) found.push({ label: "Gönderici Tel", value: d.senderPhone });
      if (d.recipientName) found.push({ label: "Alıcı", value: d.recipientName });
      if (d.recipientPhone) found.push({ label: "Alıcı Tel", value: d.recipientPhone });
      if (d.recipientEmail) found.push({ label: "Alıcı E-posta", value: d.recipientEmail });
      if (d.district) {
        const dest = d.airCargoDestinationCode
          ? `Hava Kargo → ${formatAirCity(d.airCargoDestinationCode)}`
          : formatDistrictDisplay(d.district);
        found.push({ label: "Varış", value: dest });
      }
      if (d.streetAddress) found.push({ label: "Adres", value: d.streetAddress });
      if (d.contentDescription) found.push({ label: "İçerik", value: d.contentDescription });

      if (found.length > 0) {
        missingDetected.innerHTML = found
          .map((item) => `<span class="ai-missing-detected-item">✓ ${escapeHtml(item.label)}: <strong>${escapeHtml(item.value)}</strong></span>`)
          .join("");
        missingDetected.classList.remove("hidden");
      } else {
        missingDetected.innerHTML = "";
        missingDetected.classList.add("hidden");
      }
    }

    // Sağdaki termal gönderi etiketinde eksik alanları kırmızı yanıp söner hale getir
    highlightLabelMissingFields(fields, payload?.detected);

    // Tekrarlı eksik gönderimde yumuşak nefes efektini temizce baştan oynat
    composerBox?.classList.remove("is-needs-info");
    void composerBox?.offsetWidth;
    composerBox?.classList.add("is-needs-info");

    missingCard.classList.add("is-open");
    missingCard.setAttribute("aria-hidden", "false");
    if (!keepLabelInView || !isStackedLabelLayout()) {
      missingCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  missingCloseBtn?.addEventListener("click", () => hideMissingCard(true));

  function clearValidation() {
    errorEl.textContent = "";
    composerBox?.classList.remove("is-invalid");
    composerBox?.classList.remove("is-needs-info");
  }

  function setValidationError(message) {
    errorEl.textContent = message;
    composerBox?.classList.add("is-invalid");
  }

  function updateMediaHint() {
    if (!mediaHintEl) return;
    const parts = [];
    if (selectedImages.length > 0) parts.push(`${selectedImages.length}/${MAX_AI_IMAGES} görsel`);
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

      const thumb = document.createElement("img");
      thumb.className = "ai-image-thumb";
      thumb.src = item.url;
      thumb.alt = item.file.name;

      const info = document.createElement("div");
      info.className = "ai-image-info";

      const name = document.createElement("span");
      name.className = "ai-image-name";
      name.textContent = item.file.name;
      name.title = item.file.name;

      const size = document.createElement("span");
      size.className = "ai-image-size mono";
      size.textContent = formatFileSize(item.file.size);

      info.appendChild(name);
      info.appendChild(size);

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "ai-media-remove";
      removeBtn.setAttribute("aria-label", `${item.file.name} görselini kaldır`);
      removeBtn.textContent = "×";
      removeBtn.addEventListener("click", () => {
        URL.revokeObjectURL(item.url);
        selectedImages.splice(index, 1);
        renderImages();
      });

      chip.appendChild(thumb);
      chip.appendChild(info);
      chip.appendChild(removeBtn);
      imagePreviews.appendChild(chip);
    });

    imagePreviews.classList.remove("hidden");
    updateMediaHint();
  }

  function addImages(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    let added = 0;
    for (const file of files) {
      if (selectedImages.length >= MAX_AI_IMAGES) {
        showToast(`En fazla ${MAX_AI_IMAGES} görsel ekleyebilirsiniz.`, "error");
        break;
      }
      if (!isSupportedImageFile(file)) {
        showToast(`Desteklenmeyen görsel biçimi: ${file.name}`, "error");
        continue;
      }
      if (file.size === 0) {
        showToast(`Boş dosya eklenemedi: ${file.name}`, "error");
        continue;
      }
      if (file.size > MAX_AI_IMAGE_BYTES) {
        showToast(`${file.name} 8 MB sınırını aşıyor.`, "error");
        continue;
      }
      selectedImages.push({ file, url: URL.createObjectURL(file) });
      added++;
    }

    if (added > 0) {
      clearValidation();
      renderImages();
    }
  }

  function setAudioAttachment(file) {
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

    if (!isSupportedAudioFile(file)) {
      showToast(`Desteklenmeyen ses biçimi: ${file.name}`, "error");
      return;
    }
    if (file.size === 0) {
      showToast("Ses dosyası boş.", "error");
      return;
    }
    if (file.size > MAX_AI_AUDIO_BYTES) {
      showToast("Ses dosyası 15 MB sınırını aşıyor.", "error");
      return;
    }

    if (selectedAudio) {
      URL.revokeObjectURL(selectedAudio.url);
    }

    const url = URL.createObjectURL(file);
    selectedAudio = { file, url };
    if (audioNameEl) audioNameEl.textContent = file.name;
    if (audioSizeEl) audioSizeEl.textContent = formatFileSize(file.size);
    if (audioPlayer) audioPlayer.src = url;
    audioPreview?.classList.remove("hidden");
    clearValidation();
    updateMediaHint();
  }

  function clearAllMedia() {
    selectedImages.forEach((item) => URL.revokeObjectURL(item.url));
    selectedImages = [];
    renderImages();
    setAudioAttachment(null);
  }

  textarea.addEventListener("input", clearValidation);

  // Görsel seçici
  if (imageUploadBtn && imageInput) {
    imageUploadBtn.addEventListener("click", () => imageInput.click());
    imageInput.addEventListener("change", () => {
      addImages(imageInput.files);
      imageInput.value = "";
    });
  }

  // Ses dosyası seçici
  if (audioUploadBtn && audioInput) {
    audioUploadBtn.addEventListener("click", () => audioInput.click());
    audioInput.addEventListener("change", () => {
      const file = audioInput.files?.[0];
      if (file) {
        setAudioAttachment(file);
        showToast("Ses dosyası eklendi. Gönderiyi oluşturduğunda analiz edilecek.");
      }
      audioInput.value = "";
    });
  }

  if (audioRemoveBtn) {
    audioRemoveBtn.addEventListener("click", () => setAudioAttachment(null));
  }

  // Sürükle-bırak desteği (görsel ve ses)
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
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
      }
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
      const imgs = files.filter(isSupportedImageFile);
      const audio = files.find(isSupportedAudioFile);
      const bulkFile = files.find((f) => /\.(xlsx|csv|docx)$/i.test(f.name || ""));
      if (imgs.length > 0) addImages(imgs);
      if (audio) {
        setAudioAttachment(audio);
        showToast("Ses dosyası eklendi.");
      }
      if (bulkFile && typeof handleBulkFileDropFn === "function") {
        handleBulkFileDropFn(bulkFile);
        return;
      }
      if (imgs.length === 0 && !audio && files.length > 0) {
        showToast("Görsel, ses veya toplu gönderi (.xlsx/.csv/.docx) dosyası bırakabilirsiniz.", "error");
      }
    });
  }

  // Panodan ekran görüntüsü / görsel yapıştırma (Ctrl+V)
  textarea.addEventListener("paste", (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const pastedImages = items
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter(Boolean);

    if (pastedImages.length > 0) {
      e.preventDefault();
      addImages(pastedImages);
      showToast("Panodaki görsel eklendi.");
    }
  });

  // Örnek taslak doldurma butonları (Hem İzmir içi hem ADB hava kargo)
  if (sampleIzmirBtn) {
    sampleIzmirBtn.addEventListener("click", () => {
      textarea.value = "Ben Mert Aydın (0532 486 71 29), Karşıyaka Bostanlı Cemal Gürsel Caddesi no 42'de oturan Ahmet Yılmaz'a (0544 619 38 52, alıcı mail: velo35lojistik@outlook.com) acil olarak 1 adet laptop göndereceğim. Kırılacak eşya.";
      clearValidation();
      hideMissingCard(true);
      document.getElementById("ai-bulk-panel")?.classList.add("hidden");
      summaryBox?.classList.add("hidden");
      textarea.focus();
    });
  }

  if (sampleAirBtn) {
    sampleAirBtn.addEventListener("click", () => {
      textarea.value = "Ege Medikal A.Ş. (0232 464 82 15) tarafından İstanbul Kadıköy Bağdat Caddesi no 120'deki Dr. Selin Kaya'ya (0533 742 65 18, alıcı mail: velo35lojistik@outlook.com) uçak kargo ile acil 2 kg medikal ilaç paketi gidecek, soğuk zincir lazım.";
      clearValidation();
      hideMissingCard(true);
      document.getElementById("ai-bulk-panel")?.classList.add("hidden");
      summaryBox?.classList.add("hidden");
      textarea.focus();
    });
  }

  // Etiket yazdırma (CSS @media print sayesinde sadece fiş yazdırılır)
  if (printBtn) {
    printBtn.addEventListener("click", () => window.print());
  }

  // Mikrofonla ses kaydı + backend Gemini Türkçe metin çözümleme
  const recorderApi = initVoiceRecorder({
    textarea,
    onTranscript: (spoken) => {
      const existing = textarea.value.trim();
      textarea.value = existing ? `${existing} ${spoken}` : spoken;
      clearValidation();
      textarea.focus();
    },
    onFallbackAttach: (file) => setAudioAttachment(file),
    onBusyChange: (busy) => {
      isTranscribing = busy;
      submitBtn.disabled = busy;
    }
  });

  // Gecikmeli yoğunluk barı & canlı sayaç (yalnızca 6 saniyeyi aşınca açılır)
  const AI_WAIT_BAR_DELAY_SEC = 6;
  let aiWaitInterval = null;
  let activeAiAbortController = null;
  let switchedToManualDuringWait = false;

  function formatWaitElapsed(sec) {
    const mins = String(Math.floor(sec / 60)).padStart(2, "0");
    const secs = String(sec % 60).padStart(2, "0");
    return `${mins}:${secs}`;
  }

  function startAiWaitTimer() {
    stopAiWaitTimer();
    const startedAt = Date.now();
    const maxSec = Math.round(AI_ATTEMPT_TIMEOUT_MS / 1000);

    aiWaitInterval = setInterval(() => {
      const elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
      if (elapsedSec < AI_WAIT_BAR_DELAY_SEC) return;

      if (waitBarEl && !waitBarEl.classList.contains("is-open")) {
        waitBarEl.classList.add("is-open");
        waitBarEl.setAttribute("aria-hidden", "false");
      }

      if (waitTimerEl) {
        waitTimerEl.textContent = formatWaitElapsed(Math.min(elapsedSec, maxSec));
      }

      if (waitProgressFill) {
        const pct = Math.min(100, Math.round((elapsedSec / maxSec) * 100));
        waitProgressFill.style.width = `${pct}%`;
      }

      if (waitTextEl) {
        if (elapsedSec >= 45) {
          waitTextEl.textContent = "Yanıt hâlâ bekleniyor — dilerseniz beklemeden manuel forma geçebilirsiniz.";
        } else if (elapsedSec >= 22) {
          waitTextEl.textContent = "Velo AI yüksek yoğunlukta, üst analiz hattına aktarılıyor...";
        } else {
          waitTextEl.textContent = "Velo AI şu an biraz yoğun, müsait olmasını bekliyoruz...";
        }
      }

      waitManualBtn?.classList.toggle("hidden", elapsedSec < 25);
    }, 250);
  }

  function stopAiWaitTimer() {
    if (aiWaitInterval) {
      clearInterval(aiWaitInterval);
      aiWaitInterval = null;
    }
    if (waitBarEl) {
      waitBarEl.classList.remove("is-open");
      waitBarEl.setAttribute("aria-hidden", "true");
    }
    if (waitProgressFill) waitProgressFill.style.width = "0%";
    waitManualBtn?.classList.add("hidden");
  }

  waitManualBtn?.addEventListener("click", () => {
    switchedToManualDuringWait = true;
    activeAiAbortController?.abort();
    stopAiWaitTimer();
    if (typeof transferAiPromptToManualFn === "function") {
      transferAiPromptToManualFn(textarea.value);
    } else if (typeof switchComposerModeFn === "function") {
      switchComposerModeFn("manual");
    }
  });

  aiRetryBtn?.addEventListener("click", () => {
    form.requestSubmit ? form.requestSubmit() : submitBtn?.click();
  });

  // Gönderi oluşturma isteği -> POST /api/shipments/ai (multipart/form-data)
  form.addEventListener("submit", async (e) => {
    e.preventDefault();

    if (recorderApi.isRecording()) {
      showToast("Lütfen önce devam eden ses kaydını bitirin veya iptal edin.", "error");
      return;
    }

    if (isTranscribing) {
      showToast("Ses kaydı metne çevriliyor, lütfen bekleyin.");
      return;
    }

    if (!validateKvkkConsent("ai-kvkk-consent", "err-ai-kvkk")) return;

    const text = textarea.value.trim();
    const hasMedia = selectedImages.length > 0 || selectedAudio !== null;

    if (!hasMedia && text.length === 0) {
      showMissingCard({
        message: "Gönderinizi hazırlayabilmemiz için gönderici ve alıcının ad-soyad ile telefon numaralarını, teslimat PIN kodunun gönderileceği alıcı e-postasını, varış ilçesini, açık adresi ve paketin içindeki ürünü paylaşır mısınız?",
        missingFields: [
          { key: "senderName", label: "Gönderici ad soyad", hint: "Örn: Mert Aydın", snippet: "gönderici: " },
          { key: "senderPhone", label: "Gönderici telefonu", hint: "Örn: 0532 486 71 29", snippet: "gönderici tel: " },
          { key: "recipientName", label: "Alıcı ad soyad", hint: "Örn: Ahmet Yılmaz", snippet: "alıcı: " },
          { key: "recipientPhone", label: "Alıcı telefonu", hint: "Örn: 0544 619 38 52", snippet: "alıcı tel: " },
          { key: "recipientEmail", label: "Alıcı e-postası", hint: "PIN yalnızca bu adrese gider (Örn: ad.soyad@gmail.com)", snippet: "alıcı mail: " },
          { key: "district", label: "Varış ilçesi / şehir", hint: "Örn: Karşıyaka veya İstanbul", snippet: "ilçe: " },
          { key: "streetAddress", label: "Açık adres", hint: "Mahalle, cadde/sokak ve bina no", snippet: "adres: " },
          { key: "contentDescription", label: "Paket içeriği", hint: "Somut ürün adı (yalnızca koli değil)", snippet: "içerik: " }
        ]
      }, false);
      textarea.focus();
      return;
    }

    clearValidation();
    hideMissingCard(false);
    clearLabelMissingState(false);

    if (summaryText) summaryText.textContent = "";
    summaryBox?.classList.add("hidden");
    document.getElementById("ai-bulk-panel")?.classList.add("hidden");

    const buildFormData = () => {
      const fd = new FormData();
      if (text) fd.append("text", text);
      selectedImages.forEach((item) => fd.append("images", item.file, item.file.name));
      if (selectedAudio) fd.append("audio", selectedAudio.file, selectedAudio.file.name);
      return fd;
    };

    const initialStatusText = hasMedia ? "Medya ve bilgiler analiz ediliyor..." : "Velo AI analiz ediyor...";
    submitBtn.disabled = true;
    submitBtn.textContent = initialStatusText;
    setLabelAnalyzingState(
      true,
      hasMedia ? "Medya ve gönderi bilgileri analiz ediliyor..." : "Velo AI gönderi etiketini hazırlıyor..."
    );
    scrollToShippingLabel();

    switchedToManualDuringWait = false;
    activeAiAbortController = typeof AbortController !== "undefined" ? new AbortController() : null;
    const hardTimeoutId = activeAiAbortController
      ? setTimeout(() => activeAiAbortController?.abort(), AI_ATTEMPT_TIMEOUT_MS)
      : null;

    startAiWaitTimer();

    try {
      // Sunucu tarafında 3 deneme (gemini-3.5-flash-lite) + Helium/Hydrogen üst ajan geçişi tek istekte yürütülür
      const result = await apiFetch("/api/shipments/ai", {
        method: "POST",
        body: buildFormData(),
        signal: activeAiAbortController?.signal,
        timeoutMs: activeAiAbortController ? 0 : AI_ATTEMPT_TIMEOUT_MS
      });

      // Sağdaki beyaz termal etiketi dinamik doldur
      hasCompletedLabel = true;
      clearLabelMissingState(false);
      updateShippingLabel(result);

      // Görsel veya ses analiz edildiyse algılanan özeti göster
      if (summaryBox && summaryText) {
        if (hasMedia && result.transcribedSummary) {
          summaryText.textContent = result.transcribedSummary;
          summaryBox.classList.remove("hidden");
        } else {
          summaryBox.classList.add("hidden");
        }
      }

      if (hasMedia) {
        clearAllMedia();
      }
      textarea.value = "";

      // Oturum geçmişine (localStorage) kaydet ve listeyi yenile
      saveRecentShipment(result);
      renderRecentShipments();

      const isAirResult = Boolean(result.airCargoDestinationCode);
      if (result.requiresBranchApproval || result.submissionSource === "AiBranchApproval") {
        showToast(
          isAirResult
            ? `Ön kayıt alındı (${result.trackingCode})! Ruhsat kontrolü için gönderiyi şubeye teslim etmeniz gerekir; şube onayı sonrası ADB Havalimanı çözüm ortağımıza devredilecektir.`
            : `Ön kayıt alındı (${result.trackingCode})! Ruhsat kontrolü için gönderiyi şubeye teslim etmeniz gerekir; teslimat PIN kodu dağıtıma çıkıldığında yalnızca alıcının e-postasına gönderilecektir.`,
          "success"
        );
      } else if (result.createdEmailSent) {
        showToast(
          isAirResult
            ? `Gönderi oluşturuldu (${result.trackingCode})! Alıcıya bilgilendirme e-postası gönderildi; ADB Havalimanı'nda çözüm ortağımıza devredildiğinde tekrar bilgilendirilecektir.`
            : `Gönderi oluşturuldu (${result.trackingCode})! Alıcıya takip bilgisi e-posta ile iletildi; 4 haneli teslimat PIN kodu kargo dağıtıma çıktığında gönderilecektir.`,
          "success"
        );
      } else if (result.isDoorPickup) {
        showToast(
          `Gönderi kaydınız oluşturuldu (${result.trackingCode})! Kuryemiz paketi adresinizden teslim aldığında alıcıya kargoya verildi e-postası gönderilecektir.`,
          "success"
        );
      } else {
        showToast(
          `Gönderi kaydınız oluşturuldu (${result.trackingCode})! Paketi şube bankosuna teslim ettiğinizde alıcıya kargoya verildi e-postası gönderilecektir.`,
          "success"
        );
      }
    } catch (err) {
      if (switchedToManualDuringWait) {
        return;
      }

      if (err?.status === 422 && err?.payload?.code === "SECURITY_VIOLATION") {
        showInlineNotice(
          err.message || "Girdiğiniz metinde desteklenmeyen özel karakterler veya biçimlendirme etiketleri bulunuyor. Lütfen yalnızca düz metin kullanın.",
          true,
          {
            eyebrow: "Geçersiz Karakterler",
            desc: "Gönderi kaydı oluşturulmadı. Özel işaret veya biçimlendirme etiketlerini temizleyip düz metin olarak tekrar deneyebilirsiniz.",
            showManualFallback: false
          }
        );
      } else if (err?.status === 422 && err?.payload?.code === "PROHIBITED_CONTENT") {
        showInlineNotice(
          err.message || "Bu ürün Türk mevzuatı gereği taşınamadığı için kargo kaydı açılamamaktadır.",
          true,
          {
            eyebrow: "Mevzuat / Yasaklı İçerik",
            desc: "Yasa dışı, tam otomatik ateşli silahlar, mühimmat, patlayıcı veya yasaklı maddeler taşınamamaktadır.",
            showManualFallback: false
          }
        );
      } else if (err?.status === 422 && err?.payload?.code === "MISSING_REQUIRED_FIELDS") {
        showMissingCard(err.payload, true, true);
      } else if (err?.isTimeout || err?.status === 502 || err?.status === 503 || err?.status === 504 || err?.status === 408) {
        showInlineNotice(
          "Velo AI şu an müsait değil.",
          true,
          {
            eyebrow: "Velo AI · Yoğunluk Bildirimi",
            desc: "İsterseniz biraz sonra tekrar deneyebilir ya da yazdığınız bilgileri kaybetmeden manuel forma aktarabilirsiniz.",
            showManualFallback: true,
            fallbackHint: "Bilgileriniz kaybolmaz — tek tıkla manuel forma aktarılır.",
            manualBtnText: "Bilgileri manuel forma aktar →",
            showRetry: true
          }
        );
      } else {
        showInlineNotice(err.message || "Gönderi şu an analiz edilemedi, lütfen tekrar deneyin.", true, {
          showManualFallback: true,
          fallbackHint: "Dilerseniz yazdığınız bilgileri kaybetmeden manuel forma aktarabilirsiniz.",
          manualBtnText: "Bilgileri manuel forma aktar →",
          showRetry: true
        });
      }
    } finally {
      if (hardTimeoutId) clearTimeout(hardTimeoutId);
      activeAiAbortController = null;
      stopAiWaitTimer();
      setLabelAnalyzingState(false);
      submitBtn.disabled = false;
      submitBtn.textContent = "Gönderi oluştur";
    }
  });
}

// Tüm modern tarayıcılarda çalışan MediaRecorder mikrofon kaydı -> POST /api/shipments/ai/transcribe
function initVoiceRecorder({ onTranscript, onFallbackAttach, onBusyChange }) {
  const micBtn = document.getElementById("mic-btn");
  const micLabel = document.getElementById("mic-btn-label");
  const recBar = document.getElementById("ai-recording-bar");
  const recTimer = document.getElementById("rec-timer");
  const recStopBtn = document.getElementById("rec-stop-btn");
  const recCancelBtn = document.getElementById("rec-cancel-btn");
  const transcribingBar = document.getElementById("ai-transcribing-bar");

  let mediaRecorder = null;
  let activeStream = null;
  let chunks = [];
  let timerInterval = null;
  let elapsedSec = 0;
  let cancelRequested = false;

  function isRecording() {
    return Boolean(mediaRecorder && mediaRecorder.state === "recording");
  }

  function releaseMicStream() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
    if (activeStream) {
      activeStream.getTracks().forEach((track) => track.stop());
      activeStream = null;
    }
    mediaRecorder = null;
    micBtn?.classList.remove("is-listening");
    micBtn?.setAttribute("aria-pressed", "false");
    if (micLabel) micLabel.textContent = "Ses kaydet";
    recBar?.classList.add("hidden");
  }

  async function transcribeAudioFile(file) {
    const transcribingTextEl = transcribingBar?.querySelector("span:last-child");
    const defaultStatusText = "Ses kaydı Velo AI ile metne çevriliyor...";
    if (transcribingTextEl) transcribingTextEl.textContent = defaultStatusText;
    transcribingBar?.classList.remove("hidden");
    if (micBtn) micBtn.disabled = true;
    onBusyChange(true);

    try {
      const data = await runWithAiRetry(
        () => {
          const formData = new FormData();
          formData.append("audio", file, file.name);
          return apiFetch("/api/shipments/ai/transcribe", {
            method: "POST",
            body: formData,
            timeoutMs: AI_ATTEMPT_TIMEOUT_MS
          });
        },
        (retryNumber, maxRetries) => {
          if (transcribingTextEl) {
            transcribingTextEl.textContent = retryNumber < maxRetries
              ? `Ses çözümlenemedi, tekrar deneniyor (${retryNumber}/${maxRetries})...`
              : `Ses çözümlenemedi, son deneme (${retryNumber}/${maxRetries})...`;
          }
        }
      );

      if (data && data.text) {
        onTranscript(data.text);
        showToast("Ses kaydı metne çevrildi. Kontrol edip gönderi oluşturabilirsiniz.", "success");
      } else {
        onFallbackAttach(file);
        showToast("Metin boş döndü; ses kaydı gönderiye eklendi, doğrudan analiz edebilirsiniz.");
      }
    } catch (err) {
      onFallbackAttach(file);
      showToast(`${err.message} Ses kaydı eklendi, 'Gönderi oluştur' ile doğrudan gönderebilirsiniz.`, "error");
    } finally {
      if (transcribingTextEl) transcribingTextEl.textContent = defaultStatusText;
      transcribingBar?.classList.add("hidden");
      if (micBtn) micBtn.disabled = false;
      onBusyChange(false);
    }
  }

  async function startRecording() {
    if (!window.isSecureContext) {
      showToast("Mikrofon erişimi yalnızca HTTPS veya localhost üzerinden çalışır.", "error");
      return;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function" || typeof MediaRecorder === "undefined") {
      showToast("Tarayıcınız canlı ses kaydını desteklemiyor. Gönderinizi yazarak veya görsel ekleyerek oluşturabilirsiniz.", "error");
      return;
    }

    try {
      activeStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      const name = err?.name || "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        showToast("Mikrofon izni reddedildi. Tarayıcı adres çubuğundan mikrofon izni verin.", "error");
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        showToast("Bağlı mikrofon bulunamadı. Gönderinizi yazarak veya görsel ekleyerek oluşturabilirsiniz.", "error");
      } else if (name === "NotReadableError" || name === "TrackStartError") {
        showToast("Mikrofon başka bir uygulama tarafından kullanılıyor.", "error");
      } else {
        showToast("Mikrofon açılamadı. Cihaz ayarlarını kontrol edin.", "error");
      }
      return;
    }

    const mimeType = pickSupportedRecorderMime();
    try {
      mediaRecorder = mimeType ? new MediaRecorder(activeStream, { mimeType }) : new MediaRecorder(activeStream);
    } catch {
      releaseMicStream();
      showToast("Ses kaydedici başlatılamadı.", "error");
      return;
    }

    chunks = [];
    cancelRequested = false;
    elapsedSec = 0;
    if (recTimer) recTimer.textContent = "00:00";

    mediaRecorder.addEventListener("dataavailable", (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    });

    mediaRecorder.addEventListener("error", () => {
      releaseMicStream();
      showToast("Ses kaydı sırasında bir hata oluştu.", "error");
    });

    mediaRecorder.addEventListener("stop", async () => {
      const wasCancelled = cancelRequested;
      const recordedMime = mediaRecorder?.mimeType || mimeType || "audio/webm";
      const recordedChunks = chunks;
      chunks = [];
      releaseMicStream();

      if (wasCancelled) {
        showToast("Ses kaydı iptal edildi.");
        return;
      }

      const blob = new Blob(recordedChunks, { type: recordedMime });
      if (blob.size < 400) {
        showToast("Ses kaydı çok kısa. Konuşup tekrar bitirin.", "error");
        return;
      }

      const ext = extensionForAudioMime(recordedMime);
      const file = new File([blob], `voice-recording.${ext}`, { type: recordedMime });
      await transcribeAudioFile(file);
    });

    mediaRecorder.start(250);
    micBtn?.classList.add("is-listening");
    micBtn?.setAttribute("aria-pressed", "true");
    if (micLabel) micLabel.textContent = "Kaydı bitir";
    recBar?.classList.remove("hidden");

    timerInterval = setInterval(() => {
      elapsedSec++;
      if (recTimer) recTimer.textContent = formatDuration(elapsedSec);
      if (elapsedSec >= MAX_RECORDING_SECONDS && isRecording()) {
        mediaRecorder.stop();
        showToast("Maksimum kayıt süresine (2 dk) ulaşıldı.");
      }
    }, 1000);
  }

  function stopRecording(cancel = false) {
    if (!isRecording()) return;
    cancelRequested = cancel;
    mediaRecorder.stop();
  }

  if (micBtn) {
    micBtn.addEventListener("click", () => {
      if (isRecording()) {
        stopRecording(false);
      } else {
        startRecording();
      }
    });
  }

  recStopBtn?.addEventListener("click", () => stopRecording(false));
  recCancelBtn?.addEventListener("click", () => stopRecording(true));

  return { isRecording };
}

// POST /api/shipments/ai veya /api/shipments/manual yanıtıyla sağdaki termal etiketi günceller
function updateShippingLabel(data) {
  hasCompletedLabel = true;
  lastCompletedLabelData = data;
  const isAirCargo = Boolean(data.airCargoDestinationCode);
  const isBranchApproval = Boolean(data.requiresBranchApproval) || data.submissionSource === "AiBranchApproval";
  const isPendingApproval = data.status === "PendingApproval" || Boolean(data.requiresAdminApproval);
  const trackingCode = data.trackingCode || "—";
  const codeHintEl = document.getElementById("lbl-code-hint");
  if (codeHintEl) {
    codeHintEl.textContent = data.isDoorPickup
      ? "Kurye alımında QR veya barkodu gösterin"
      : "Şube kabulünde QR veya barkodu okutun";
  }
  const emailLabelEl = document.getElementById("lbl-receiver-email-label");
  if (emailLabelEl) {
    emailLabelEl.textContent = isAirCargo
      ? "Alıcı E-postası (Bilgilendirme Adresi)"
      : "Alıcı E-postası (Teslimat PIN Adresi)";
  }
  document.getElementById("lbl-tracking").textContent = trackingCode;
  if (window.VeloBarcode) {
    const codeForMedia = trackingCode !== "—" ? trackingCode : "VL-00000";
    window.VeloBarcode.renderCode128Into(
      document.getElementById("lbl-barcode"),
      codeForMedia,
      { height: 64, quietZone: 12 }
    );
    window.VeloBarcode.renderQrInto(
      document.getElementById("lbl-qr"),
      codeForMedia,
      { ecc: "Q", quietZone: 2 }
    );
  }
  document.getElementById("lbl-sender").textContent = data.senderName || "—";
  document.getElementById("lbl-sender-phone").textContent = data.senderPhone || "—";
  document.getElementById("lbl-receiver").textContent = data.recipientName || "—";
  document.getElementById("lbl-receiver-phone").textContent = data.recipientPhone || "—";
  const receiverEmailEl = document.getElementById("lbl-receiver-email");
  if (receiverEmailEl) receiverEmailEl.textContent = data.recipientEmail || "—";
  document.getElementById("lbl-district").textContent = data.airCargoDestinationCode
    ? `Hava Kargo → ${formatAirCity(data.airCargoDestinationCode)}`
    : formatDistrictDisplay(data.district, data.districtId);
  document.getElementById("lbl-corridor").textContent = formatCorridor(data.corridor);
  document.getElementById("lbl-address").textContent = data.streetAddress || "Belirtilmedi";
  document.getElementById("lbl-specs").textContent = `${formatPackageType(data.packageType)} · ${data.weightKg} kg · ${data.volumetricWeight} desi`;
  document.getElementById("lbl-eta").textContent = formatDate(data.estimatedDeliveryAt);
  document.getElementById("lbl-price").textContent = formatCurrency(data.fee);

  const pendingBanner = document.getElementById("lbl-pending-banner");
  if (pendingBanner) {
    const isPending = isPendingApproval || isBranchApproval;
    const isOnlineBranchDropoff = !isPending && !data.isDoorPickup && data.trackingCode && data.trackingCode !== "VL-00000";
    if (isBranchApproval) {
      pendingBanner.textContent = isAirCargo
        ? "Şube ön kontrolü · Kimlik ve ruhsat teyidi sonrası ADB çözüm ortağımıza devredilir."
        : "Şube ön kontrolü · Gönderi kimlik ve ruhsat teyidi ile şubeden kabul edilir.";
      pendingBanner.classList.add("is-branch-check");
      pendingBanner.classList.remove("hidden");
    } else if (isPendingApproval) {
      pendingBanner.textContent = isAirCargo
        ? "Ön kayıt alındı · Onay sonrası ADB hava kargo çözüm ortağımıza devredilir."
        : "Ön kayıt alındı · Onay ve dağıtım aşamasında teslimat PIN kodu alıcıya iletilir.";
      pendingBanner.classList.remove("is-branch-check");
      pendingBanner.classList.remove("hidden");
    } else if (isOnlineBranchDropoff) {
      pendingBanner.textContent = "Şube ön kaydı · Paketinizi bu barkodla Konak şubesine teslim edebilirsiniz.";
      pendingBanner.classList.remove("is-branch-check");
      pendingBanner.classList.remove("hidden");
    } else {
      pendingBanner.textContent = "";
      pendingBanner.classList.remove("is-branch-check");
      pendingBanner.classList.add("hidden");
    }
  }

  // Müşteri bilgilendirmesi (operasyonel taşıma rozetleri yalnızca personel/admin panelinde gösterilir)
  const warnBox = document.getElementById("lbl-ai-warn");
  if (warnBox) {
    if (data.aiCustomerWarning) {
      const isCritical = isCriticalCustomerWarning(data);
      const prefixLabel = isCritical ? "Önemli Bilgi:" : "Bilgilendirme:";
      warnBox.innerHTML = `<strong class="warn-prefix"><span class="warn-dot" aria-hidden="true"></span>${prefixLabel}</strong><span>${escapeHtml(data.aiCustomerWarning)}</span>`;
      warnBox.classList.toggle("is-critical", isCritical);
      warnBox.classList.remove("hidden");
    } else {
      warnBox.innerHTML = "";
      warnBox.classList.remove("is-critical");
      warnBox.classList.add("hidden");
    }
  }
}

// Türkçe karakter duyarsız arama normalizasyonu
function normalizeTrSearch(value) {
  return String(value || "")
    .toLocaleLowerCase("tr-TR")
    .replace(/ç/g, "c")
    .replace(/ğ/g, "g")
    .replace(/ı/g, "i")
    .replace(/ö/g, "o")
    .replace(/ş/g, "s")
    .replace(/ü/g, "u")
    .trim();
}

// 30 İzmir ilçesini koridor bazlı optgroup ile <select> içine doldurur (ADB #19 ayrı sekmede)
function populateDistrictSelect(selectEl, districts, preferredId = 3) {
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
      if (d.id === preferredId) opt.selected = true;
      optgroup.appendChild(opt);
    });
    selectEl.appendChild(optgroup);
  });
}

// Mod geçişleri ve fiyat teklifi -> gönderi formu aktarımı için ortak referanslar
let switchComposerModeFn = null;
let prefillManualFromQuoteFn = null;
let transferAiPromptToManualFn = null;
let triggerQuickQuoteFn = null;

/* --------------------------------------------------------------------------
   6B. HIZLI FİYAT TEKLİFİ HESAPLAYICI (POST /api/shipments/quote)
   -------------------------------------------------------------------------- */
// LogisticsEngine ile birebir aynı formülü tarayıcıda anlık hesaplar (sıfır gecikme, rate-limit riski yok)
const PRICING_CONFIG = {
  baseDieselBenchmark: 60,
  lockedDieselPrice: 80, // Kapalı beta sabit motorin referansı (₺/L)
  motorcycleMaxDistanceKm: 25,
  fragileFee: 0,
  coldChainFee: 180,
  expressMultiplier: 0.30,
  vehicles: {
    Motorcycle: { label: "Motokurye", baseFee: 95, distanceRatePerKm: 4.0, corridorOver25RatePerKm: 4.0, pickupBaseFee: 40, pickupRatePerKm: 2.0 },
    Van: { label: "Panelvan", baseFee: 135, distanceRatePerKm: 5.5, corridorOver25RatePerKm: 2.5, pickupBaseFee: 65, pickupRatePerKm: 3.0 },
    SecureCourier: { label: "Özel Sevk", baseFee: 165, distanceRatePerKm: 6.0, corridorOver25RatePerKm: 3.0, pickupBaseFee: 75, pickupRatePerKm: 3.0 },
    Refrigerated: { label: "Frigorifik", baseFee: 190, distanceRatePerKm: 7.5, corridorOver25RatePerKm: 3.5, pickupBaseFee: 85, pickupRatePerKm: 3.5 },
    Truck: { label: "Kamyonet", baseFee: 320, distanceRatePerKm: 11.0, corridorOver25RatePerKm: 6.0, pickupBaseFee: 120, pickupRatePerKm: 5.0 }
  },
  envelopeStandard: { baseFee: 85, distanceRatePerKm: 1.1, pickupBaseFee: 30, pickupRatePerKm: 1.2 }
};

function estimateRoadDistanceKmClient(origin, destination) {
  if (!origin || !destination) return Number(destination?.distanceFromKonakKm) || 0;
  if (origin.id === destination.id) return 4.5;

  const lat1 = Number(origin.latitude);
  const lon1 = Number(origin.longitude);
  const lat2 = Number(destination.latitude);
  const lon2 = Number(destination.longitude);
  if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) {
    return Number(destination.distanceFromKonakKm) || 0;
  }

  const R = 6371.0;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const rLat1 = (lat1 * Math.PI) / 180;
  const rLat2 = (lat2 * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const roadKm = Math.round((R * c * 1.28 + Number.EPSILON) * 10) / 10;
  return Math.max(3.0, roadKm);
}

function roundCurrency2(value) {
  const num = Number(value) || 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function getFuelSurchargeRateClient(dieselPrice = PRICING_CONFIG.lockedDieselPrice) {
  if (dieselPrice <= PRICING_CONFIG.baseDieselBenchmark) return 0;
  const raw = ((dieselPrice - PRICING_CONFIG.baseDieselBenchmark) / PRICING_CONFIG.baseDieselBenchmark) * 0.24;
  return Math.round((raw + Number.EPSILON) * 10000) / 10000;
}

function calculateTieredVolumeFeeClient(billableWeight) {
  if (billableWeight <= 0) return 0;
  let remaining = billableWeight;
  let total = 0;

  const t1 = Math.min(remaining, 5);
  total += t1 * 16;
  remaining -= t1;

  if (remaining > 0) {
    const t2 = Math.min(remaining, 15);
    total += t2 * 13;
    remaining -= t2;
  }
  if (remaining > 0) {
    const t3 = Math.min(remaining, 80);
    total += t3 * 10;
    remaining -= t3;
  }
  if (remaining > 0) {
    const t4 = Math.min(remaining, 400);
    total += t4 * 5.5;
    remaining -= t4;
  }
  if (remaining > 0) {
    total += remaining * 2.5;
  }

  return roundCurrency2(total);
}

function getAirCargoZoneTariffClient(code) {
  const normalized = String(code || "").trim().toUpperCase();
  if (normalized === "IST" || normalized === "BJV" || normalized === "DLM") {
    return { zoneLabel: "Bölge 1", baseFee: 320, rateUpTo50: 18, rateAbove50: 12 };
  }
  if (normalized === "ESB" || normalized === "AYT" || normalized === "ASR" || normalized === "COV") {
    return { zoneLabel: "Bölge 2", baseFee: 390, rateUpTo50: 22, rateAbove50: 15 };
  }
  return { zoneLabel: "Bölge 3", baseFee: 460, rateUpTo50: 26, rateAbove50: 18 };
}

function recommendVehicleTypeClient({ weightKg, volumetricWeight, packageType, isColdChain, distanceKm }) {
  if (isColdChain) return "Refrigerated";
  if (packageType === "Pallet" || weightKg > 1200 || volumetricWeight > 1200) return "Truck";
  if (distanceKm <= PRICING_CONFIG.motorcycleMaxDistanceKm && weightKg <= 25 && volumetricWeight <= 20) {
    return "Motorcycle";
  }
  return "Van";
}

// Gerçekçi operasyon takvimi (TR UTC+3 — LogisticsEngine.CalculateDeliveryEstimate ile birebir aynı)
const TR_OFFSET_MS = 3 * 60 * 60 * 1000;
const TR_SHORT_DAYS = ["Paz", "Pzt", "Sal", "Çar", "Per", "Cum", "Cmt"];

function createTrWallDate(year, month, day, hour = 0, minute = 0) {
  return new Date(Date.UTC(year, month, day, hour, minute, 0, 0));
}

function addTrDays(trDate, days) {
  return new Date(Date.UTC(trDate.getUTCFullYear(), trDate.getUTCMonth(), trDate.getUTCDate() + days, 0, 0, 0, 0));
}

function advanceTrBusinessDays(trDate, businessDays) {
  let current = createTrWallDate(trDate.getUTCFullYear(), trDate.getUTCMonth(), trDate.getUTCDate());
  let added = 0;
  while (added < businessDays) {
    current = addTrDays(current, 1);
    if (current.getUTCDay() !== 0) added += 1;
  }
  return current;
}

function roundUpTrTo5Minutes(trDate) {
  let ms = Date.UTC(
    trDate.getUTCFullYear(),
    trDate.getUTCMonth(),
    trDate.getUTCDate(),
    trDate.getUTCHours(),
    trDate.getUTCMinutes(),
    0,
    0
  );
  if (trDate.getUTCSeconds() > 0 || trDate.getUTCMilliseconds() > 0) {
    ms += 60000;
  }
  const d = new Date(ms);
  const rem = d.getUTCMinutes() % 5;
  return rem === 0 ? d : new Date(ms + (5 - rem) * 60000);
}

function formatTrClock(trDate) {
  return `${String(trDate.getUTCHours()).padStart(2, "0")}:${String(trDate.getUTCMinutes()).padStart(2, "0")}`;
}

function formatTrDayTag(targetTrDate, todayTrDate) {
  const t0 = Date.UTC(todayTrDate.getUTCFullYear(), todayTrDate.getUTCMonth(), todayTrDate.getUTCDate());
  const t1 = Date.UTC(targetTrDate.getUTCFullYear(), targetTrDate.getUTCMonth(), targetTrDate.getUTCDate());
  const diff = Math.round((t1 - t0) / 86400000);
  if (diff <= 0) return "Bugün";
  if (diff === 1) return "Yarın";
  return TR_SHORT_DAYS[targetTrDate.getUTCDay()];
}

function formatShortDurationTr(totalMinutes) {
  const rounded = Math.max(15, Math.ceil(totalMinutes / 5) * 5);
  const hours = Math.floor(rounded / 60);
  const mins = rounded % 60;
  if (hours === 0) return `~${mins} dk`;
  if (mins === 0) return `~${hours} saat`;
  return `~${hours} sa ${String(mins).padStart(2, "0")} dk`;
}

function calculateDeliveryEstimateClient({
  distanceKm,
  isExpress,
  vehicleType,
  airCargoDestinationCode,
  isDoorPickup = false,
  originDistrict = null,
  destinationDistrict = null,
  nowUtcMs = Date.now()
}) {
  const nowTr = new Date(nowUtcMs + TR_OFFSET_MS);
  const todayTr = createTrWallDate(nowTr.getUTCFullYear(), nowTr.getUTCMonth(), nowTr.getUTCDate());
  const nowMinOfDay = nowTr.getUTCHours() * 60 + nowTr.getUTCMinutes() + (nowTr.getUTCSeconds() / 60);

  const hasDoorPickup = Boolean(isDoorPickup && originDistrict);
  const originKm = hasDoorPickup ? Math.max(0, Number(originDistrict.distanceFromKonakKm) || 0) : 0;

  // 1. Hava Kargo: 11:00 şube aracı -> 12:00 ADB uçağı -> istisnasız İstanbul aktarması
  if (airCargoDestinationCode) {
    const code = String(airCargoDestinationCode).trim().toUpperCase();
    const airCutoffMin = !hasDoorPickup
      ? 10 * 60 + 30
      : (originKm <= PRICING_CONFIG.motorcycleMaxDistanceKm ? 9 * 60 + 30 : 8 * 60 + 30);
    const flightDate = isExpress
      ? (nowMinOfDay < airCutoffMin ? todayTr : addTrDays(todayTr, 1))
      : advanceTrBusinessDays(todayTr, 1);

    const flightDayTag = formatTrDayTag(flightDate, todayTr);
    const pickupSuffix = hasDoorPickup ? ` · ${originDistrict.name} alımlı` : "";
    let etaTr;
    let dispatchNote;

    if (code === "IST") {
      etaTr = createTrWallDate(
        flightDate.getUTCFullYear(),
        flightDate.getUTCMonth(),
        flightDate.getUTCDate(),
        isExpress ? 18 : 19,
        isExpress ? 30 : 0
      );
      dispatchNote = `${flightDayTag} 11:00 şube aracı · 12:00 uçağı${pickupSuffix}`;
    } else {
      const zone = getAirCargoZoneTariffClient(code);
      const isFarEastZone = zone.zoneLabel === "Bölge 3";
      const deliveryDate = isExpress
        ? addTrDays(flightDate, 1)
        : advanceTrBusinessDays(flightDate, 1);

      const h = isFarEastZone ? (isExpress ? 14 : 15) : (isExpress ? 10 : 11);
      const m = isFarEastZone ? 0 : 30;
      etaTr = createTrWallDate(deliveryDate.getUTCFullYear(), deliveryDate.getUTCMonth(), deliveryDate.getUTCDate(), h, m);
      dispatchNote = `${flightDayTag} 12:00 uçağı · İstanbul aktarmalı${pickupSuffix}`;
    }

    const etaUtcMs = etaTr.getTime() - TR_OFFSET_MS;
    const hoursAir = Math.max(1.0, Math.round(((etaUtcMs - nowUtcMs) / 3600000) * 10) / 10);
    return {
      estimatedDeliveryAt: new Date(etaUtcMs).toISOString(),
      estimatedDurationHours: hoursAir,
      estimatedDurationLabel: `${formatTrDayTag(etaTr, todayTr)} ${formatTrClock(etaTr)}`,
      dispatchNote
    };
  }

  const isDirectExpress = hasDoorPickup && isExpress;
  const km = isDirectExpress && destinationDistrict
    ? estimateRoadDistanceKmClient(originDistrict, destinationDistrict)
    : Math.max(0, Number(distanceKm) || 0);

  // 2. İzmir İçi Ekspres: Pazar dahil 7 gün, 08:30–20:00 kabul penceresi
  if (isExpress) {
    let transitMinutes;
    if (isDirectExpress) {
      let pickupApproachMin;
      if (vehicleType === "Motorcycle") pickupApproachMin = 25 + (originKm / 35) * 60;
      else if (vehicleType === "Truck") pickupApproachMin = 45 + (originKm / 45) * 60;
      else pickupApproachMin = 30 + (originKm / 55) * 60;

      let directDeliverMin;
      if (vehicleType === "Motorcycle") directDeliverMin = 15 + (km / 32) * 60;
      else if (vehicleType === "Truck") directDeliverMin = 45 + (km / 45) * 60;
      else directDeliverMin = 20 + (km / 55) * 60;

      transitMinutes = pickupApproachMin + directDeliverMin;
    } else {
      if (vehicleType === "Motorcycle") transitMinutes = 45 + (km / 32) * 60;
      else if (vehicleType === "Truck") transitMinutes = 90 + (km / 45) * 60;
      else transitMinutes = 60 + (km / 55) * 60;
    }

    let departTr;
    let immediateDispatch = false;

    if (nowMinOfDay < 8 * 60 + 30) {
      departTr = createTrWallDate(todayTr.getUTCFullYear(), todayTr.getUTCMonth(), todayTr.getUTCDate(), 8, 30);
    } else if (nowMinOfDay >= 20 * 60) {
      const nextDay = addTrDays(todayTr, 1);
      departTr = createTrWallDate(nextDay.getUTCFullYear(), nextDay.getUTCMonth(), nextDay.getUTCDate(), 8, 30);
    } else {
      const candidate = roundUpTrTo5Minutes(new Date(nowTr.getTime() + transitMinutes * 60000));
      const candidateMin = candidate.getUTCHours() * 60 + candidate.getUTCMinutes();
      const sameDay = candidate.getUTCDate() === todayTr.getUTCDate() &&
        candidate.getUTCMonth() === todayTr.getUTCMonth() &&
        candidate.getUTCFullYear() === todayTr.getUTCFullYear();
      if (!sameDay || candidateMin > 21 * 60 + 30) {
        const nextDay = addTrDays(todayTr, 1);
        departTr = createTrWallDate(nextDay.getUTCFullYear(), nextDay.getUTCMonth(), nextDay.getUTCDate(), 8, 30);
      } else {
        departTr = nowTr;
        immediateDispatch = true;
      }
    }

    const etaTr = roundUpTrTo5Minutes(new Date(departTr.getTime() + transitMinutes * 60000));
    const etaUtcMs = etaTr.getTime() - TR_OFFSET_MS;
    const hoursExp = Math.max(0.5, Math.round(((etaUtcMs - nowUtcMs) / 3600000) * 10) / 10);
    const originLabel = hasDoorPickup ? `${originDistrict.name} alımlı · ` : "";

    if (immediateDispatch) {
      const clock = formatTrClock(etaTr);
      return {
        estimatedDeliveryAt: new Date(etaUtcMs).toISOString(),
        estimatedDurationHours: hoursExp,
        estimatedDurationLabel: formatShortDurationTr(Math.ceil(transitMinutes)),
        dispatchNote: nowTr.getUTCDay() === 0
          ? `Pazar anlık ekspres · ${originLabel}tahmini ${clock}`
          : `Anlık ekspres · ${originLabel}tahmini ${clock}`
      };
    }

    const dayTag = formatTrDayTag(etaTr, todayTr);
    return {
      estimatedDeliveryAt: new Date(etaUtcMs).toISOString(),
      estimatedDurationHours: hoursExp,
      estimatedDurationLabel: `${dayTag} ${formatTrClock(etaTr)}`,
      dispatchNote: `${dayTag} 08:30 ilk ekspres · ${originLabel}çıkış`.replace(/·\s*$/, "").trim()
    };
  }

  // 3. İzmir İçi Standart: Pzt–Cmt 12:00 dağıtım çıkışı (şube 11:30, adresten alım yakın 10:30 / uzak 09:30)
  const stdCutoffMin = !hasDoorPickup
    ? 11 * 60 + 30
    : (originKm <= PRICING_CONFIG.motorcycleMaxDistanceKm ? 10 * 60 + 30 : 9 * 60 + 30);

  let dispatchDate;
  if (nowTr.getUTCDay() === 0) {
    dispatchDate = addTrDays(todayTr, 1);
  } else if (nowMinOfDay < stdCutoffMin) {
    dispatchDate = todayTr;
  } else {
    dispatchDate = advanceTrBusinessDays(todayTr, 1);
  }

  let waveTransitMinutes;
  if (vehicleType === "Motorcycle") waveTransitMinutes = 60 + (km / 30) * 60;
  else if (vehicleType === "Refrigerated") waveTransitMinutes = 65 + (km / 52) * 60;
  else if (vehicleType === "Truck") waveTransitMinutes = 105 + (km / 42) * 60;
  else waveTransitMinutes = 75 + (km / 52) * 60;

  const waveDepartTr = createTrWallDate(dispatchDate.getUTCFullYear(), dispatchDate.getUTCMonth(), dispatchDate.getUTCDate(), 12, 0);
  let waveEtaTr = roundUpTrTo5Minutes(new Date(waveDepartTr.getTime() + waveTransitMinutes * 60000));
  if (waveEtaTr.getUTCHours() * 60 + waveEtaTr.getUTCMinutes() > 20 * 60) {
    waveEtaTr = createTrWallDate(dispatchDate.getUTCFullYear(), dispatchDate.getUTCMonth(), dispatchDate.getUTCDate(), 19, 30);
  }

  const etaUtcMs = waveEtaTr.getTime() - TR_OFFSET_MS;
  const hoursStd = Math.max(1.0, Math.round(((etaUtcMs - nowUtcMs) / 3600000) * 10) / 10);
  const waveDayTag = formatTrDayTag(waveEtaTr, todayTr);

  return {
    estimatedDeliveryAt: new Date(etaUtcMs).toISOString(),
    estimatedDurationHours: hoursStd,
    estimatedDurationLabel: `${waveDayTag} ${formatTrClock(waveEtaTr)}`,
    dispatchNote: hasDoorPickup
      ? `${waveDayTag} 12:00 çıkışı · ${originDistrict.name} alımlı`
      : `${waveDayTag} 12:00 dağıtım çıkışı`
  };
}

const PACKAGE_LIMITS = {
  Envelope: {
    label: "Zarf",
    minWeight: 0.1,
    maxWeight: 2,
    minDesi: 0.1,
    maxDesi: 2,
    maxDimCm: 45,
    hint: "Zarf limiti: maks. 2 kg · 2 desi · kenar başına 45 cm",
    upgrade: "Daha ağır veya büyük gönderiler için Koli ya da Palet seçin."
  },
  Box: {
    label: "Koli",
    minWeight: 0.1,
    maxWeight: 100,
    minDesi: 0.1,
    maxDesi: 300,
    maxDimCm: 200,
    hint: "Koli limiti: maks. 100 kg · 300 desi · kenar başına 200 cm",
    upgrade: "100 kg veya 300 desi üzerindeki yükler için Palet seçin."
  },
  Pallet: {
    label: "Palet",
    minWeight: 0.1,
    maxWeight: 3500,
    minDesi: 0.1,
    maxDesi: 5000,
    maxDimCm: 400,
    hint: "Palet limiti: maks. 3500 kg · 5000 desi · kenar başına 400 cm",
    upgrade: ""
  }
};

function getPackageLimits(packageType) {
  return PACKAGE_LIMITS[packageType] || PACKAGE_LIMITS.Box;
}

function validatePackageMeasureClient(packageType, { weightKg, volumetricWeight, lengthCm, widthCm, heightCm }) {
  const limits = getPackageLimits(packageType);
  const upgradeSuffix = limits.upgrade ? ` ${limits.upgrade}` : "";
  const errors = { weightKg: "", volumetricWeight: "", summary: "" };

  if (lengthCm > 0 && widthCm > 0 && heightCm > 0) {
    if (lengthCm > limits.maxDimCm || widthCm > limits.maxDimCm || heightCm > limits.maxDimCm) {
      errors.volumetricWeight = `${limits.label} ölçüleri kenar başına en fazla ${limits.maxDimCm} cm olabilir.${upgradeSuffix}`;
    }
  }

  if (weightKg !== null && weightKg !== undefined) {
    if (!Number.isFinite(weightKg) || weightKg < limits.minWeight) {
      errors.weightKg = `Ağırlık en az ${String(limits.minWeight).replace(".", ",")} kg olmalıdır.`;
    } else if (weightKg > limits.maxWeight) {
      errors.weightKg = `${limits.label} gönderileri en fazla ${limits.maxWeight} kg olabilir.${upgradeSuffix}`;
    }
  }

  if (!errors.volumetricWeight && volumetricWeight !== null && volumetricWeight !== undefined) {
    if (!Number.isFinite(volumetricWeight) || volumetricWeight < limits.minDesi) {
      errors.volumetricWeight = `Desi en az ${String(limits.minDesi).replace(".", ",")} olmalıdır.`;
    } else if (volumetricWeight > limits.maxDesi) {
      errors.volumetricWeight = `${limits.label} gönderileri en fazla ${limits.maxDesi} desi olabilir.${upgradeSuffix}`;
    }
  }

  if (errors.weightKg && errors.volumetricWeight && weightKg > limits.maxWeight && volumetricWeight > limits.maxDesi) {
    errors.summary = `${limits.label} gönderileri en fazla ${limits.maxWeight} kg ve ${limits.maxDesi} desi olabilir.${upgradeSuffix}`;
  } else {
    errors.summary = errors.weightKg || errors.volumetricWeight || "";
  }

  return errors;
}

function calculateLocalQuote({
  districtId,
  airCargoDestinationCode,
  packageType = "Box",
  weightKg,
  volumetricWeight = null,
  lengthCm = null,
  widthCm = null,
  heightCm = null,
  isFragile = false,
  isExpress = false,
  isColdChain = false,
  isDoorPickup = false,
  originDistrictId = null
}) {
  const isAir = Boolean(airCargoDestinationCode);
  const targetId = isAir ? 19 : (Number(districtId) || 3);
  const district = allDistricts.find((d) => d.id === targetId) || (
    isAir
      ? { id: 19, name: "Adnan Menderes Havalimanı Kargo", corridor: "South", distanceFromKonakKm: 18.2, latitude: 38.2924, longitude: 27.1570 }
      : { id: 3, name: "Karşıyaka", corridor: "North", distanceFromKonakKm: 11.2, latitude: 38.4561, longitude: 27.1119 }
  );

  let originDistrict = null;
  if (isDoorPickup) {
    const safeOriginId = (Number(originDistrictId) && Number(originDistrictId) !== 19) ? Number(originDistrictId) : 8;
    originDistrict = allDistricts.find((d) => d.id === safeOriginId && d.id !== 19) ||
      allDistricts.find((d) => d.id === 1) ||
      { id: 8, name: "Bornova", corridor: "East", distanceFromKonakKm: 10.8, latitude: 38.4697, longitude: 27.2138 };
  }
  const hasDoorPickup = Boolean(isDoorPickup && originDistrict);

  const limits = getPackageLimits(packageType);

  if (!Number.isFinite(weightKg) || weightKg < limits.minWeight) {
    return { error: `Ağırlık en az ${String(limits.minWeight).replace(".", ",")} kg olmalıdır.` };
  }

  const safeWeight = roundCurrency2(weightKg);
  let safeVolumetric;

  if (lengthCm > 0 && widthCm > 0 && heightCm > 0) {
    const dimCheck = validatePackageMeasureClient(packageType, { lengthCm, widthCm, heightCm });
    if (dimCheck.volumetricWeight) {
      return { error: dimCheck.volumetricWeight };
    }
    safeVolumetric = Math.max(0.5, roundCurrency2((lengthCm * widthCm * heightCm) / 3000));
  } else if (volumetricWeight !== null && volumetricWeight > 0) {
    safeVolumetric = roundCurrency2(volumetricWeight);
  } else {
    safeVolumetric = Math.max(0.5, safeWeight);
  }

  const specCheck = validatePackageMeasureClient(packageType, { weightKg: safeWeight, volumetricWeight: safeVolumetric });
  if (specCheck.summary) {
    return { error: specCheck.summary };
  }

  const isDirectPointToPointExpress = hasDoorPickup && isExpress && !isAir;
  const effectiveDistanceKm = isDirectPointToPointExpress
    ? estimateRoadDistanceKmClient(originDistrict, district)
    : (Number(district.distanceFromKonakKm) || 0);
  const maxOperationalLegKm = hasDoorPickup
    ? Math.max(Number(originDistrict.distanceFromKonakKm) || 0, effectiveDistanceKm)
    : effectiveDistanceKm;

  const vehicleType = recommendVehicleTypeClient({
    weightKg: safeWeight,
    volumetricWeight: safeVolumetric,
    packageType,
    isColdChain,
    distanceKm: maxOperationalLegKm
  });
  const vehicleTariff = PRICING_CONFIG.vehicles[vehicleType] || PRICING_CONFIG.vehicles.Van;
  const isStandardEnvelope = packageType === "Envelope" && !isExpress && !isColdChain;
  const billableWeight = roundCurrency2(Math.max(safeWeight, safeVolumetric));

  let baseFee;
  let distanceRatePerKm;
  let distanceFee;
  let isTieredDistance = false;

  if (isStandardEnvelope) {
    baseFee = PRICING_CONFIG.envelopeStandard.baseFee;
    distanceRatePerKm = PRICING_CONFIG.envelopeStandard.distanceRatePerKm;
    distanceFee = roundCurrency2(effectiveDistanceKm * distanceRatePerKm);
  } else {
    baseFee = vehicleTariff.baseFee;
    distanceRatePerKm = vehicleTariff.distanceRatePerKm;
    if (!isExpress && effectiveDistanceKm > PRICING_CONFIG.motorcycleMaxDistanceKm && vehicleTariff.corridorOver25RatePerKm < vehicleTariff.distanceRatePerKm) {
      isTieredDistance = true;
      const first25 = PRICING_CONFIG.motorcycleMaxDistanceKm * vehicleTariff.distanceRatePerKm;
      const extraKm = (effectiveDistanceKm - PRICING_CONFIG.motorcycleMaxDistanceKm) * vehicleTariff.corridorOver25RatePerKm;
      distanceFee = roundCurrency2(first25 + extraKm);
    } else {
      distanceFee = roundCurrency2(effectiveDistanceKm * distanceRatePerKm);
    }
  }

  let pickupFee = 0;
  if (hasDoorPickup) {
    if (isStandardEnvelope) {
      pickupFee = roundCurrency2(
        PRICING_CONFIG.envelopeStandard.pickupBaseFee +
        ((Number(originDistrict.distanceFromKonakKm) || 0) * PRICING_CONFIG.envelopeStandard.pickupRatePerKm)
      );
    } else {
      pickupFee = isDirectPointToPointExpress
        ? vehicleTariff.pickupBaseFee
        : roundCurrency2(vehicleTariff.pickupBaseFee + ((Number(originDistrict.distanceFromKonakKm) || 0) * vehicleTariff.pickupRatePerKm));
    }
  }

  const volumeFee = calculateTieredVolumeFeeClient(billableWeight);
  const fragileFee = isFragile ? PRICING_CONFIG.fragileFee : 0;
  const coldChainFee = isColdChain ? PRICING_CONFIG.coldChainFee : 0;

  let airCargoZoneLabel = null;
  let airCargoFee = 0;
  if (isAir) {
    const zone = getAirCargoZoneTariffClient(airCargoDestinationCode);
    airCargoZoneLabel = zone.zoneLabel;
    const first50 = Math.min(billableWeight, 50);
    const above50 = Math.max(0, billableWeight - 50);
    airCargoFee = roundCurrency2(zone.baseFee + (first50 * zone.rateUpTo50) + (above50 * zone.rateAbove50));
  }

  const subtotalBeforeExpress = baseFee + distanceFee + pickupFee + volumeFee + fragileFee + coldChainFee + airCargoFee;
  const expressExtraFee = isExpress ? roundCurrency2(subtotalBeforeExpress * PRICING_CONFIG.expressMultiplier) : 0;
  const subtotalBeforeFuel = subtotalBeforeExpress + expressExtraFee;
  const fuelSurchargeRate = getFuelSurchargeRateClient(PRICING_CONFIG.lockedDieselPrice);
  const fuelSurchargeFee = roundCurrency2(subtotalBeforeFuel * fuelSurchargeRate);
  const totalFee = roundCurrency2(subtotalBeforeFuel + fuelSurchargeFee);

  const recommendedVehicleLabel = isAir
    ? `Hava Kargo + ${vehicleTariff.label}`
    : vehicleTariff.label;

  const deliveryEstimate = calculateDeliveryEstimateClient({
    distanceKm: effectiveDistanceKm,
    isExpress,
    vehicleType,
    airCargoDestinationCode: isAir ? airCargoDestinationCode : null,
    isDoorPickup: hasDoorPickup,
    originDistrict,
    destinationDistrict: district
  });

  return {
    districtId: district.id,
    district: district.name,
    corridor: district.corridor,
    corridorLabel: formatCorridor(district.corridor),
    distanceFromKonakKm: Number(district.distanceFromKonakKm) || 0,
    effectiveDistanceKm,
    isDoorPickup: hasDoorPickup,
    originDistrictId: hasDoorPickup ? originDistrict.id : null,
    originDistrict: hasDoorPickup ? originDistrict.name : null,
    airCargoDestinationCode: isAir ? airCargoDestinationCode : null,
    isAirCargo: isAir,
    packageType,
    weightKg: safeWeight,
    volumetricWeight: safeVolumetric,
    billableWeight,
    isFragile,
    isExpress,
    isColdChain,
    recommendedVehicleType: vehicleType,
    recommendedVehicleLabel,
    estimatedDeliveryAt: deliveryEstimate.estimatedDeliveryAt,
    estimatedDurationHours: deliveryEstimate.estimatedDurationHours,
    estimatedDurationLabel: deliveryEstimate.estimatedDurationLabel,
    dispatchNote: deliveryEstimate.dispatchNote,
    totalFee,
    breakdown: {
      vehicleType,
      vehicleLabel: vehicleTariff.label,
      isEnvelopeTariff: isStandardEnvelope,
      isTieredDistance,
      baseFee,
      effectiveDistanceKm,
      distanceRatePerKm,
      distanceFee,
      isDoorPickup: hasDoorPickup,
      originDistrictName: hasDoorPickup ? originDistrict.name : null,
      pickupFee,
      volumeFee,
      billableWeight,
      fragileFee,
      coldChainFee,
      airCargoZoneLabel,
      airCargoFee,
      expressExtraFee,
      dieselReferencePrice: PRICING_CONFIG.lockedDieselPrice,
      fuelSurchargeRate,
      fuelSurchargeFee,
      totalFee
    }
  };
}

function initQuickQuote() {
  const pickupSwitch = document.getElementById("quote-pickup-switch");
  const pickupDoorBtn = document.getElementById("quote-pickup-door");
  const pickupBranchBtn = document.getElementById("quote-pickup-branch");
  const routeFieldsWrap = document.getElementById("quote-route-fields");
  const originWrap = document.getElementById("quote-origin-wrap");
  const originSelect = document.getElementById("quote-origin-district");

  const modeSwitch = document.getElementById("quote-mode-switch");
  const modeIzmirBtn = document.getElementById("quote-mode-izmir");
  const modeAirBtn = document.getElementById("quote-mode-air");
  const districtWrap = document.getElementById("quote-district-wrap");
  const districtSelect = document.getElementById("quote-district");
  const airWrap = document.getElementById("quote-air-wrap");
  const airSelect = document.getElementById("quote-air-code");
  const pkgPillsWrap = document.getElementById("quote-pkg-pills");
  const weightInput = document.getElementById("quote-weight");
  const desiInput = document.getElementById("quote-desi");
  const dimToggleBtn = document.getElementById("quote-dim-toggle");
  const dimsBox = document.getElementById("quote-dims-box");
  const lenInput = document.getElementById("quote-len");
  const widInput = document.getElementById("quote-wid");
  const heiInput = document.getElementById("quote-hei");
  const fragileChk = document.getElementById("quote-fragile");
  const expressChk = document.getElementById("quote-express");
  const coldChk = document.getElementById("quote-cold");

  const corridorBadge = document.getElementById("quote-corridor-badge");
  const totalPriceEl = document.getElementById("quote-total-price");
  const routeSummaryEl = document.getElementById("quote-route-summary");
  const distanceLabelEl = document.getElementById("quote-distance-label");
  const distanceEl = document.getElementById("quote-distance");
  const etaEl = document.getElementById("quote-eta");
  const vehicleEl = document.getElementById("quote-vehicle");
  const breakdownList = document.getElementById("quote-breakdown-list");
  const disclaimerEl = document.getElementById("quote-disclaimer");
  const toAiBtn = document.getElementById("quote-to-ai-btn");
  const toManualBtn = document.getElementById("quote-to-manual-btn");

  if (!districtSelect || !totalPriceEl) return;

  const DEFAULT_DISCLAIMER =
    "Tüm tutarlara %20 KDV dahildir. 25 km üzeri ilçelerde motokurye yerine otomatik Panelvan yönlendirilir; kesin ücret kabul tartımı sonrası teyit edilir.";
  const AIR_DISCLAIMER =
    "Tüm tutarlara %20 KDV dahildir. İzmir çıkışlı bölgesel hava kargo tahmini tutarıdır; kesin ücret kabul tartımı ve uçuş tarifesi sonrası teyit edilir.";

  let pickupMode = "door";
  let quoteMode = "izmir";
  let selectedPkg = "Box";
  let lastQuoteResult = null;

  function setPickupMode(nextPickup) {
    pickupMode = nextPickup === "branch" ? "branch" : "door";
    const isDoor = pickupMode === "door";
    pickupSwitch?.setAttribute("data-active-index", isDoor ? "0" : "1");
    pickupDoorBtn?.classList.toggle("is-active", isDoor);
    pickupBranchBtn?.classList.toggle("is-active", !isDoor);
    originWrap?.classList.toggle("hidden", !isDoor);
    routeFieldsWrap?.classList.toggle("is-branch-dropoff", !isDoor);
    recomputeQuote();
  }

  function setMode(nextMode) {
    quoteMode = nextMode === "air" ? "air" : "izmir";
    modeSwitch?.setAttribute("data-active-index", quoteMode === "izmir" ? "0" : "1");
    modeIzmirBtn?.classList.toggle("is-active", quoteMode === "izmir");
    modeAirBtn?.classList.toggle("is-active", quoteMode === "air");
    districtWrap?.classList.toggle("hidden", quoteMode === "air");
    airWrap?.classList.toggle("hidden", quoteMode !== "air");
    recomputeQuote();
  }

  pickupDoorBtn?.addEventListener("click", () => setPickupMode("door"));
  pickupBranchBtn?.addEventListener("click", () => setPickupMode("branch"));
  modeIzmirBtn?.addEventListener("click", () => setMode("izmir"));
  modeAirBtn?.addEventListener("click", () => setMode("air"));

  const pkgLimitHintEl = document.getElementById("quote-pkg-limit-hint");
  const weightErrEl = document.getElementById("err-quote-weightKg");
  const desiErrEl = document.getElementById("err-quote-volumetricWeight");

  function syncQuotePackageLimits() {
    const limits = getPackageLimits(selectedPkg);
    if (pkgLimitHintEl) pkgLimitHintEl.textContent = limits.hint;
    if (weightInput) weightInput.max = String(limits.maxWeight);
    if (desiInput) desiInput.max = String(limits.maxDesi);
    if (lenInput) lenInput.max = String(limits.maxDimCm);
    if (widInput) widInput.max = String(limits.maxDimCm);
    if (heiInput) heiInput.max = String(limits.maxDimCm);
  }

  pkgPillsWrap?.addEventListener("click", (e) => {
    const pill = e.target.closest(".filter-pill");
    if (!pill) return;
    pkgPillsWrap.querySelectorAll(".filter-pill").forEach((p) => p.classList.remove("is-active"));
    pill.classList.add("is-active");
    selectedPkg = pill.getAttribute("data-pkg") || "Box";
    syncQuotePackageLimits();
    recomputeQuote();
  });

  dimToggleBtn?.addEventListener("click", () => {
    const nowHidden = dimsBox?.classList.toggle("hidden");
    if (dimToggleBtn) {
      dimToggleBtn.textContent = nowHidden ? "Ölçüden hesapla" : "Ölçüleri gizle";
    }
    recomputeQuote();
  });

  function recalcDesiFromDims() {
    const l = Number(lenInput?.value);
    const w = Number(widInput?.value);
    const h = Number(heiInput?.value);
    if (l > 0 && w > 0 && h > 0) {
      const desi = Math.max(0.5, Math.round(((l * w * h) / 3000) * 100) / 100);
      desiInput.value = String(desi);
    }
    recomputeQuote();
  }

  [lenInput, widInput, heiInput].forEach((el) => el?.addEventListener("input", recalcDesiFromDims));

  function readQuoteMeasures() {
    const rawWeight = Number(weightInput?.value);
    const rawDesi = Number(desiInput?.value);
    const hasWeight = Number.isFinite(rawWeight) && rawWeight > 0;
    const hasDesi = Number.isFinite(rawDesi) && rawDesi > 0;
    const l = Number(lenInput?.value) || null;
    const w = Number(widInput?.value) || null;
    const h = Number(heiInput?.value) || null;
    const dimsVisible = Boolean(dimsBox && !dimsBox.classList.contains("hidden"));
    const hasDims = dimsVisible && l > 0 && w > 0 && h > 0;

    return {
      hasMeasure: hasWeight || hasDesi || hasDims,
      rawWeight: hasWeight ? rawWeight : null,
      rawDesi: hasDesi ? rawDesi : null,
      l: hasDims ? l : null,
      w: hasDims ? w : null,
      h: hasDims ? h : null
    };
  }

  function renderQuoteWaitingState() {
    lastQuoteResult = null;
    totalPriceEl.textContent = "— ₺";
    vehicleEl.textContent = "—";

    const isDoor = pickupMode === "door";
    const selectedOriginId = Number(originSelect?.value) || 8;
    const originObj = isDoor
      ? (allDistricts.find((item) => item.id === selectedOriginId && item.id !== 19) || { id: 8, name: "Bornova", distanceFromKonakKm: 10.8, latitude: 38.4697, longitude: 27.2138 })
      : null;
    const originText = isDoor && originObj ? originObj.name : "Konak Şube";

    if (quoteMode === "air") {
      const airCode = airSelect?.value || "IST";
      const cityName = formatAirCity(airCode);
      const previewEta = calculateDeliveryEstimateClient({
        distanceKm: 18.2,
        isExpress: Boolean(expressChk?.checked),
        vehicleType: coldChk?.checked ? "Refrigerated" : "Motorcycle",
        airCargoDestinationCode: airCode,
        isDoorPickup: isDoor,
        originDistrict: originObj
      });
      corridorBadge.textContent = `Hava Kargo · ${cityName}`;
      if (distanceLabelEl) distanceLabelEl.textContent = "Çıkış Aktarma";
      distanceEl.textContent = "Havalimanı · 18.2 km";
      etaEl.textContent = previewEta.estimatedDurationLabel;
      routeSummaryEl.textContent = `${originText} → Hava Kargo (${cityName}) · ${previewEta.dispatchNote}`;
      if (disclaimerEl) disclaimerEl.textContent = AIR_DISCLAIMER;
    } else {
      const selectedId = Number(districtSelect?.value) || 3;
      const d = allDistricts.find((item) => item.id === selectedId);
      const isDirectExp = isDoor && Boolean(expressChk?.checked) && Boolean(originObj && d);
      const shownKm = isDirectExp
        ? estimateRoadDistanceKmClient(originObj, d)
        : (d ? Number(d.distanceFromKonakKm) : 0);
      corridorBadge.textContent = d ? `${formatCorridor(d.corridor)} Koridoru` : "İzmir İçi";
      if (distanceLabelEl) {
        distanceLabelEl.textContent = isDirectExp ? "Direkt Mesafe" : (isDoor ? "Dağıtım Mesafesi" : "Şubeye Mesafe");
      }
      distanceEl.textContent = d ? `${shownKm.toFixed(1)} km` : "— km";
      if (d) {
        const maxKm = isDoor && originObj ? Math.max(Number(originObj.distanceFromKonakKm) || 0, shownKm) : shownKm;
        const previewVeh = recommendVehicleTypeClient({
          weightKg: 1,
          volumetricWeight: 1,
          packageType: selectedPkg,
          isColdChain: Boolean(coldChk?.checked),
          distanceKm: maxKm
        });
        const previewEta = calculateDeliveryEstimateClient({
          distanceKm: shownKm,
          isExpress: Boolean(expressChk?.checked),
          vehicleType: previewVeh,
          airCargoDestinationCode: null,
          isDoorPickup: isDoor,
          originDistrict: originObj,
          destinationDistrict: d
        });
        etaEl.textContent = previewEta.estimatedDurationLabel;
        routeSummaryEl.textContent = `${originText} → ${d.name} · ${previewEta.dispatchNote}`;
      } else {
        etaEl.textContent = "—";
        routeSummaryEl.textContent = "Ağırlık veya paket ölçüsü girdiğinde ücret anında hesaplanır.";
      }
      if (disclaimerEl) disclaimerEl.textContent = DEFAULT_DISCLAIMER;
    }

    breakdownList.innerHTML = `<li class="quote-breakdown-empty"><span>Fiyat dökümünü görmek için ağırlık (kg) veya paket ölçüsü girin.</span></li>`;
  }

  function buildPayload() {
    const m = readQuoteMeasures();
    const weightKg = m.rawWeight !== null ? Math.max(0.1, m.rawWeight) : 0.5;
    const volumetricWeight = m.rawDesi !== null ? Math.max(0.1, m.rawDesi) : null;
    const isDoor = pickupMode === "door";

    return {
      districtId: quoteMode === "izmir" ? (Number(districtSelect.value) || 1) : 19,
      airCargoDestinationCode: quoteMode === "air" ? (airSelect?.value || "IST") : null,
      packageType: selectedPkg,
      weightKg,
      volumetricWeight,
      lengthCm: m.l,
      widthCm: m.w,
      heightCm: m.h,
      isFragile: Boolean(fragileChk?.checked),
      isExpress: Boolean(expressChk?.checked),
      isColdChain: Boolean(coldChk?.checked),
      isDoorPickup: isDoor,
      originDistrictId: isDoor ? (Number(originSelect?.value) || 8) : null
    };
  }

  function renderQuote(data) {
    lastQuoteResult = data;
    totalPriceEl.textContent = formatCurrency(data.totalFee);
    const isAir = Boolean(data.airCargoDestinationCode);
    const isDoor = Boolean(data.isDoorPickup);
    const isDirectExp = isDoor && Boolean(data.isExpress) && !isAir;
    const airCity = isAir ? formatAirCity(data.airCargoDestinationCode) : "";
    const originText = isDoor && data.originDistrict ? data.originDistrict : "Konak Şube";
    const shownKm = Number(data.effectiveDistanceKm ?? data.distanceFromKonakKm) || 0;

    corridorBadge.textContent = isAir
      ? `Hava Kargo · ${airCity}`
      : `${data.corridorLabel} Koridoru`;

    const destLabel = isAir
      ? `Hava Kargo (${airCity})`
      : formatDistrictDisplay(data.district, data.districtId);
    const dispatchSuffix = data.dispatchNote ? ` · ${data.dispatchNote}` : "";
    routeSummaryEl.textContent = `${originText} → ${destLabel} · ${formatPackageType(data.packageType)} (${data.billableWeight} kg/desi)${dispatchSuffix}`;

    if (distanceLabelEl) {
      distanceLabelEl.textContent = isAir
        ? "Çıkış Aktarma"
        : (isDirectExp ? "Direkt Mesafe" : (isDoor ? "Dağıtım Mesafesi" : "Şubeye Mesafe"));
    }
    distanceEl.textContent = isAir
      ? `Havalimanı · ${shownKm.toFixed(1)} km`
      : `${shownKm.toFixed(1)} km`;
    etaEl.textContent = data.estimatedDurationLabel || `~${Number(data.estimatedDurationHours).toFixed(1)} saat`;
    vehicleEl.textContent = data.recommendedVehicleLabel || "—";
    if (disclaimerEl) {
      disclaimerEl.textContent = isAir ? AIR_DISCLAIMER : DEFAULT_DISCLAIMER;
    }

    const b = data.breakdown || {};
    const kmRateText = Number(b.distanceRatePerKm || 0).toFixed(1).replace(".", ",");
    const vehicleTag = b.vehicleLabel || "Araç";
    const baseLabel = b.isEnvelopeTariff
      ? "Evrak / Zarf açılış ücreti"
      : `Araç açılış ücreti (${vehicleTag})`;
    const distanceLabel = isAir
      ? `Havalimanı transferi (${shownKm.toFixed(1)} km × ${kmRateText} ₺)`
      : (b.isTieredDistance
        ? `Koridor mesafe ücreti (${shownKm.toFixed(1)} km · paylaşımlı)`
        : (data.isExpress
          ? `Özel anlık sevk (${shownKm.toFixed(1)} km × ${kmRateText} ₺)`
          : `Mesafe ücreti (${shownKm.toFixed(1)} km × ${kmRateText} ₺)`));
    const rows = [
      { label: baseLabel, val: b.baseFee },
      { label: distanceLabel, val: b.distanceFee }
    ];
    if (Number(b.pickupFee) > 0) {
      const originTag = b.originDistrictName ? ` (${b.originDistrictName})` : "";
      rows.push({ label: `Adresten alım${originTag}`, val: b.pickupFee });
    }
    rows.push({ label: `Ağırlık / Desi ücreti (${b.billableWeight} kg/desi · kademeli)`, val: b.volumeFee });
    if (Number(b.fragileFee) > 0) rows.push({ label: "Kırılacak özel koruma", val: b.fragileFee });
    if (Number(b.coldChainFee) > 0) rows.push({ label: "Soğuk zincir ısı kontrolü", val: b.coldChainFee });
    if (Number(b.airCargoFee) > 0) {
      const zoneSuffix = b.airCargoZoneLabel ? ` · ${b.airCargoZoneLabel}` : "";
      rows.push({ label: `Hava kargo navlunu (${airCity}${zoneSuffix})`, val: b.airCargoFee });
    }
    if (Number(b.expressExtraFee) > 0) rows.push({ label: "Ekspres öncelikli çıkış (+%30)", val: b.expressExtraFee });
    if (Number(b.fuelSurchargeFee) > 0) {
      const pct = Math.round(Number(b.fuelSurchargeRate || 0) * 1000) / 10;
      const pctText = String(pct).replace(".", ",");
      const dieselText = Number(b.dieselReferencePrice || PRICING_CONFIG.lockedDieselPrice);
      rows.push({ label: `Yakıt katkı payı (%${pctText} · ${dieselText} ₺/L)`, val: b.fuelSurchargeFee });
    }

    breakdownList.innerHTML = rows.map((row) => `
      <li>
        <span>${escapeHtml(row.label)}</span>
        <strong class="mono">${escapeHtml(formatCurrency(row.val))}</strong>
      </li>
    `).join("");
  }

  function clearQuoteErrors() {
    weightInput?.classList.remove("is-invalid");
    desiInput?.classList.remove("is-invalid");
    if (weightErrEl) weightErrEl.textContent = "";
    if (desiErrEl) desiErrEl.textContent = "";
  }

  function recomputeQuote() {
    clearQuoteErrors();
    const measures = readQuoteMeasures();
    if (!measures.hasMeasure) {
      renderQuoteWaitingState();
      return;
    }

    const fieldCheck = validatePackageMeasureClient(selectedPkg, {
      weightKg: measures.rawWeight,
      volumetricWeight: measures.rawDesi,
      lengthCm: measures.l,
      widthCm: measures.w,
      heightCm: measures.h
    });
    if (fieldCheck.weightKg) {
      weightInput?.classList.add("is-invalid");
      if (weightErrEl) weightErrEl.textContent = fieldCheck.weightKg;
    }
    if (fieldCheck.volumetricWeight) {
      desiInput?.classList.add("is-invalid");
      if (desiErrEl) desiErrEl.textContent = fieldCheck.volumetricWeight;
    }

    const result = calculateLocalQuote(buildPayload());
    if (result.error) {
      lastQuoteResult = null;
      totalPriceEl.textContent = "— ₺";
      vehicleEl.textContent = "—";
      corridorBadge.textContent = "—";
      distanceEl.textContent = "—";
      etaEl.textContent = "—";
      if (disclaimerEl) disclaimerEl.textContent = quoteMode === "air" ? AIR_DISCLAIMER : DEFAULT_DISCLAIMER;
      routeSummaryEl.textContent = result.error;
      breakdownList.innerHTML = `<li class="quote-breakdown-empty"><span style="color:var(--error-text);">${escapeHtml(result.error)}</span></li>`;
      return;
    }
    renderQuote(result);
  }

  triggerQuickQuoteFn = recomputeQuote;

  originSelect?.addEventListener("change", recomputeQuote);
  districtSelect.addEventListener("change", recomputeQuote);
  airSelect?.addEventListener("change", recomputeQuote);
  weightInput?.addEventListener("input", recomputeQuote);
  desiInput?.addEventListener("input", recomputeQuote);
  [fragileChk, expressChk, coldChk].forEach((chk) => chk?.addEventListener("change", recomputeQuote));

  // İlk yüklemede limit ipuçlarını ve temiz bekleme durumunu göster
  syncQuotePackageLimits();
  renderQuoteWaitingState();

  // Teklif bilgilerini Velo AI metin kutusuna doğal bir başlangıç cümlesiyle aktar
  toAiBtn?.addEventListener("click", () => {
    const measures = readQuoteMeasures();
    if (measures.hasMeasure) {
      const check = calculateLocalQuote(buildPayload());
      if (check.error) {
        showToast(check.error, "error");
        (weightInput?.classList.contains("is-invalid") ? weightInput : desiInput)?.focus();
        return;
      }
    }
    const payload = buildPayload();
    const aiTextarea = document.getElementById("ai-prompt-input");
    const selectedDistrictObj = allDistricts.find((item) => item.id === payload.districtId);
    const targetName = quoteMode === "air"
      ? formatAirCity(payload.airCargoDestinationCode)
      : (lastQuoteResult?.district || selectedDistrictObj?.name || "İzmir");

    const extras = [];
    if (payload.isExpress) extras.push("ekspres");
    if (payload.isFragile) extras.push("kırılacak");
    if (payload.isColdChain) extras.push("soğuk zincir");
    const extraText = extras.length > 0 ? ` (${extras.join(", ")})` : "";

    const measureParts = [];
    if (measures.rawWeight !== null) measureParts.push(`${measures.rawWeight} kg`);
    if (measures.rawDesi !== null) measureParts.push(`${measures.rawDesi} desi`);
    const measureText = measureParts.length > 0 ? `${measureParts.join(", ")} ` : "";

    const modePhrase = quoteMode === "air" ? "uçak kargo ile " : "";
    const pkgLabel = formatPackageType(payload.packageType).toLowerCase("tr-TR");
    const originDistrictObj = payload.isDoorPickup
      ? allDistricts.find((item) => item.id === payload.originDistrictId)
      : null;
    const pickupPhrase = payload.isDoorPickup && originDistrictObj
      ? `${originDistrictObj.name} adresimden alınsın; `
      : "Şubeye elden teslim edeceğim; ";
    const starterSentence = `${pickupPhrase}${targetName} için ${modePhrase}${measureText}${pkgLabel} göndereceğim${extraText}. `;

    if (typeof switchComposerModeFn === "function") switchComposerModeFn("ai");
    document.getElementById("ai-bulk-panel")?.classList.add("hidden");
    document.getElementById("ai-missing-card")?.classList.add("hidden");
    document.getElementById("ai-detected-summary")?.classList.add("hidden");
    if (aiTextarea) {
      aiTextarea.value = starterSentence;
      aiTextarea.focus();
      aiTextarea.setSelectionRange(starterSentence.length, starterSentence.length);
    }
    document.getElementById("how-it-works")?.scrollIntoView({ behavior: "smooth", block: "start" });
    showToast("Teklif bilgileri Velo AI kutusuna eklendi; gönderici, alıcı, adres ve ürünü devamına yazabilirsiniz.", "success");
  });

  // Teklif bilgilerini Klasik Forma aktar
  toManualBtn?.addEventListener("click", () => {
    const measures = readQuoteMeasures();
    if (measures.hasMeasure) {
      const check = calculateLocalQuote(buildPayload());
      if (check.error) {
        showToast(check.error, "error");
        (weightInput?.classList.contains("is-invalid") ? weightInput : desiInput)?.focus();
        return;
      }
    }
    const payload = {
      ...buildPayload(),
      weightKg: measures.rawWeight,
      volumetricWeight: measures.rawDesi
    };
    if (typeof prefillManualFromQuoteFn === "function") {
      prefillManualFromQuoteFn(quoteMode, payload);
    }
    if (typeof switchComposerModeFn === "function") switchComposerModeFn("manual");
    document.getElementById("how-it-works")?.scrollIntoView({ behavior: "smooth", block: "start" });
    showToast("Teklif detayları manuel gönderi formuna aktarıldı.", "success");
  });
}

/* --------------------------------------------------------------------------
   6C. VELO AI / KLASİK GÖNDERİ FORMU GEÇİŞİ & MANUEL GÖNDERİ TALEBİ
   -------------------------------------------------------------------------- */
function initComposerModeAndManualForm() {
  const aiPanel = document.getElementById("composer-panel-ai");
  const manualPanel = document.getElementById("composer-panel-manual");
  const aiSwitchManualBtn = document.getElementById("ai-switch-manual-btn");
  const openManualSubtleBtn = document.getElementById("open-manual-subtle-btn");
  const backToAiBtn = document.getElementById("back-to-ai-btn");

  const form = document.getElementById("manual-shipment-form");
  const manPickupSwitch = document.getElementById("man-pickup-switch");
  const manPickupDoorBtn = document.getElementById("man-pickup-door");
  const manPickupBranchBtn = document.getElementById("man-pickup-branch");
  const manPickupPanel = document.getElementById("man-pickup-panel");
  const manOriginSelect = document.getElementById("man-origin-district");
  const manPickupAddressInput = document.getElementById("man-pickup-address");
  const deliveryModeSelect = document.getElementById("man-delivery-mode");
  const districtWrap = document.getElementById("man-district-wrap");
  const districtSelect = document.getElementById("man-district");
  const airWrap = document.getElementById("man-air-wrap");
  const airSelect = document.getElementById("man-air-code");
  const pkgSelect = document.getElementById("man-pkg-type");
  const weightInput = document.getElementById("man-weight");
  const desiInput = document.getElementById("man-desi");
  const manDimToggleBtn = document.getElementById("man-dim-toggle");
  const manDimsBox = document.getElementById("man-dims-box");
  const manLenInput = document.getElementById("man-len");
  const manWidInput = document.getElementById("man-wid");
  const manHeiInput = document.getElementById("man-hei");
  const fragileChk = document.getElementById("man-fragile");
  const expressChk = document.getElementById("man-express");
  const coldChk = document.getElementById("man-cold");
  const liveFeeEl = document.getElementById("man-live-fee");
  const submitBtn = document.getElementById("manual-submit-btn");

  if (!form) return;

  let manualFormOpenedAt = Date.now();
  let manPickupMode = "door";

  function setManualPickupMode(nextPickup) {
    manPickupMode = nextPickup === "branch" ? "branch" : "door";
    const isDoor = manPickupMode === "door";
    manPickupSwitch?.setAttribute("data-active-index", isDoor ? "0" : "1");
    manPickupDoorBtn?.classList.toggle("is-active", isDoor);
    manPickupBranchBtn?.classList.toggle("is-active", !isDoor);
    manPickupPanel?.classList.toggle("hidden", !isDoor);
    if (manPickupAddressInput) {
      manPickupAddressInput.required = isDoor;
      if (!isDoor) {
        manPickupAddressInput.classList.remove("is-invalid");
        const pErr = document.getElementById("err-man-pickupAddress");
        if (pErr) pErr.textContent = "";
      }
    }
    updateManualFeePreview();
  }

  manPickupDoorBtn?.addEventListener("click", () => setManualPickupMode("door"));
  manPickupBranchBtn?.addEventListener("click", () => setManualPickupMode("branch"));
  manOriginSelect?.addEventListener("change", updateManualFeePreview);

  function switchMode(mode) {
    const isManual = mode === "manual";
    aiPanel?.classList.toggle("hidden", isManual);
    manualPanel?.classList.toggle("hidden", !isManual);

    if (isManual) {
      manualFormOpenedAt = Date.now();
      updateManualFeePreview();
    }
  }

  switchComposerModeFn = switchMode;

  const aiDraftBox = document.getElementById("man-ai-draft-box");
  const aiDraftTextEl = document.getElementById("man-ai-draft-text");
  const aiDraftCloseBtn = document.getElementById("man-ai-draft-close");
  aiDraftCloseBtn?.addEventListener("click", () => aiDraftBox?.classList.add("hidden"));

  // Velo AI yoğun / zaman aşımına uğradığında metni tarayıcıda anında ayrıştırıp kayıpsız manuel forma aktarır
  function parseDraftFromAiText(raw) {
    const text = String(raw || "").trim();
    const out = {};
    if (!text) return out;
    const norm = normalizeTrSearch(text);

    // 1) E-posta
    const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    if (emailMatch) out.recipientEmail = emailMatch[0].toLowerCase();

    // 2) Telefonlar (TR 05xx / 02xx / +90)
    const phones = [...text.matchAll(/(?:\+?90\s*)?0?\s*(?:5\d{2}|2\d{2}|3\d{2}|4\d{2})[\s.-]*\d{3}[\s.-]*\d{2}[\s.-]*\d{2}/g)]
      .map((m) => m[0].replace(/\s+/g, " ").trim());
    if (phones.length >= 1) out.senderPhone = phones[0];
    if (phones.length >= 2) out.recipientPhone = phones[1];

    // 3) Etiketli alanlar (gönderici:, alıcı:, adres:, ürün/içerik:)
    const grabLabel = (pattern) => {
      const m = text.match(pattern);
      return m && m[1] ? m[1].replace(/[.,;\s]+$/, "").trim() : "";
    };
    const lblSender = grabLabel(/(?:gönderici|gonderici)\s*:\s*([^,\n;()]+)/i);
    const lblRecipient = grabLabel(/(?:alıcı|alici)\s*:\s*([^,\n;()]+)/i);
    const lblAddress = grabLabel(/(?:adres|teslimat adresi)\s*:\s*([^;\n]+)/i);
    const lblContent = grabLabel(/(?:ürün|urun|içerik|icerik)\s*:\s*([^,\n;]+)/i);

    if (lblSender) out.senderName = lblSender;
    else {
      const benMatch = text.match(/\bben\s+([A-ZÇĞİÖŞÜ][a-zçğıöşü]+(?:\s+[A-ZÇĞİÖŞÜ][a-zçğıöşü]+){1,2})/);
      if (benMatch) out.senderName = benMatch[1].trim();
    }
    if (lblRecipient) out.recipientName = lblRecipient;
    else {
      const recMatch = text.match(/([A-ZÇĞİÖŞÜ][a-zçğıöşü]+(?:\s+[A-ZÇĞİÖŞÜ][a-zçğıöşü]+){1,2})['’](?:a|e|ya|ye)\b/);
      if (recMatch) out.recipientName = recMatch[1].trim();
    }
    if (lblAddress) out.streetAddress = lblAddress;
    if (lblContent) out.contentDescription = lblContent;

    // 4) Ağırlık & Desi & Paket Tipi
    const kgMatch = text.match(/(\d+(?:[.,]\d+)?)\s*(?:kg|kilo|kilogram)\b/i);
    if (kgMatch) out.weightKg = Number(kgMatch[1].replace(",", "."));
    const desiMatch = text.match(/(\d+(?:[.,]\d+)?)\s*desi\b/i);
    if (desiMatch) out.volumetricWeight = Number(desiMatch[1].replace(",", "."));

    if (/\bpalet\b/i.test(norm)) out.packageType = "Pallet";
    else if (/\bzarf\b|\bevrak\b|\bbelge\b|\bsozlesme\b/i.test(norm)) out.packageType = "Envelope";
    else out.packageType = "Box";

    // 5) Özel taşıma bayrakları
    out.isFragile = /kirilacak|kirilgan|cam|porselen|seramik|laptop|bilgisayar|ekran|monitor/.test(norm);
    out.isExpress = /\bacil\b|\bekspres\b|\bexpress\b|\bhizli\b|\bayni gun\b/.test(norm);
    out.isColdChain = /soguk zincir|frigorifik|\bilac\b|\basi\b|medikal|numune|dondurulmus/.test(norm);

    // 6) Hava Kargo şehir kontrolü
    const airCityMap = [
      ["istanbul", "IST"], ["ankara", "ESB"], ["antalya", "AYT"],
      ["adana", "COV"], ["mersin", "COV"], ["trabzon", "TZX"],
      ["gaziantep", "GZT"], ["diyarbakir", "DIY"], ["kayseri", "ASR"],
      ["samsun", "SZF"], ["bodrum", "BJV"], ["dalaman", "DLM"],
      ["van", "VAN"], ["erzurum", "ERZ"]
    ];
    for (const [cityKey, iata] of airCityMap) {
      if (new RegExp(`\\b${cityKey}`, "i").test(norm)) {
        out.airCargoDestinationCode = iata;
        break;
      }
    }

    // 7) İzmir ilçeleri & bilindik semt eşleşmeleri
    const districtMentions = [];
    const izmirOnly = allDistricts.filter((d) => d.id !== 19);
    izmirOnly.forEach((d) => {
      const key = normalizeTrSearch(d.name);
      const idx = norm.indexOf(key);
      if (idx >= 0) districtMentions.push({ id: d.id, idx, key });
    });
    const semtAliases = [
      ["bostanli", 3], ["mavisehir", 3], ["alsancak", 1], ["goztepe", 1],
      ["hatay", 1], ["sirinyer", 7], ["ozkanlar", 8], ["alacati", 30]
    ];
    semtAliases.forEach(([alias, id]) => {
      const idx = norm.indexOf(alias);
      if (idx >= 0 && !districtMentions.some((m) => m.id === id)) {
        districtMentions.push({ id, idx, key: alias });
      }
    });
    districtMentions.sort((a, b) => a.idx - b.idx);

    const wantsDoorPickup = /evimden|ofisten|kapidan|adresten al|kurye gelsin|tesisimizden|subeden degil|['’]dan\s|['’]den\s|\bdan\s/.test(norm);
    out.isDoorPickup = wantsDoorPickup;

    if (out.airCargoDestinationCode) {
      if (wantsDoorPickup && districtMentions.length > 0) {
        out.originDistrictId = districtMentions[0].id;
      }
    } else if (districtMentions.length >= 2 && wantsDoorPickup) {
      out.originDistrictId = districtMentions[0].id;
      out.districtId = districtMentions[districtMentions.length - 1].id;
    } else if (districtMentions.length >= 1) {
      out.districtId = districtMentions[districtMentions.length - 1].id;
      if (wantsDoorPickup) out.originDistrictId = districtMentions[0].id;
    }

    return out;
  }

  transferAiPromptToManualFn = (rawText) => {
    const cleanedText = String(rawText || "").trim();
    const draft = parseDraftFromAiText(cleanedText);

    const setIf = (id, val) => {
      const el = document.getElementById(id);
      if (el && val !== undefined && val !== null && String(val).trim() !== "") {
        el.value = String(val);
        el.classList.remove("is-invalid");
        const fieldKey = Object.entries(FIELD_INPUT_MAP).find(([, inputId]) => inputId === id)?.[0];
        if (fieldKey) {
          const errSpan = document.getElementById(`err-man-${fieldKey}`);
          if (errSpan) errSpan.textContent = "";
        }
      }
    };

    setIf("man-sender-name", draft.senderName);
    setIf("man-sender-phone", draft.senderPhone);
    setIf("man-recipient-name", draft.recipientName);
    setIf("man-recipient-phone", draft.recipientPhone);
    setIf("man-recipient-email", draft.recipientEmail);
    setIf("man-address", draft.streetAddress);
    setIf("man-content", draft.contentDescription);

    if (draft.packageType && pkgSelect) pkgSelect.value = draft.packageType;
    if (draft.weightKg && weightInput) weightInput.value = String(draft.weightKg);
    if (draft.volumetricWeight && desiInput) desiInput.value = String(draft.volumetricWeight);
    if (fragileChk && typeof draft.isFragile === "boolean") fragileChk.checked = draft.isFragile;
    if (expressChk && typeof draft.isExpress === "boolean") expressChk.checked = draft.isExpress;
    if (coldChk && typeof draft.isColdChain === "boolean") coldChk.checked = draft.isColdChain;

    setManualPickupMode(draft.isDoorPickup ? "door" : "branch");
    if (draft.isDoorPickup && draft.originDistrictId && manOriginSelect) {
      manOriginSelect.value = String(draft.originDistrictId);
    }

    if (draft.airCargoDestinationCode) {
      if (deliveryModeSelect) deliveryModeSelect.value = "air";
      if (airSelect) airSelect.value = draft.airCargoDestinationCode;
    } else if (draft.districtId) {
      if (deliveryModeSelect) deliveryModeSelect.value = "izmir";
      if (districtSelect) districtSelect.value = String(draft.districtId);
    }

    syncDeliveryModeUi();
    syncManualPackageLimits();
    updateManualFeePreview();

    if (aiDraftBox && aiDraftTextEl) {
      if (cleanedText) {
        aiDraftTextEl.textContent = cleanedText;
        aiDraftBox.classList.remove("hidden");
      } else {
        aiDraftBox.classList.add("hidden");
      }
    }

    switchMode("manual");
    manualFormOpenedAt = Date.now() - 4000;
    const firstEmpty = [
      "man-sender-name", "man-sender-phone", "man-recipient-name",
      "man-recipient-phone", "man-recipient-email", "man-address", "man-content"
    ].map((id) => document.getElementById(id)).find((el) => el && !el.value.trim());
    (firstEmpty || document.getElementById("man-sender-name"))?.focus();

    if (cleanedText) {
      showToast("Yazdığın bilgiler kaybolmadan manuel forma aktarıldı.", "success");
    }
  };

  function openManualAndFocus() {
    const aiText = document.getElementById("ai-prompt-input")?.value?.trim() || "";
    if (aiText && typeof transferAiPromptToManualFn === "function") {
      transferAiPromptToManualFn(aiText);
      return;
    }
    aiDraftBox?.classList.add("hidden");
    switchMode("manual");
    document.getElementById("man-sender-name")?.focus();
  }

  aiSwitchManualBtn?.addEventListener("click", openManualAndFocus);
  openManualSubtleBtn?.addEventListener("click", openManualAndFocus);
  backToAiBtn?.addEventListener("click", () => {
    switchMode("ai");
    document.getElementById("ai-prompt-input")?.focus();
  });

  manDimToggleBtn?.addEventListener("click", () => {
    const nowHidden = manDimsBox?.classList.toggle("hidden");
    if (manDimToggleBtn) {
      manDimToggleBtn.textContent = nowHidden ? "Ölçüden hesapla" : "Ölçüleri gizle";
    }
    updateManualFeePreview();
  });

  function recalcManualDesiFromDims() {
    const l = Number(manLenInput?.value);
    const w = Number(manWidInput?.value);
    const h = Number(manHeiInput?.value);
    if (l > 0 && w > 0 && h > 0) {
      const desi = Math.max(0.5, Math.round(((l * w * h) / 3000) * 100) / 100);
      if (desiInput) {
        desiInput.value = String(desi);
        desiInput.classList.remove("is-invalid");
      }
      const errSpan = document.getElementById("err-man-volumetricWeight");
      if (errSpan) errSpan.textContent = "";
    }
    validateManualMeasureInline(false);
    updateManualFeePreview();
  }

  [manLenInput, manWidInput, manHeiInput].forEach((el) =>
    el?.addEventListener("input", recalcManualDesiFromDims)
  );

  const manPkgLimitHintEl = document.getElementById("man-pkg-limit-hint");

  function syncManualPackageLimits() {
    const limits = getPackageLimits(pkgSelect?.value || "Box");
    if (manPkgLimitHintEl) manPkgLimitHintEl.textContent = limits.hint;
    if (weightInput) weightInput.max = String(limits.maxWeight);
    if (desiInput) desiInput.max = String(limits.maxDesi);
    if (manLenInput) manLenInput.max = String(limits.maxDimCm);
    if (manWidInput) manWidInput.max = String(limits.maxDimCm);
    if (manHeiInput) manHeiInput.max = String(limits.maxDimCm);
  }

  function validateManualMeasureInline(requireWeight = false) {
    const pkg = pkgSelect?.value || "Box";
    const rawWeight = Number(weightInput?.value);
    const rawDesi = Number(desiInput?.value);
    const hasWeight = weightInput?.value?.trim() !== "" && Number.isFinite(rawWeight);
    const hasDesi = desiInput?.value?.trim() !== "" && Number.isFinite(rawDesi) && rawDesi > 0;
    const dimsVisible = Boolean(manDimsBox && !manDimsBox.classList.contains("hidden"));
    const l = dimsVisible ? Number(manLenInput?.value) : 0;
    const w = dimsVisible ? Number(manWidInput?.value) : 0;
    const h = dimsVisible ? Number(manHeiInput?.value) : 0;

    const check = validatePackageMeasureClient(pkg, {
      weightKg: hasWeight ? rawWeight : (requireWeight ? 0 : null),
      volumetricWeight: hasDesi ? rawDesi : null,
      lengthCm: l,
      widthCm: w,
      heightCm: h
    });

    const wErr = document.getElementById("err-man-weightKg");
    const dErr = document.getElementById("err-man-volumetricWeight");
    if (weightInput) weightInput.classList.toggle("is-invalid", Boolean(check.weightKg));
    if (wErr) wErr.textContent = check.weightKg;
    if (desiInput) desiInput.classList.toggle("is-invalid", Boolean(check.volumetricWeight));
    if (dErr) dErr.textContent = check.volumetricWeight;
    return check;
  }

  function syncDeliveryModeUi() {
    const isAir = deliveryModeSelect?.value === "air";
    districtWrap?.classList.toggle("hidden", isAir);
    airWrap?.classList.toggle("hidden", !isAir);
    syncManualPackageLimits();
    updateManualFeePreview();
  }

  deliveryModeSelect?.addEventListener("change", syncDeliveryModeUi);

  prefillManualFromQuoteFn = (mode, payload) => {
    setManualPickupMode(payload.isDoorPickup ? "door" : "branch");
    if (payload.isDoorPickup && manOriginSelect && payload.originDistrictId) {
      manOriginSelect.value = String(payload.originDistrictId);
    }
    if (deliveryModeSelect) deliveryModeSelect.value = mode === "air" ? "air" : "izmir";
    if (mode === "air" && airSelect && payload.airCargoDestinationCode) {
      airSelect.value = payload.airCargoDestinationCode;
    } else if (districtSelect && payload.districtId) {
      districtSelect.value = String(payload.districtId);
    }
    if (pkgSelect && payload.packageType) pkgSelect.value = payload.packageType;
    if (weightInput) weightInput.value = payload.weightKg ? String(payload.weightKg) : "";
    if (desiInput) desiInput.value = payload.volumetricWeight ? String(payload.volumetricWeight) : "";
    if (fragileChk) fragileChk.checked = Boolean(payload.isFragile);
    if (expressChk) expressChk.checked = Boolean(payload.isExpress);
    if (coldChk) coldChk.checked = Boolean(payload.isColdChain);
    syncDeliveryModeUi();
    validateManualMeasureInline(false);
  };

  function updateManualFeePreview() {
    if (!liveFeeEl) return;
    const rawWeight = Number(weightInput?.value);
    const rawDesi = Number(desiInput?.value);
    const hasWeight = Number.isFinite(rawWeight) && rawWeight > 0;
    const hasDesi = Number.isFinite(rawDesi) && rawDesi > 0;
    if (!hasWeight && !hasDesi) {
      liveFeeEl.textContent = "— ₺";
      return;
    }

    const isAir = deliveryModeSelect?.value === "air";
    const isDoor = manPickupMode === "door";
    const result = calculateLocalQuote({
      districtId: isAir ? 19 : (Number(districtSelect?.value) || 3),
      airCargoDestinationCode: isAir ? (airSelect?.value || "IST") : null,
      packageType: pkgSelect?.value || "Box",
      weightKg: hasWeight ? Math.max(0.1, rawWeight) : 0.5,
      volumetricWeight: hasDesi ? Math.max(0.1, rawDesi) : null,
      isFragile: Boolean(fragileChk?.checked),
      isExpress: Boolean(expressChk?.checked),
      isColdChain: Boolean(coldChk?.checked),
      isDoorPickup: isDoor,
      originDistrictId: isDoor ? (Number(manOriginSelect?.value) || 8) : null
    });

    liveFeeEl.textContent = result.error ? "— ₺" : formatCurrency(result.totalFee);
  }

  pkgSelect?.addEventListener("change", () => {
    syncManualPackageLimits();
    validateManualMeasureInline(false);
    updateManualFeePreview();
  });
  [districtSelect, airSelect, fragileChk, expressChk, coldChk].forEach((el) =>
    el?.addEventListener("change", updateManualFeePreview)
  );
  [weightInput, desiInput].forEach((el) =>
    el?.addEventListener("input", () => {
      validateManualMeasureInline(false);
      updateManualFeePreview();
    })
  );
  syncManualPackageLimits();
  setManualPickupMode("door");

  const FIELD_INPUT_MAP = {
    senderName: "man-sender-name",
    senderPhone: "man-sender-phone",
    recipientName: "man-recipient-name",
    recipientPhone: "man-recipient-phone",
    recipientEmail: "man-recipient-email",
    districtId: "man-district",
    pickupAddress: "man-pickup-address",
    streetAddress: "man-address",
    contentDescription: "man-content",
    weightKg: "man-weight",
    volumetricWeight: "man-desi",
    customerNote: "man-note"
  };

  function clearManualFieldErrors() {
    Object.entries(FIELD_INPUT_MAP).forEach(([key, inputId]) => {
      document.getElementById(inputId)?.classList.remove("is-invalid");
      const errSpan = document.getElementById(`err-man-${key}`);
      if (errSpan) errSpan.textContent = "";
    });
  }

  // Yazarken ilgili alan hatasını temizle
  Object.entries(FIELD_INPUT_MAP).forEach(([key, inputId]) => {
    if (key === "weightKg" || key === "volumetricWeight") return;
    const el = document.getElementById(inputId);
    el?.addEventListener("input", () => {
      el.classList.remove("is-invalid");
      const errSpan = document.getElementById(`err-man-${key}`);
      if (errSpan) errSpan.textContent = "";
    });
  });

  // Tekli / Toplu Gönderi Switch'i (Varsayılan: Tekli — mevcut tekli akışa dokunmaz)
  const MANUAL_BULK_MAX = 10;
  const entryModeSwitch = document.getElementById("man-entry-mode-switch");
  const modeSingleBtn = document.getElementById("man-mode-single-btn");
  const modeBulkBtn = document.getElementById("man-mode-bulk-btn");
  const modeBulkCountPill = document.getElementById("man-mode-bulk-count");
  const bulkModeHint = document.getElementById("man-bulk-mode-hint");
  const bulkAddBtn = document.getElementById("man-bulk-add-btn");
  const bulkQueuePanel = document.getElementById("man-bulk-queue-panel");
  const bulkQueueBadge = document.getElementById("man-bulk-queue-badge");
  const bulkClearBtn = document.getElementById("man-bulk-clear-btn");
  const bulkEmptyHint = document.getElementById("man-bulk-empty-hint");
  const bulkQueueListEl = document.getElementById("man-bulk-queue-list");
  const bulkProgressEl = document.getElementById("man-bulk-progress");
  const bulkProgressTextEl = document.getElementById("man-bulk-progress-text");
  const bulkTotalFeeEl = document.getElementById("man-bulk-total-fee");
  const bulkSubmitBtn = document.getElementById("man-bulk-submit-btn");
  const bulkResultPanel = document.getElementById("man-bulk-result-panel");
  const bulkResultTitle = document.getElementById("man-bulk-result-title");
  const bulkResultSub = document.getElementById("man-bulk-result-sub");
  const bulkResultList = document.getElementById("man-bulk-result-list");
  const bulkFailedList = document.getElementById("man-bulk-failed-list");
  const bulkCopyCodesBtn = document.getElementById("man-bulk-copy-codes-btn");
  const bulkResultCloseBtn = document.getElementById("man-bulk-result-close-btn");

  let manualEntryMode = "single";
  let manualBulkQueue = [];
  let manualBulkSubmitting = false;
  let manualBulkCreatedCodes = [];

  function setManualEntryMode(nextMode) {
    manualEntryMode = nextMode === "bulk" ? "bulk" : "single";
    const isBulk = manualEntryMode === "bulk";
    clearManualFieldErrors();
    if (!validateKvkkConsent("man-kvkk-consent", "err-man-kvkk")) return;
    entryModeSwitch?.setAttribute("data-active-index", isBulk ? "1" : "0");
    modeSingleBtn?.classList.toggle("is-active", !isBulk);
    modeBulkBtn?.classList.toggle("is-active", isBulk);
    bulkModeHint?.classList.toggle("hidden", !isBulk);
    submitBtn?.classList.toggle("hidden", isBulk);
    bulkAddBtn?.classList.toggle("hidden", !isBulk);
    bulkQueuePanel?.classList.toggle("hidden", !isBulk);
    bulkResultPanel?.classList.add("hidden");
    renderManualBulkQueue();
  }

  modeSingleBtn?.addEventListener("click", () => {
    if (!manualBulkSubmitting) setManualEntryMode("single");
  });
  modeBulkBtn?.addEventListener("click", () => {
    if (!manualBulkSubmitting) setManualEntryMode("bulk");
  });

  function renderManualBulkQueue() {
    const count = manualBulkQueue.length;
    if (modeBulkCountPill) modeBulkCountPill.textContent = `${count}/${MANUAL_BULK_MAX}`;
    if (bulkQueueBadge) bulkQueueBadge.textContent = `${count} / ${MANUAL_BULK_MAX}`;
    bulkClearBtn?.classList.toggle("hidden", count === 0 || manualBulkSubmitting);
    bulkEmptyHint?.classList.toggle("hidden", count > 0);
    bulkQueueListEl?.classList.toggle("hidden", count === 0);

    const totalFee = manualBulkQueue.reduce((sum, item) => sum + (Number(item.estimatedFee) || 0), 0);
    if (bulkTotalFeeEl) bulkTotalFeeEl.textContent = formatCurrency(totalFee);
    if (bulkSubmitBtn) {
      bulkSubmitBtn.disabled = count === 0 || manualBulkSubmitting;
      bulkSubmitBtn.textContent = count > 0 ? `Tümünü Oluştur (${count})` : "Tümünü Oluştur";
    }
    if (bulkAddBtn) {
      bulkAddBtn.disabled = count >= MANUAL_BULK_MAX || manualBulkSubmitting;
    }

    if (!bulkQueueListEl) return;
    bulkQueueListEl.innerHTML = "";

    manualBulkQueue.forEach((entry, idx) => {
      const li = document.createElement("li");
      li.className = "bulk-queue-item";
      const destText = entry.payload.airCargoDestinationCode
        ? `Hava Kargo → ${formatAirCity(entry.payload.airCargoDestinationCode)}`
        : entry.districtLabel;
      li.innerHTML = `
        <div class="bulk-queue-main">
          <div class="bulk-queue-top">
            <span class="bulk-queue-idx mono">${idx + 1}</span>
            <strong>${escapeHtml(entry.payload.recipientName)}</strong>
            <span class="badge">${escapeHtml(destText)}</span>
          </div>
          <div class="bulk-queue-meta">
            ${escapeHtml(entry.payload.contentDescription)} · ${escapeHtml(formatPackageType(entry.payload.packageType))} · ${entry.payload.weightKg} kg · ${escapeHtml(entry.payload.recipientEmail)}
          </div>
        </div>
        <div class="bulk-queue-right">
          <span class="bulk-queue-fee mono">${entry.estimatedFee > 0 ? formatCurrency(entry.estimatedFee) : "—"}</span>
          <button type="button" class="bulk-remove-btn" data-remove-idx="${idx}" aria-label="Gönderiyi listeden sil" title="Listeden sil" ${manualBulkSubmitting ? "disabled" : ""}>×</button>
        </div>
      `;
      li.querySelector(".bulk-remove-btn")?.addEventListener("click", () => {
        if (manualBulkSubmitting) return;
        manualBulkQueue.splice(idx, 1);
        renderManualBulkQueue();
      });
      bulkQueueListEl.appendChild(li);
    });
  }

  function validateAndBuildManualQueueItem() {
    clearManualFieldErrors();
    if (!validateKvkkConsent("man-kvkk-consent", "err-man-kvkk")) return;
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    const measureCheck = validateManualMeasureInline(true);
    if (measureCheck.summary) {
      showToast(measureCheck.summary, "error");
      (measureCheck.weightKg ? weightInput : desiInput)?.focus();
      return null;
    }

    const isAir = deliveryModeSelect?.value === "air";
    const isDoor = manPickupMode === "door";

    const senderName = document.getElementById("man-sender-name").value.trim();
    const senderPhone = document.getElementById("man-sender-phone").value.trim();
    const recipientName = document.getElementById("man-recipient-name").value.trim();
    const recipientPhone = document.getElementById("man-recipient-phone").value.trim();
    const recipientEmail = document.getElementById("man-recipient-email").value.trim();
    const streetAddress = document.getElementById("man-address").value.trim();
    const contentDescription = document.getElementById("man-content").value.trim();
    const pickupAddress = manPickupAddressInput?.value.trim() || "";

    const quickErrors = {};
    if (senderName.length < 3) quickErrors.senderName = "Gönderici ad soyad / firma adı girin.";
    if (senderPhone.replace(/\D/g, "").length < 10) quickErrors.senderPhone = "Geçerli TR telefon numarası girin.";
    if (recipientName.length < 3) quickErrors.recipientName = "Alıcı ad soyad / firma adı girin.";
    if (recipientPhone.replace(/\D/g, "").length < 10) quickErrors.recipientPhone = "Geçerli TR telefon numarası girin.";
    if (!emailRegex.test(recipientEmail)) quickErrors.recipientEmail = "Teslimat PIN kodu için geçerli alıcı e-postası girin.";
    if (isDoor && pickupAddress.length < 5) quickErrors.pickupAddress = "Adresten alım için açık alım adresini en az 5 karakter girin.";
    if (streetAddress.length < 5) quickErrors.streetAddress = "Açık teslimat adresini girin.";
    if (contentDescription.length < 2) quickErrors.contentDescription = "Paket içeriğindeki somut ürünü yazın.";

    if (Object.keys(quickErrors).length > 0) {
      let firstInvalid = null;
      Object.entries(quickErrors).forEach(([key, msg]) => {
        const inputEl = document.getElementById(FIELD_INPUT_MAP[key]);
        if (inputEl) {
          inputEl.classList.add("is-invalid");
          firstInvalid ??= inputEl;
        }
        const errSpan = document.getElementById(`err-man-${key}`);
        if (errSpan) errSpan.textContent = msg;
      });
      firstInvalid?.focus();
      showToast("Listeye eklemek için işaretli alanları doldurun.", "error");
      return null;
    }

    const districtId = isAir ? 19 : (Number(districtSelect?.value) || null);
    const originDistrictId = isDoor ? (Number(manOriginSelect?.value) || 8) : null;
    const airCargoCode = isAir ? (airSelect?.value || "IST") : null;
    const weightKg = Number(weightInput?.value) || 0;
    const volumetricWeight = Number(desiInput?.value) || Math.max(0.5, weightKg);

    const quote = calculateLocalQuote({
      districtId: districtId || 3,
      airCargoDestinationCode: airCargoCode,
      packageType: pkgSelect?.value || "Box",
      weightKg,
      volumetricWeight,
      isFragile: Boolean(fragileChk?.checked),
      isExpress: Boolean(expressChk?.checked),
      isColdChain: Boolean(coldChk?.checked),
      isDoorPickup: isDoor,
      originDistrictId
    });

    const selectedDistrictObj = allDistricts.find((d) => d.id === districtId);

    return {
      districtLabel: selectedDistrictObj ? formatDistrictDisplay(selectedDistrictObj.name, selectedDistrictObj.id) : "İzmir",
      estimatedFee: quote.error ? 0 : (Number(quote.totalFee) || 0),
      payload: {
        senderName,
        senderPhone,
        recipientName,
        recipientPhone,
        recipientEmail,
        districtId,
        airCargoDestinationCode: airCargoCode,
        isDoorPickup: isDoor,
        originDistrictId,
        pickupAddress: isDoor ? pickupAddress : null,
        streetAddress,
        contentDescription,
        packageType: pkgSelect?.value || "Box",
        weightKg,
        volumetricWeight,
        isFragile: Boolean(fragileChk?.checked),
        isExpress: Boolean(expressChk?.checked),
        isColdChain: Boolean(coldChk?.checked),
        customerNote: document.getElementById("man-note").value.trim() || null,
        website: document.getElementById("man-website")?.value || "",
        fillDurationMs: Math.max(3000, Date.now() - manualFormOpenedAt)
      }
    };
  }

  function addCurrentFormToBulkQueue() {
    if (manualBulkSubmitting) return;
    if (manualBulkQueue.length >= MANUAL_BULK_MAX) {
      showToast(`Manuel toplu kuyrukta en fazla ${MANUAL_BULK_MAX} gönderi bulunabilir.`, "error");
      return;
    }

    const item = validateAndBuildManualQueueItem();
    if (!item) return;

    manualBulkQueue.push(item);
    renderManualBulkQueue();

    // Hızlı toplu giriş için gönderici ve alım bilgilerini koru, alıcı ve paket alanlarını temizle
    ["man-recipient-name", "man-recipient-phone", "man-recipient-email", "man-address", "man-content", "man-weight", "man-desi", "man-len", "man-wid", "man-hei", "man-note"]
      .forEach((id) => {
        const el = document.getElementById(id);
        if (el) {
          el.value = "";
          el.classList.remove("is-invalid");
        }
      });
    if (fragileChk) fragileChk.checked = false;
    if (expressChk) expressChk.checked = false;
    if (coldChk) coldChk.checked = false;
    manDimsBox?.classList.add("hidden");
    if (manDimToggleBtn) manDimToggleBtn.textContent = "Ölçüden hesapla";
    updateManualFeePreview();

    showToast(`Gönderi kuyruğa eklendi (${manualBulkQueue.length}/${MANUAL_BULK_MAX}).`, "success");
    document.getElementById("man-recipient-name")?.focus();
  }

  bulkAddBtn?.addEventListener("click", addCurrentFormToBulkQueue);

  bulkClearBtn?.addEventListener("click", () => {
    if (manualBulkSubmitting) return;
    manualBulkQueue = [];
    renderManualBulkQueue();
  });

  bulkResultCloseBtn?.addEventListener("click", () => {
    bulkResultPanel?.classList.add("hidden");
  });

  bulkCopyCodesBtn?.addEventListener("click", async () => {
    if (manualBulkCreatedCodes.length === 0) return;
    try {
      await navigator.clipboard.writeText(manualBulkCreatedCodes.join("\n"));
      showToast(`${manualBulkCreatedCodes.length} takip kodu panoya kopyalandı.`, "success");
    } catch {
      showToast("Panoya kopyalanamadı.", "error");
    }
  });

  bulkSubmitBtn?.addEventListener("click", async () => {
    if (manualBulkSubmitting || manualBulkQueue.length === 0) return;

    manualBulkSubmitting = true;
    const queueSnapshot = [...manualBulkQueue];
    const succeeded = [];
    const failed = [];
    const remaining = [];

    bulkResultPanel?.classList.add("hidden");
    bulkProgressEl?.classList.remove("hidden");
    renderManualBulkQueue();

    try {
      for (let i = 0; i < queueSnapshot.length; i++) {
        const entry = queueSnapshot[i];
        if (bulkProgressTextEl) {
          bulkProgressTextEl.textContent = `Gönderiler oluşturuluyor (${i + 1} / ${queueSnapshot.length})...`;
        }
        setLabelAnalyzingState(true, `Toplu gönderi kaydediliyor (${i + 1} / ${queueSnapshot.length})...`);

        try {
          const result = await apiFetch("/api/shipments/manual", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...entry.payload,
              fillDurationMs: Math.max(3000, entry.payload.fillDurationMs || 3500)
            })
          });
          succeeded.push(result);
          saveRecentShipment(result);
        } catch (err) {
          let detailMsg = err?.message || "Gönderi oluşturulamadı.";
          if (err?.status === 422 && err?.payload?.fieldErrors) {
            const firstFieldErr = Object.values(err.payload.fieldErrors)[0];
            if (firstFieldErr) detailMsg = String(firstFieldErr);
          }
          failed.push({
            index: i + 1,
            recipientName: entry.payload.recipientName,
            reason: detailMsg
          });
          remaining.push(entry);
        }
      }

      manualBulkQueue = remaining;
      manualBulkCreatedCodes = succeeded.map((s) => s.trackingCode).filter(Boolean);

      if (succeeded.length > 0) {
        updateShippingLabel(succeeded[succeeded.length - 1]);
        renderRecentShipments();
      }

      if (bulkResultPanel && bulkResultTitle && bulkResultSub && bulkResultList && bulkFailedList) {
        const totalCreatedFee = succeeded.reduce((sum, item) => sum + (Number(item.fee) || 0), 0);
        bulkResultTitle.textContent = `${succeeded.length} gönderi başarıyla oluşturuldu`;
        bulkResultSub.textContent = failed.length > 0
          ? `Toplam tutar: ${formatCurrency(totalCreatedFee)} · ${failed.length} gönderi hata nedeniyle kuyrukta bırakıldı.`
          : `Toplam tutar: ${formatCurrency(totalCreatedFee)} · Takip koduna tıklayarak etiketi görüntüleyebilirsiniz.`;

        bulkResultList.innerHTML = "";
        succeeded.forEach((item) => {
          const row = document.createElement("div");
          row.className = "bulk-result-row";
          const destLabel = item.airCargoDestinationCode
            ? `Hava Kargo → ${formatAirCity(item.airCargoDestinationCode)}`
            : formatDistrictDisplay(item.district, item.districtId);
          row.innerHTML = `
            <div>
              <div class="bulk-cell-primary">${escapeHtml(item.recipientName)} · ${escapeHtml(destLabel)}</div>
              <div class="bulk-cell-sub">${escapeHtml(item.contentDescription || "")} · ${formatCurrency(item.fee)}</div>
            </div>
            <button type="button" class="bulk-track-chip mono" title="Etiketi önizle">${escapeHtml(item.trackingCode)}</button>
          `;
          row.querySelector(".bulk-track-chip")?.addEventListener("click", () => {
            updateShippingLabel(item);
            scrollToShippingLabel();
          });
          bulkResultList.appendChild(row);
        });

        if (failed.length > 0) {
          bulkFailedList.innerHTML = `
            <strong>Oluşturulamayan Gönderiler (${failed.length}):</strong>
            <ul>${failed.map((f) => `<li>#${f.index} ${escapeHtml(f.recipientName)} — ${escapeHtml(f.reason)}</li>`).join("")}</ul>
          `;
          bulkFailedList.classList.remove("hidden");
        } else {
          bulkFailedList.classList.add("hidden");
          bulkFailedList.innerHTML = "";
        }

        bulkCopyCodesBtn?.classList.toggle("hidden", manualBulkCreatedCodes.length === 0);
        bulkResultPanel.classList.remove("hidden");
      }

      if (succeeded.length > 0 && failed.length === 0) {
        showToast(`${succeeded.length} gönderi sırayla oluşturuldu!`, "success");
      } else if (succeeded.length > 0) {
        showToast(`${succeeded.length} gönderi oluşturuldu, ${failed.length} gönderide hata oluştu.`, "error");
      } else {
        showToast("Kuyruktaki gönderiler oluşturulamadı. Hata detaylarını kontrol edin.", "error");
      }
    } finally {
      manualBulkSubmitting = false;
      bulkProgressEl?.classList.add("hidden");
      setLabelAnalyzingState(false);
      renderManualBulkQueue();
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (manualEntryMode === "bulk") {
      addCurrentFormToBulkQueue();
      return;
    }
    clearManualFieldErrors();
    if (!validateKvkkConsent("man-kvkk-consent", "err-man-kvkk")) return;

    const measureCheck = validateManualMeasureInline(true);
    if (measureCheck.summary) {
      showToast(measureCheck.summary, "error");
      (measureCheck.weightKg ? weightInput : desiInput)?.focus();
      return;
    }

    const isAir = deliveryModeSelect?.value === "air";
    const isDoor = manPickupMode === "door";
    if (isDoor && (!manPickupAddressInput || manPickupAddressInput.value.trim().length < 5)) {
      manPickupAddressInput?.classList.add("is-invalid");
      const pErr = document.getElementById("err-man-pickupAddress");
      if (pErr) pErr.textContent = "Adresten alım için açık alım adresini en az 5 karakter girin.";
      showToast("Adresten alım için gönderici alım adresini girin.", "error");
      manPickupAddressInput?.focus();
      return;
    }
    const payload = {
      senderName: document.getElementById("man-sender-name").value.trim(),
      senderPhone: document.getElementById("man-sender-phone").value.trim(),
      recipientName: document.getElementById("man-recipient-name").value.trim(),
      recipientPhone: document.getElementById("man-recipient-phone").value.trim(),
      recipientEmail: document.getElementById("man-recipient-email").value.trim(),
      districtId: isAir ? 19 : (Number(districtSelect?.value) || null),
      airCargoDestinationCode: isAir ? (airSelect?.value || "IST") : null,
      isDoorPickup: isDoor,
      originDistrictId: isDoor ? (Number(manOriginSelect?.value) || 8) : null,
      pickupAddress: isDoor ? (manPickupAddressInput?.value.trim() || null) : null,
      streetAddress: document.getElementById("man-address").value.trim(),
      contentDescription: document.getElementById("man-content").value.trim(),
      packageType: pkgSelect?.value || "Box",
      weightKg: Number(weightInput?.value) || 0,
      volumetricWeight: Number(desiInput?.value) || Math.max(0.5, Number(weightInput?.value) || 0),
      isFragile: Boolean(fragileChk?.checked),
      isExpress: Boolean(expressChk?.checked),
      isColdChain: Boolean(coldChk?.checked),
      customerNote: document.getElementById("man-note").value.trim() || null,
      website: document.getElementById("man-website")?.value || "",
      fillDurationMs: Math.max(0, Date.now() - manualFormOpenedAt)
    };

    submitBtn.disabled = true;
    submitBtn.textContent = "Doğrulanıyor...";
    setLabelAnalyzingState(true, "Gönderi talebiniz doğrulanıyor...");
    scrollToShippingLabel();

    try {
      const result = await apiFetch("/api/shipments/manual", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      updateShippingLabel(result);
      saveRecentShipment(result);
      renderRecentShipments();
      form.reset();
      aiDraftBox?.classList.add("hidden");
      manDimsBox?.classList.add("hidden");
      if (manDimToggleBtn) manDimToggleBtn.textContent = "Ölçüden hesapla";
      if (manOriginSelect) manOriginSelect.value = "8";
      setManualPickupMode("door");
      syncDeliveryModeUi();
      manualFormOpenedAt = Date.now();

      const isAirManual = Boolean(result.airCargoDestinationCode);
      showToast(
        isAirManual
          ? `Hava kargo talebiniz alındı (${result.trackingCode})! Onay sonrası ADB Havalimanı'nda çözüm ortağımıza devredilecektir.`
          : `Gönderi talebiniz alındı (${result.trackingCode})! Operasyon onayı ardından alıcıya takip bilgisi iletilecek; teslimat PIN kodu ise dağıtıma çıkıldığında gönderilecektir.`,
        "success"
      );
      if (!isStackedLabelLayout()) {
        document.getElementById("shipping-label")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    } catch (err) {
      if (err?.status === 422 && err?.payload?.fieldErrors) {
        let firstInvalidEl = null;
        Object.entries(err.payload.fieldErrors).forEach(([key, msg]) => {
          const inputId = FIELD_INPUT_MAP[key];
          const inputEl = inputId ? document.getElementById(inputId) : null;
          if (inputEl) {
            inputEl.classList.add("is-invalid");
            firstInvalidEl ??= inputEl;
          }
          const errSpan = document.getElementById(`err-man-${key}`);
          if (errSpan) errSpan.textContent = msg;
        });
        if (firstInvalidEl) {
          if (isStackedLabelLayout()) {
            firstInvalidEl.scrollIntoView({ behavior: "smooth", block: "center" });
          }
          firstInvalidEl.focus();
        }
        showToast(err.payload.message || "Lütfen işaretli alanları kontrol edin.", "error");
      } else {
        showToast(err.message || "Gönderi talebi oluşturulamadı.", "error");
      }
    } finally {
      setLabelAnalyzingState(false);
      submitBtn.disabled = false;
      submitBtn.textContent = "Gönderi talebi oluştur";
    }
  });
}

/* --------------------------------------------------------------------------
   7. İZMİR KORİDOR AĞI (GET /api/districts — 30 İLÇE + ADB) & SON GÖNDERİLER
   -------------------------------------------------------------------------- */
let activeCorridorFilter = "";
let activeDistrictSearch = "";
let showAllDistricts = false;
const INITIAL_DISTRICTS_LIMIT = 12;

async function initCorridorNetwork() {
  const filtersWrap = document.getElementById("corridor-filters");
  const searchInput = document.getElementById("district-search-input");
  const grid = document.getElementById("districts-grid");
  const toggleBtn = document.getElementById("districts-toggle-btn");
  const clearRecentBtn = document.getElementById("clear-recent-btn");

  // Oturumda oluşturulan gönderileri localStorage'dan yükle
  renderRecentShipments();

  if (clearRecentBtn) {
    clearRecentBtn.addEventListener("click", () => {
      localStorage.removeItem(RECENT_SHIPMENTS_KEY);
      renderRecentShipments();
    });
  }

  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      showAllDistricts = !showAllDistricts;
      renderDistricts(activeCorridorFilter, activeDistrictSearch);
    });
  }

  // Koridor filtre düğmeleri
  if (filtersWrap) {
    filtersWrap.addEventListener("click", (e) => {
      const btn = e.target.closest(".filter-pill");
      if (!btn) return;

      filtersWrap.querySelectorAll(".filter-pill").forEach((p) => p.classList.remove("is-active"));
      btn.classList.add("is-active");
      activeCorridorFilter = btn.getAttribute("data-corridor") || "";
      renderDistricts(activeCorridorFilter, activeDistrictSearch);
    });
  }

  if (searchInput) {
    searchInput.addEventListener("input", () => {
      activeDistrictSearch = searchInput.value || "";
      renderDistricts(activeCorridorFilter, activeDistrictSearch);
    });
  }

  // İzmir'in 30 ilçesi + Havalimanı Kargo Terminali (31 hizmet noktası)
  try {
    allDistricts = await apiFetch("/api/districts");
    renderDistricts("", "");

    // Fiyat teklifi ve Klasik Form ilçe listelerini dinamik olarak doldur
    populateDistrictSelect(document.getElementById("quote-origin-district"), allDistricts, 8);
    populateDistrictSelect(document.getElementById("quote-district"), allDistricts, 3);
    populateDistrictSelect(document.getElementById("man-origin-district"), allDistricts, 8);
    populateDistrictSelect(document.getElementById("man-district"), allDistricts, 3);
    if (typeof triggerQuickQuoteFn === "function") triggerQuickQuoteFn();
  } catch (err) {
    if (grid) {
      grid.innerHTML = `
        <div class="district-card" style="grid-column: 1 / -1;">
          <p class="district-name">Hizmet noktaları şu an yüklenemedi</p>
          <p style="font-size:0.86rem; color:var(--text-muted);">${escapeHtml(err.message)}</p>
        </div>
      `;
    }
  }
}

// Seçili koridor ve arama terimine göre İzmir noktalarını ve Konak'a mesafesini listeler
function renderDistricts(selectedCorridor, searchQuery = "") {
  const grid = document.getElementById("districts-grid");
  const countEl = document.getElementById("corridor-count");
  const toggleWrap = document.getElementById("districts-toggle-wrap");
  const toggleBtn = document.getElementById("districts-toggle-btn");
  if (!grid) return;

  const normQuery = normalizeTrSearch(searchQuery);
  const filtered = allDistricts.filter((item) => {
    const displayName = formatDistrictDisplay(item.name, item.id);
    const matchesCorridor = !selectedCorridor || item.corridor === selectedCorridor;
    const matchesSearch = !normQuery ||
      normalizeTrSearch(displayName).includes(normQuery) ||
      normalizeTrSearch(item.name).includes(normQuery) ||
      normalizeTrSearch(formatCorridor(item.corridor)).includes(normQuery);
    return matchesCorridor && matchesSearch;
  });

  if (countEl) {
    countEl.textContent = `${filtered.length} hizmet noktası`;
  }

  if (filtered.length === 0) {
    grid.innerHTML = `<p style="color:var(--text-muted); font-size:0.9rem;">Aramanızla eşleşen hizmet noktası bulunamadı.</p>`;
    toggleWrap?.classList.add("hidden");
    return;
  }

  const canCollapse = !selectedCorridor && !normQuery && filtered.length > INITIAL_DISTRICTS_LIMIT;
  const visibleItems = canCollapse && !showAllDistricts
    ? filtered.slice(0, INITIAL_DISTRICTS_LIMIT)
    : filtered;

  if (toggleWrap && toggleBtn) {
    toggleWrap.classList.toggle("hidden", !canCollapse);
    if (canCollapse) {
      toggleBtn.textContent = showAllDistricts
        ? "Daha az göster ↑"
        : `Tüm ${filtered.length} hizmet noktasını göster ↓`;
    }
  }

  grid.innerHTML = visibleItems.map((district) => `
    <div class="district-card">
      <div class="district-top">
        <span class="district-name">${escapeHtml(formatDistrictDisplay(district.name, district.id))}</span>
        <span class="badge">${escapeHtml(formatCorridor(district.corridor))}</span>
      </div>
      <div class="district-meta">
        <span>Şubeye mesafe</span>
        <strong>${Number(district.distanceFromKonakKm).toFixed(1)} km</strong>
      </div>
    </div>
  `).join("");
}

// AI ile oluşturulan kargoyu localStorage listesine ekler
function saveRecentShipment(shipment) {
  let list = [];
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_SHIPMENTS_KEY) || "[]");
    list = Array.isArray(parsed) ? parsed.filter((item) => item && typeof item.trackingCode === "string") : [];
  } catch {
    list = [];
  }

  // En yeni en üstte olacak şekilde en fazla 6 gönderi sakla
  const entry = {
    trackingCode: shipment.trackingCode,
    recipientName: shipment.recipientName,
    district: shipment.airCargoDestinationCode
      ? `Hava Kargo → ${formatAirCity(shipment.airCargoDestinationCode)}`
      : formatDistrictDisplay(shipment.district, shipment.districtId),
    corridor: shipment.corridor,
    fee: shipment.fee
  };

  list = [entry, ...list.filter((item) => item.trackingCode !== shipment.trackingCode)].slice(0, 6);
  localStorage.setItem(RECENT_SHIPMENTS_KEY, JSON.stringify(list));
}

// "Son Oluşturduğun Gönderiler" alanını ekrana çizer; tıklandığında takibi açar
function renderRecentShipments() {
  const wrapper = document.getElementById("recent-shipments");
  const listEl = document.getElementById("recent-list");
  if (!wrapper || !listEl) return;

  let list = [];
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_SHIPMENTS_KEY) || "[]");
    list = Array.isArray(parsed) ? parsed.filter((item) => item && typeof item.trackingCode === "string") : [];
  } catch {
    list = [];
  }

  if (list.length === 0) {
    wrapper.classList.add("hidden");
    return;
  }

  wrapper.classList.remove("hidden");
  listEl.innerHTML = "";

  list.forEach((item) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "recent-item";
    btn.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; width:100%;">
        <strong class="mono">${escapeHtml(item.trackingCode)}</strong>
        <span class="badge">${escapeHtml(formatCorridor(item.corridor))}</span>
      </div>
      <span style="font-size:0.86rem; color:var(--text-body);">${escapeHtml(item.recipientName)} · ${escapeHtml(item.district)}</span>
      <span class="mono" style="font-size:0.78rem; color:var(--text-muted);">${escapeHtml(formatCurrency(item.fee))} · Takip için tıkla</span>
    `;

    btn.addEventListener("click", () => {
      const trackInput = document.getElementById("track-code-input");
      if (trackInput) trackInput.value = item.trackingCode;
      fetchAndRenderTracking(item.trackingCode);
    });

    listEl.appendChild(btn);
  });
}

/* --------------------------------------------------------------------------
   8. NEDEN VELO35? KARTLARI (HOVER ARKA PLAN IŞIĞI FARE TAKİBİ)
   -------------------------------------------------------------------------- */
function initFeatureCards() {
  document.querySelectorAll(".feature-card").forEach((card) => {
    card.addEventListener("pointermove", (e) => {
      const rect = card.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = ((e.clientX - rect.left) / rect.width) * 100;
      const y = ((e.clientY - rect.top) / rect.height) * 100;
      card.style.setProperty("--mx", `${x.toFixed(1)}%`);
      card.style.setProperty("--my", `${y.toFixed(1)}%`);
    });

    card.addEventListener("pointerleave", () => {
      card.style.removeProperty("--mx");
      card.style.removeProperty("--my");
    });
  });
}

/* --------------------------------------------------------------------------
   9. İLETİŞİM FORMU (JS DOM DOĞRULAMA + CANLI SAYAÇ + POST /api/contacts)
   -------------------------------------------------------------------------- */
function initContactForm() {
  const form = document.getElementById("contact-form");
  const nameInput = document.getElementById("contact-name");
  const emailInput = document.getElementById("contact-email");
  const msgInput = document.getElementById("contact-message");

  const nameError = document.getElementById("contact-name-error");
  const emailError = document.getElementById("contact-email-error");
  const msgError = document.getElementById("contact-message-error");
  const counterEl = document.getElementById("contact-char-counter");
  const submitBtn = document.getElementById("contact-submit-btn");

  if (!form) return;

  // Sağ altta canlı 0 / 500 karakter sayacı
  msgInput.addEventListener("input", () => {
    counterEl.textContent = `${msgInput.value.length} / 500`;
    if (msgInput.value.trim().length > 0) {
      msgError.textContent = "";
      msgInput.classList.remove("is-invalid");
    }
  });

  // Kullanıcı yazmaya başladığında hata çerçevesini temizle
  nameInput.addEventListener("input", () => {
    nameError.textContent = "";
    nameInput.classList.remove("is-invalid");
  });

  emailInput.addEventListener("input", () => {
    emailError.textContent = "";
    emailInput.classList.remove("is-invalid");
  });

  // Standart e-posta doğrulama regex'i
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();

    const fullNameOrCompany = nameInput.value.trim();
    const email = emailInput.value.trim();
    const message = msgInput.value.trim();
    let isValid = true;

    if (!fullNameOrCompany) {
      nameError.textContent = "Ad soyad veya firma adı zorunludur.";
      nameInput.classList.add("is-invalid");
      isValid = false;
    }

    if (!email) {
      emailError.textContent = "E-posta adresi zorunludur.";
      emailInput.classList.add("is-invalid");
      isValid = false;
    } else if (!emailRegex.test(email)) {
      emailError.textContent = "Lütfen geçerli bir e-posta adresi girin.";
      emailInput.classList.add("is-invalid");
      isValid = false;
    }

    if (!message) {
      msgError.textContent = "Mesaj alanı boş bırakılamaz.";
      msgInput.classList.add("is-invalid");
      isValid = false;
    }

    if (!validateKvkkConsent("contact-kvkk-consent", "err-contact-kvkk")) isValid = false;

    if (!isValid) return;

    submitBtn.disabled = true;
    submitBtn.textContent = "Gönderiliyor...";

    try {
      const result = await apiFetch("/api/contacts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fullNameOrCompany, email, message })
      });

      showToast(result.message || "Talebiniz başarıyla alındı.", "success");
      form.reset();
      counterEl.textContent = "0 / 500";
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Talebi gönder";
    }
  });
}

/* --------------------------------------------------------------------------
   10. SIKÇA SORULAN SORULAR (SSS AKORDEON — AYNI ANDA TEK SORU AÇIK)
   -------------------------------------------------------------------------- */
function initFaqAccordion() {
  const items = document.querySelectorAll(".faq-item");

  items.forEach((item) => {
    const trigger = item.querySelector(".faq-trigger");
    const body = item.querySelector(".faq-body");
    if (!trigger || !body) return;

    trigger.addEventListener("click", () => {
      const isAlreadyOpen = item.classList.contains("is-open");

      // Önce tüm açık soruları kapat
      items.forEach((other) => {
        other.classList.remove("is-open");
        const otherTrigger = other.querySelector(".faq-trigger");
        const otherBody = other.querySelector(".faq-body");
        if (otherTrigger) otherTrigger.setAttribute("aria-expanded", "false");
        if (otherBody) otherBody.style.maxHeight = null;
      });

      // Tıklanan soru kapalıysa aç
      if (!isAlreadyOpen) {
        item.classList.add("is-open");
        trigger.setAttribute("aria-expanded", "true");
        body.style.maxHeight = `${body.scrollHeight}px`;
      }
    });
  });
}

/* --------------------------------------------------------------------------
   10B. AKTİF BÖLÜM İZLEYİCİ (YEŞİL EYEBROW ROZETİ + NAVBAR + SAĞ DİKEY RAIL)
   -------------------------------------------------------------------------- */
function initSectionScrollSpy() {
  const sectionIds = ["hero", "how-it-works", "quote", "shipments", "features", "contact", "faq"];
  const sections = sectionIds
    .map((id) => document.getElementById(id))
    .filter(Boolean);

  if (sections.length === 0) return;

  const navLinks = Array.from(document.querySelectorAll('.nav-links a[href^="#"]'));
  const railItems = Array.from(document.querySelectorAll(".section-rail-item[data-rail-target]"));

  let currentActiveId = null;
  let rafId = null;

  function applyActiveSection(activeId) {
    if (!activeId || activeId === currentActiveId) return;
    currentActiveId = activeId;

    sections.forEach((sec) => {
      sec.classList.toggle("is-in-view", sec.id === activeId);
    });

    navLinks.forEach((link) => {
      const targetId = (link.getAttribute("href") || "").slice(1);
      link.classList.toggle("is-active", targetId === activeId);
    });

    railItems.forEach((item) => {
      const isMatch = item.getAttribute("data-rail-target") === activeId;
      item.classList.toggle("is-active", isMatch);
      if (isMatch) item.setAttribute("aria-current", "location");
      else item.removeAttribute("aria-current");
    });
  }

  function evaluateActiveSection() {
    rafId = null;

    const scrollY = window.scrollY || window.pageYOffset || 0;
    const viewportH = window.innerHeight || document.documentElement.clientHeight;
    const docH = document.documentElement.scrollHeight;

    // Sayfanın en üstündeysek Hero aktif kalsın
    if (scrollY < 100) {
      applyActiveSection(sections[0].id);
      return;
    }

    // Sayfanın en altına ulaşıldıysa son bölüm (SSS) aktif olsun
    if (scrollY + viewportH >= docH - 36) {
      applyActiveSection(sections[sections.length - 1].id);
      return;
    }

    // Görünüm alanının üstten %35 çizgisini geçen son bölümü aktif seç
    const activationLine = viewportH * 0.35;
    let active = sections[0].id;
    for (const sec of sections) {
      const rect = sec.getBoundingClientRect();
      if (rect.top <= activationLine) {
        active = sec.id;
      }
    }

    applyActiveSection(active);
  }

  function scheduleEvaluation() {
    if (rafId !== null) return;
    rafId = window.requestAnimationFrame(evaluateActiveSection);
  }

  window.addEventListener("scroll", scheduleEvaluation, { passive: true });
  window.addEventListener("resize", scheduleEvaluation, { passive: true });
  evaluateActiveSection();
}

/* --------------------------------------------------------------------------
   10B. MOBİLDE TAŞAN INPUT İPUÇLARINI (PLACEHOLDER) KAYDIRARAK GÖSTERME
   -------------------------------------------------------------------------- */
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
    if (!host.classList.contains("is-track-host")) {
      overlay.style.setProperty("--pm-font-family", cs.fontFamily);
    }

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
    if (input.classList.contains("track-input")) {
      host.classList.add("is-track-host");
    } else if (input.classList.contains("district-search-input") || input.classList.contains("panel-search-input")) {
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
   10C. VELO AI — DOSYADAN TOPLU GÖNDERİ (.xlsx / .csv / .docx, MAKS. 5 MB / 50 KAYIT)
   -------------------------------------------------------------------------- */
const BULK_FILE_MAX_BYTES = 5 * 1024 * 1024;
const BULK_EXTRACTED_MAX_CHARS = 120000;
const BULK_MACRO_EXTENSIONS = new Set([".xlsm", ".docm", ".xlsb", ".xltm", ".dotm", ".pptm"]);
const BULK_ALLOWED_EXTENSIONS = new Set([".xlsx", ".csv", ".docx"]);
const SHEETJS_CDN_URLS = [
  "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js"
];
const MAMMOTH_CDN_URLS = [
  "https://cdn.jsdelivr.net/npm/mammoth@1.11.0/mammoth.browser.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.13.1/mammoth.browser.min.js"
];

const loadedExternalScripts = new Map();

function loadExternalScript(url) {
  if (loadedExternalScripts.has(url)) {
    return loadedExternalScripts.get(url);
  }
  const promise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url;
    script.async = true;
    script.crossOrigin = "anonymous";
    script.onload = () => resolve();
    script.onerror = () => {
      loadedExternalScripts.delete(url);
      script.remove();
      reject(new Error(`CDN kitaplığı yüklenemedi: ${url}`));
    };
    document.head.appendChild(script);
  });
  loadedExternalScripts.set(url, promise);
  return promise;
}

async function ensureCdnLibrary(globalName, urls) {
  if (window[globalName]) return window[globalName];
  let lastErr = null;
  for (const url of urls) {
    try {
      await loadExternalScript(url);
      if (window[globalName]) return window[globalName];
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`${globalName} kitaplığı yüklenemedi.`);
}

function getFileExtensionLower(fileName) {
  const name = String(fileName || "").trim().toLowerCase();
  const dotIdx = name.lastIndexOf(".");
  return dotIdx >= 0 ? name.slice(dotIdx) : "";
}

function containsBinaryAsciiToken(uint8Array, asciiToken) {
  const tokenBytes = Array.from(asciiToken, (ch) => ch.charCodeAt(0));
  const limit = uint8Array.length - tokenBytes.length;
  for (let i = 0; i <= limit; i++) {
    let matched = true;
    for (let j = 0; j < tokenBytes.length; j++) {
      if (uint8Array[i + j] !== tokenBytes[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

function decodeCsvTextSafe(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  let text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  // Türkçe Windows-1254 CSV dosyalarında bozuk karakter (U+FFFD) varsa ISO-8859-9/windows-1254 dene
  if (text.includes("\uFFFD")) {
    try {
      text = new TextDecoder("windows-1254").decode(bytes);
    } catch {
      // UTF-8 fallback korunur
    }
  }
  return text.replace(/^\uFEFF/, "");
}

function workbookToCleanText(XLSX, workbook) {
  const sections = [];
  let charCount = 0;

  for (const sheetName of workbook.SheetNames || []) {
    const ws = workbook.Sheets[sheetName];
    if (!ws) continue;

    const rows = XLSX.utils.sheet_to_json(ws, {
      header: 1,
      defval: "",
      raw: false,
      blankrows: false
    });

    const lines = [];
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const cells = row.map((cell) => String(cell ?? "").replace(/\r?\n+/g, " ").trim());
      if (cells.every((c) => c === "")) continue;
      const line = cells.join(" | ");
      lines.push(line);
      charCount += line.length + 1;
      if (charCount >= BULK_EXTRACTED_MAX_CHARS) break;
    }

    if (lines.length > 0) {
      sections.push(`[Sayfa: ${sheetName}]\n${lines.join("\n")}`);
    }
    if (charCount >= BULK_EXTRACTED_MAX_CHARS) break;
  }

  return sections.join("\n\n").slice(0, BULK_EXTRACTED_MAX_CHARS).trim();
}

async function extractPlainTextFromBulkFile(file) {
  const ext = getFileExtensionLower(file.name);
  const buffer = await file.arrayBuffer();

  if (ext === ".xlsx" || ext === ".docx") {
    const bytes = new Uint8Array(buffer);
    const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
    if (!isZip) {
      throw new Error("Geçersiz veya bozuk Office dosyası. Lütfen standart .xlsx veya .docx dosyası yükleyin.");
    }
    // Adı değiştirilmiş makro dosyalarına (vbaProject.bin) karşı ikincil güvenlik kontrolü
    if (containsBinaryAsciiToken(bytes, "vbaProject.bin")) {
      throw new Error("Makro içeren dosyalar işlenememektedir. Lütfen dosyanızı standart .xlsx, .csv veya .docx formatında kaydedip tekrar yükleyin.");
    }
  }

  if (ext === ".xlsx" || ext === ".csv") {
    const XLSX = await ensureCdnLibrary("XLSX", SHEETJS_CDN_URLS);
    const workbook = ext === ".csv"
      ? XLSX.read(decodeCsvTextSafe(buffer), { type: "string", raw: true })
      : XLSX.read(buffer, { type: "array", raw: false });
    return workbookToCleanText(XLSX, workbook);
  }

  if (ext === ".docx") {
    const mammoth = await ensureCdnLibrary("mammoth", MAMMOTH_CDN_URLS);
    const result = await mammoth.extractRawText({ arrayBuffer: buffer });
    return String(result?.value || "").replace(/\r\n/g, "\n").trim().slice(0, BULK_EXTRACTED_MAX_CHARS);
  }

  throw new Error("Desteklenmeyen dosya formatı.");
}

function initBulkAiFileUpload() {
  const uploadBtn = document.getElementById("ai-bulk-upload-btn");
  const fileInput = document.getElementById("ai-bulk-file-input");
  const panel = document.getElementById("ai-bulk-panel");
  const statusBar = document.getElementById("ai-bulk-status-bar");
  const statusText = document.getElementById("ai-bulk-status-text");
  const errorBox = document.getElementById("ai-bulk-error-box");
  const errorTitle = document.getElementById("ai-bulk-error-title");
  const errorText = document.getElementById("ai-bulk-error-text");
  const errorCloseBtn = document.getElementById("ai-bulk-error-close");
  const previewCard = document.getElementById("ai-bulk-preview-card");
  const fileTitleEl = document.getElementById("ai-bulk-file-title");
  const summarySubEl = document.getElementById("ai-bulk-summary-sub");
  const countsBadgeEl = document.getElementById("ai-bulk-counts-badge");
  const truncationNoteEl = document.getElementById("ai-bulk-truncation-note");
  const selectAllChk = document.getElementById("ai-bulk-select-all");
  const tbody = document.getElementById("ai-bulk-preview-tbody");
  const selectedLabelEl = document.getElementById("ai-bulk-selected-label");
  const selectedTotalEl = document.getElementById("ai-bulk-selected-total");
  const cancelBtn = document.getElementById("ai-bulk-cancel-btn");
  const reuploadBtn = document.getElementById("ai-bulk-reupload-btn");
  const confirmBtn = document.getElementById("ai-bulk-confirm-btn");
  const resultCard = document.getElementById("ai-bulk-result-card");
  const resultTitleEl = document.getElementById("ai-bulk-result-title");
  const resultSubEl = document.getElementById("ai-bulk-result-sub");
  const resultListEl = document.getElementById("ai-bulk-result-list");
  const failedListEl = document.getElementById("ai-bulk-failed-list");
  const copyCodesBtn = document.getElementById("ai-bulk-copy-codes-btn");
  const resultCloseBtn = document.getElementById("ai-bulk-result-close-btn");

  if (!uploadBtn || !fileInput || !panel) return;

  let currentFileName = "";
  let previewRows = [];
  let isBusy = false;
  let lastCreatedCodes = [];

  function setBusy(busy, message = "") {
    isBusy = busy;
    uploadBtn.disabled = busy;
    if (confirmBtn && busy) confirmBtn.disabled = true;
    if (reuploadBtn) reuploadBtn.disabled = busy;
    if (selectAllChk) selectAllChk.disabled = busy || previewRows.filter((r) => r.isValid && !r.isProhibited).length === 0;
    tbody?.querySelectorAll(".ai-bulk-row-chk, .ai-bulk-row-remove").forEach((el) => {
      if (el.classList.contains("ai-bulk-row-remove")) {
        el.disabled = busy;
      } else if (busy) {
        el.disabled = true;
      }
    });
    if (statusBar) statusBar.classList.toggle("hidden", !busy);
    if (statusText && message) statusText.textContent = message;
  }

  function showBulkError(title, message) {
    panel.classList.remove("hidden");
    previewCard?.classList.add("hidden");
    resultCard?.classList.add("hidden");
    if (errorTitle) errorTitle.textContent = title || "Dosya İşlenemedi";
    if (errorText) errorText.textContent = message || "Dosya okunurken bir hata oluştu.";
    errorBox?.classList.remove("hidden");
    showToast(message || title, "error");
  }

  function hideBulkError() {
    errorBox?.classList.add("hidden");
  }

  function resetBulkPanel() {
    previewRows = [];
    currentFileName = "";
    hideBulkError();
    previewCard?.classList.add("hidden");
    resultCard?.classList.add("hidden");
    statusBar?.classList.add("hidden");
    panel.classList.add("hidden");
  }

  function updatePreviewSelectionSummary() {
    const readyRows = previewRows.filter((r) => r.isValid && !r.isProhibited);
    const selectedRows = readyRows.filter((r) => r._selected);
    const invalidCount = previewRows.filter((r) => !r.isValid && !r.isProhibited).length;
    const prohibitedCount = previewRows.filter((r) => r.isProhibited).length;
    const selectedTotal = selectedRows.reduce((sum, r) => sum + (Number(r.estimatedFee) || 0), 0);

    if (countsBadgeEl) {
      const parts = [`${readyRows.length} hazır`];
      if (invalidCount > 0) parts.push(`${invalidCount} eksik`);
      if (prohibitedCount > 0) parts.push(`${prohibitedCount} yasaklı`);
      countsBadgeEl.textContent = parts.join(" · ");
    }

    if (selectAllChk) {
      selectAllChk.disabled = readyRows.length === 0 || isBusy;
      selectAllChk.checked = readyRows.length > 0 && selectedRows.length === readyRows.length;
      selectAllChk.indeterminate = selectedRows.length > 0 && selectedRows.length < readyRows.length;
    }

    if (selectedLabelEl) {
      selectedLabelEl.textContent = `Seçili Tahmini Toplam (${selectedRows.length} gönderi)`;
    }
    if (selectedTotalEl) {
      selectedTotalEl.textContent = formatCurrency(selectedTotal);
    }
    if (confirmBtn) {
      confirmBtn.disabled = isBusy || selectedRows.length === 0;
      confirmBtn.textContent = selectedRows.length > 0
        ? `Onayla ve Oluştur (${selectedRows.length})`
        : "Onayla ve Oluştur";
    }
  }

  function renderPreviewTable() {
    if (!tbody) return;
    tbody.innerHTML = "";

    previewRows.forEach((row, idx) => {
      const tr = document.createElement("tr");
      if (row.isProhibited) tr.className = "is-row-prohibited";
      else if (!row.isValid) tr.className = "is-row-invalid";

      const destLabel = row.airCargoDestinationCode
        ? `Hava Kargo → ${formatAirCity(row.airCargoDestinationCode)}`
        : (row.districtName || "İlçe tanımsız");

      let statusBadgeHtml;
      if (row.isProhibited) {
        statusBadgeHtml = `<span class="badge badge-danger">Yasaklı</span>`;
      } else if (!row.isValid) {
        statusBadgeHtml = `<span class="badge badge-warn">Eksik / Hatalı</span>`;
      } else if (row.requiresBranchApproval) {
        statusBadgeHtml = `<span class="badge badge-warn">Şube Onayı</span>`;
      } else {
        statusBadgeHtml = `<span class="badge badge-success">Hazır</span>`;
      }

      const issuesHtml = Array.isArray(row.issues) && row.issues.length > 0
        ? `<ul class="bulk-issue-list">${row.issues.map((msg) => `<li>${escapeHtml(msg)}</li>`).join("")}</ul>`
        : "";

      const flags = [];
      if (row.isFragile) flags.push("Kırılacak");
      if (row.isExpress) flags.push("Ekspres");
      if (row.isColdChain) flags.push("Soğuk Zincir");
      if (row.isDoorPickup) flags.push("Adresten Alım");

      tr.innerHTML = `
        <td class="bulk-col-check">
          <input type="checkbox" class="ai-bulk-row-chk" ${row._selected ? "checked" : ""} ${(!row.isValid || row.isProhibited || isBusy) ? "disabled" : ""} aria-label="Satır ${idx + 1} seç">
        </td>
        <td class="mono">${idx + 1}</td>
        <td>
          <div class="bulk-cell-primary">${escapeHtml(row.recipientName || "—")}</div>
          <div class="bulk-cell-sub">${escapeHtml(destLabel)} · ${escapeHtml(row.streetAddress || "Adres yok")}</div>
          <div class="bulk-cell-sub mono">${escapeHtml(row.recipientPhone || "—")} · ${escapeHtml(row.recipientEmail || "E-posta yok")}</div>
        </td>
        <td>
          <div class="bulk-cell-primary">${escapeHtml(row.contentDescription || "—")}</div>
          <div class="bulk-cell-sub mono">${escapeHtml(formatPackageType(row.packageType))} · ${row.weightKg} kg · ${row.volumetricWeight} desi</div>
          ${flags.length ? `<div class="bulk-cell-sub">${escapeHtml(flags.join(" · "))}</div>` : ""}
        </td>
        <td class="mono">${row.estimatedFee > 0 ? formatCurrency(row.estimatedFee) : "—"}</td>
        <td>
          ${statusBadgeHtml}
          ${issuesHtml}
        </td>
        <td>
          <button type="button" class="bulk-remove-btn ai-bulk-row-remove" aria-label="Satırı kaldır" title="Satırı kaldır" ${isBusy ? "disabled" : ""}>×</button>
        </td>
      `;

      tr.querySelector(".ai-bulk-row-chk")?.addEventListener("change", (ev) => {
        row._selected = Boolean(ev.target.checked);
        updatePreviewSelectionSummary();
      });

      tr.querySelector(".ai-bulk-row-remove")?.addEventListener("click", () => {
        if (isBusy) return;
        previewRows.splice(idx, 1);
        if (previewRows.length === 0) {
          resetBulkPanel();
          return;
        }
        renderPreviewTable();
      });

      tbody.appendChild(tr);
    });

    updatePreviewSelectionSummary();
  }

  handleBulkFileDropFn = handleBulkFileSelected;

  async function handleBulkFileSelected(file) {
    if (!file || isBusy) return;

    const ext = getFileExtensionLower(file.name);
    hideBulkError();
    if (resultListEl) resultListEl.innerHTML = "";
    if (failedListEl) {
      failedListEl.innerHTML = "";
      failedListEl.classList.add("hidden");
    }
    resultCard?.classList.add("hidden");

    // 1) Makro içeren Office dosyalarını frontend'de kesin reddet (.xlsm / .docm vb.)
    if (BULK_MACRO_EXTENSIONS.has(ext)) {
      showBulkError(
        "Desteklenmeyen Dosya Türü",
        "Makro içeren dosyalar işlenememektedir. Lütfen dosyanızı standart .xlsx, .csv veya .docx formatında kaydedip tekrar yükleyin."
      );
      return;
    }

    // 2) Yalnızca izin verilen uzantılar (.xlsx / .csv / .docx)
    if (!BULK_ALLOWED_EXTENSIONS.has(ext)) {
      showBulkError(
        "Desteklenmeyen Dosya Formatı",
        "Yalnızca .xlsx (Excel), .csv veya .docx (Word) dosyaları yüklenebilir."
      );
      return;
    }

    // 3) Dosya boyutu sınırı (maks. 5 MB)
    if (file.size === 0) {
      showBulkError("Boş Dosya", "Seçilen dosya boş görünüyor. Lütfen geçerli bir gönderi listesi seçin.");
      return;
    }
    if (file.size > BULK_FILE_MAX_BYTES) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(2);
      showBulkError(
        "Dosya Boyutu Sınırı Aşıldı",
        `Seçilen dosya ${sizeMb} MB boyutunda. Güvenlik ve performans nedeniyle maksimum dosya boyutu 5 MB olabilir.`
      );
      return;
    }

    panel.classList.remove("hidden");
    previewCard?.classList.add("hidden");
    document.getElementById("ai-missing-card")?.classList.add("hidden");
    document.getElementById("ai-detected-summary")?.classList.add("hidden");
    setBusy(true, `"${file.name}" tarayıcıda güvenli şekilde okunuyor...`);

    try {
      const extractedText = await extractPlainTextFromBulkFile(file);
      if (!extractedText || extractedText.length < 10) {
        throw new Error("Dosyadan okunabilir gönderi metni veya tablo satırı çıkarılamadı.");
      }

      setBusy(true, "Çıkarılan tablo Velo AI ile yapılandırılmış gönderi listesine dönüştürülüyor...");
      const parsed = await apiFetch("/api/shipments/ai/bulk-parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: extractedText,
          fileName: file.name
        }),
        timeoutMs: AI_ATTEMPT_TIMEOUT_MS
      });

      currentFileName = parsed.fileName || file.name;
      previewRows = (parsed.items || []).slice(0, 50).map((item) => ({
        ...item,
        _selected: Boolean(item.isValid && !item.isProhibited)
      }));

      if (previewRows.length === 0) {
        showBulkError("Gönderi Bulunamadı", "Dosyada geçerli bir gönderi kaydı tespit edilemedi.");
        return;
      }

      if (fileTitleEl) fileTitleEl.textContent = currentFileName;
      if (summarySubEl) summarySubEl.textContent = parsed.summary || `${previewRows.length} satır ayrıştırıldı.`;
      if (truncationNoteEl) {
        if (parsed.truncatedToLimit) {
          truncationNoteEl.textContent = `Belgede ${parsed.totalDetectedCount || "50'den fazla"} satır tespit edildi. Tek seferde en fazla 50 gönderi işlenebildiği için ilk 50 satır önizlemeye alındı.`;
          truncationNoteEl.classList.remove("hidden");
        } else {
          truncationNoteEl.classList.add("hidden");
        }
      }

      setBusy(false);
      previewCard?.classList.remove("hidden");
      renderPreviewTable();
      previewCard?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      showToast(`${previewRows.length} gönderi satırı ayrıştırıldı. Kontrol edip onaylayabilirsiniz.`, "success");
    } catch (err) {
      setBusy(false);
      showBulkError(
        err?.payload?.code === "SECURITY_VIOLATION" ? "Güvenlik Filtresi · XSS / Kod Koruması" : "Toplu Dosya Ayrıştırılamadı",
        err?.message || "Dosya işlenirken beklenmeyen bir hata oluştu."
      );
    } finally {
      setBusy(false);
    }
  }

  uploadBtn.addEventListener("click", () => {
    if (!isBusy) fileInput.click();
  });

  reuploadBtn?.addEventListener("click", () => {
    if (!isBusy) fileInput.click();
  });

  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (file) handleBulkFileSelected(file);
  });

  errorCloseBtn?.addEventListener("click", () => {
    hideBulkError();
    if (previewCard?.classList.contains("hidden") && resultCard?.classList.contains("hidden")) {
      panel.classList.add("hidden");
    }
  });

  cancelBtn?.addEventListener("click", () => {
    if (!isBusy) resetBulkPanel();
  });

  resultCloseBtn?.addEventListener("click", () => {
    resetBulkPanel();
  });

  selectAllChk?.addEventListener("change", () => {
    const checked = Boolean(selectAllChk.checked);
    previewRows.forEach((row) => {
      if (row.isValid && !row.isProhibited) {
        row._selected = checked;
      }
    });
    renderPreviewTable();
  });

  copyCodesBtn?.addEventListener("click", async () => {
    if (lastCreatedCodes.length === 0) return;
    try {
      await navigator.clipboard.writeText(lastCreatedCodes.join("\n"));
      showToast(`${lastCreatedCodes.length} takip kodu panoya kopyalandı.`, "success");
    } catch {
      showToast("Panoya kopyalanamadı.", "error");
    }
  });

  confirmBtn?.addEventListener("click", async () => {
    if (isBusy) return;
    const selectedItems = previewRows.filter((r) => r._selected && r.isValid && !r.isProhibited);
    if (selectedItems.length === 0) {
      showToast("Lütfen oluşturmak için en az bir hazır gönderi seçin.", "error");
      return;
    }

    hideBulkError();
    setBusy(true, `${selectedItems.length} gönderi oluşturuluyor...`);
    setLabelAnalyzingState(true, `Toplu gönderiler kaydediliyor (${selectedItems.length} adet)...`);

    try {
      const payloadItems = selectedItems.map((r) => ({
        senderName: r.senderName,
        senderPhone: r.senderPhone,
        recipientName: r.recipientName,
        recipientPhone: r.recipientPhone,
        recipientEmail: r.recipientEmail,
        districtId: r.districtId,
        districtName: r.districtName,
        airCargoDestinationCode: r.airCargoDestinationCode,
        streetAddress: r.streetAddress,
        contentDescription: r.contentDescription,
        packageType: r.packageType,
        weightKg: r.weightKg,
        volumetricWeight: r.volumetricWeight,
        isFragile: Boolean(r.isFragile),
        isExpress: Boolean(r.isExpress),
        isColdChain: Boolean(r.isColdChain),
        isDoorPickup: Boolean(r.isDoorPickup),
        originDistrictId: r.originDistrictId,
        originDistrictName: r.originDistrictName,
        pickupAddress: r.pickupAddress,
        aiCustomerWarning: r.aiCustomerWarning,
        aiOperationNote: r.aiOperationNote,
        requiresBranchApproval: Boolean(r.requiresBranchApproval)
      }));

      const res = await apiFetch("/api/shipments/ai/bulk-confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: currentFileName,
          items: payloadItems
        }),
        timeoutMs: AI_ATTEMPT_TIMEOUT_MS
      });

      const created = Array.isArray(res.created) ? res.created : [];
      const failed = Array.isArray(res.failed) ? res.failed : [];
      lastCreatedCodes = created.map((c) => c.trackingCode).filter(Boolean);

      created.forEach((item) => saveRecentShipment(item));
      if (created.length > 0) {
        updateShippingLabel(created[created.length - 1]);
        renderRecentShipments();
      }

      previewCard?.classList.add("hidden");
      if (resultTitleEl) resultTitleEl.textContent = `${created.length} gönderi oluşturuldu`;
      if (resultSubEl) {
        resultSubEl.textContent = failed.length > 0
          ? `Toplam tutar: ${formatCurrency(res.totalFee || 0)} · ${failed.length} satır doğrulamadan geçemedi.`
          : `Toplam tutar: ${formatCurrency(res.totalFee || 0)} · Takip koduna tıklayarak etiketi önizleyip yazdırabilirsiniz.`;
      }

      if (resultListEl) {
        resultListEl.innerHTML = "";
        created.forEach((item) => {
          const row = document.createElement("div");
          row.className = "bulk-result-row";
          const destLabel = item.airCargoDestinationCode
            ? `Hava Kargo → ${formatAirCity(item.airCargoDestinationCode)}`
            : formatDistrictDisplay(item.district, item.districtId);
          row.innerHTML = `
            <div>
              <div class="bulk-cell-primary">${escapeHtml(item.recipientName)} · ${escapeHtml(destLabel)}</div>
              <div class="bulk-cell-sub">${escapeHtml(item.contentDescription || "")} · ${formatCurrency(item.fee)}</div>
            </div>
            <button type="button" class="bulk-track-chip mono" title="Etiketi önizle">${escapeHtml(item.trackingCode)}</button>
          `;
          row.querySelector(".bulk-track-chip")?.addEventListener("click", () => {
            updateShippingLabel(item);
            scrollToShippingLabel();
          });
          resultListEl.appendChild(row);
        });
      }

      if (failedListEl) {
        if (failed.length > 0) {
          failedListEl.innerHTML = `
            <strong>Oluşturulamayan Satırlar (${failed.length}):</strong>
            <ul>${failed.map((f) => `<li>Satır #${f.rowIndex} (${escapeHtml(f.recipientName || "—")}) — ${escapeHtml(f.reason || "Geçersiz veri")}</li>`).join("")}</ul>
          `;
          failedListEl.classList.remove("hidden");
        } else {
          failedListEl.classList.add("hidden");
          failedListEl.innerHTML = "";
        }
      }

      copyCodesBtn?.classList.toggle("hidden", lastCreatedCodes.length === 0);
      resultCard?.classList.remove("hidden");

      if (created.length > 0) {
        showToast(`${created.length} toplu gönderi başarıyla oluşturuldu!`, "success");
      } else {
        showToast("Seçilen gönderiler oluşturulamadı. Hata detaylarını kontrol edin.", "error");
      }
    } catch (err) {
      showBulkError("Toplu Gönderi Oluşturulamadı", err?.message || "Onay işlemi sırasında hata oluştu.");
    } finally {
      setBusy(false);
      setLabelAnalyzingState(false);
      renderPreviewTable();
    }
  });
}

/* --------------------------------------------------------------------------
   11. SAYFA BAŞLATICI
   -------------------------------------------------------------------------- */
function validateKvkkConsent(checkboxId, errorId) {
  const chk = document.getElementById(checkboxId);
  const errEl = document.getElementById(errorId);
  if (!chk) return true;
  if (chk.checked) {
    if (errEl) errEl.textContent = "";
    return true;
  }
  const msg = "Devam etmek için KVKK Aydınlatma Metni ve yurtdışı aktarım onayını işaretleyin.";
  if (errEl) errEl.textContent = msg;
  showToast(msg, "error");
  chk.focus();
  return false;
}

function initKvkkModal() {
  const modal = document.getElementById("kvkk-modal");
  const closeBtn = document.getElementById("kvkk-modal-close");
  if (!modal) return;

  const open = () => {
    modal.classList.remove("hidden");
    document.body.style.overflow = "hidden";
    closeBtn?.focus();
  };
  const close = () => {
    modal.classList.add("hidden");
    document.body.style.overflow = "";
  };

  document.querySelectorAll("[data-open-kvkk]").forEach((btn) => {
    btn.addEventListener("click", open);
  });
  closeBtn?.addEventListener("click", close);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) close();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.classList.contains("hidden")) close();
  });

  [
    ["ai-kvkk-consent", "err-ai-kvkk"],
    ["man-kvkk-consent", "err-man-kvkk"],
    ["contact-kvkk-consent", "err-contact-kvkk"]
  ].forEach(([chkId, errId]) => {
    const chk = document.getElementById(chkId);
    const errEl = document.getElementById(errId);
    chk?.addEventListener("change", () => {
      if (chk.checked && errEl) errEl.textContent = "";
    });
  });
}

document.addEventListener("DOMContentLoaded", () => {
  initTheme();
  initKvkkModal();
  initNavbar();
  initHeroSlider();
  initTracking();
  initQuickQuote();
  initAiShipment();
  initBulkAiFileUpload();
  initComposerModeAndManualForm();
  initCorridorNetwork();
  initFeatureCards();
  initContactForm();
  initFaqAccordion();
  initSectionScrollSpy();
  initScrollingPlaceholders();
  if (window.VeloBarcode) {
    const initialCode = document.getElementById("lbl-tracking")?.textContent?.trim() || "VL-00000";
    window.VeloBarcode.renderCode128Into(document.getElementById("lbl-barcode"), initialCode, { height: 64, quietZone: 12 });
    window.VeloBarcode.renderQrInto(document.getElementById("lbl-qr"), initialCode, { ecc: "Q", quietZone: 2 });
  }
});