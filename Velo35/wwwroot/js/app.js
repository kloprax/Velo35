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

// Müşteri uyarısının yüksek önemde olup olmadığını belirler (önemliyse sakin sarı yanıp sönme uygulanır)
function isCriticalCustomerWarning(data) {
  if (!data || !data.aiCustomerWarning) return false;
  if (data.isFragile || data.isColdChain || data.requiresBranchApproval || data.submissionSource === "AiBranchApproval") return true;
  return /sigortasız|elektronik|laptop|bilgisayar|telefon|monitör|tablet|kırıl|cam|porselen|seramik|ilaç|aşı|medikal|soğuk zincir|bozulabilir|sıvı|hasar|sorumluluğu|ruhsat|silah|mevzuat|şube|6136|2521/i.test(data.aiCustomerWarning);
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

// Velo AI istekleri için otomatik yeniden deneme (ilk deneme + en fazla 2 tekrar = 3 deneme)
const AI_MAX_RETRIES = 2;
const AI_ATTEMPT_TIMEOUT_MS = 28000;
const AI_RETRY_DELAYS_MS = [900, 1500];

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
  if (slides.length === 0) return;

  // Geçiş sırasında kare düşüşü yaşanmaması için tüm slayt görsellerini önceden decode et
  document.querySelectorAll(".hero-slide img").forEach((img) => {
    if (typeof img.decode === "function") {
      img.decode().catch(() => {});
    }
  });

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
      resultCard.classList.add("hidden");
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

// Takip kodunu API'den sorgular ve sonuç kartını doldurur (Son gönderiler listesi de bunu çağırır)
async function fetchAndRenderTracking(trackingCode, btnElement = null) {
  const resultCard = document.getElementById("track-result-card");
  const originalText = btnElement ? btnElement.innerHTML : null;

  if (btnElement) {
    btnElement.disabled = true;
    btnElement.textContent = "Sorgulanıyor...";
  }

  try {
    const shipment = await apiFetch(`/api/shipments/track/${encodeURIComponent(trackingCode)}`);

    // Başlık ve durum rozeti
    const isRejected = Boolean(shipment.isRejected) ||
      (shipment.status === "Cancelled" && shipment.submissionSource === "ManualRejected");

    document.getElementById("tr-code").textContent = shipment.trackingCode;
    const statusBadge = document.getElementById("tr-status-badge");
    statusBadge.textContent = isRejected ? "Onaylanmadı" : formatStatus(shipment.status);
    statusBadge.className = "badge";
    if (shipment.status === "Cancelled") {
      statusBadge.classList.add("badge-error");
    } else if (shipment.status === "Delivered") {
      statusBadge.classList.add("badge-success");
    } else if (shipment.status === "PendingApproval") {
      statusBadge.classList.add("badge-warn");
    } else {
      statusBadge.classList.add("badge-dark");
    }

    const pendingNotice = document.getElementById("tr-pending-notice");
    const pendingBadgeEl = document.getElementById("tr-pending-badge");
    const pendingTextEl = document.getElementById("tr-pending-text");
    const isPendingApproval = shipment.status === "PendingApproval";
    pendingNotice?.classList.toggle("hidden", !isPendingApproval);
    if (isPendingApproval) {
      const isBranchCheck = shipment.submissionSource === "AiBranchApproval";
      if (pendingBadgeEl) {
        pendingBadgeEl.textContent = isBranchCheck ? "Şube / Mevzuat Kontrolü" : "Operasyon Onayı Bekliyor";
      }
      if (pendingTextEl) {
        pendingTextEl.textContent = isBranchCheck
          ? "Ön kayıt takip kodunuz oluşturulmuştur. Bu gönderi yalnızca gerekli ruhsat/kimlik belgeleri ile Velo35 şubesinden fiziki kontrol sonrası kabul edilebilir. Teslimat PIN kodunuz şubeye teslim ve onay tamamlandıktan sonra oluşturulup tarafınıza verilecektir."
          : "Ön gönderi talebiniz alındı. Operasyon ekibimiz adres ve paket bilgilerini teyit ettikten sonra gönderiniz merkez şube kabulüne ve dağıtım sırasına alınacaktır.";
      }
    }

    const rejectedNotice = document.getElementById("tr-rejected-notice");
    const rejectedTextEl = document.getElementById("tr-rejected-text");
    if (rejectedNotice) {
      rejectedNotice.classList.toggle("hidden", !isRejected);
      if (isRejected && rejectedTextEl) {
        rejectedTextEl.textContent = shipment.rejectionNote ||
          "Ön gönderi talebiniz onaylanmadı. Bu bilgilendirme kaydı 48 saat sonra otomatik olarak kaldırılır.";
      }
    }

    // 4 aşamalı durum çubuğu (İptal edildiyse çubuğu gizle, onay bekliyorsa adım vurgusunu sıfırla)
    const stepper = document.getElementById("tr-stepper");
    if (shipment.status === "Cancelled") {
      stepper.classList.add("hidden");
    } else {
      stepper.classList.remove("hidden");
      const currentStep = shipment.status === "PendingApproval" ? 0 : (Number(shipment.statusCode) || 1);
      stepper.querySelectorAll(".step-item").forEach((item) => {
        const stepNo = Number(item.getAttribute("data-step"));
        item.classList.remove("is-done", "is-current");
        if (currentStep > 0 && stepNo < currentStep) item.classList.add("is-done");
        if (currentStep > 0 && stepNo === currentStep) item.classList.add("is-current");
      });
    }

    // Özet bilgiler
    document.getElementById("tr-parties").textContent = `${shipment.senderName} → ${shipment.recipientName}`;
    const destinationText = shipment.airCargoDestinationCode
      ? `Hava Kargo → ${formatAirCity(shipment.airCargoDestinationCode)} (${formatCorridor(shipment.corridor)})`
      : `${formatDistrictDisplay(shipment.district, shipment.districtId)} (${formatCorridor(shipment.corridor)})`;
    document.getElementById("tr-route").textContent = destinationText;
    document.getElementById("tr-vehicle").textContent = shipment.status === "Cancelled"
      ? "—"
      : (shipment.assignedVehicle || "Atama bekleniyor");
    document.getElementById("tr-eta").textContent = shipment.status === "Cancelled"
      ? "—"
      : formatDate(shipment.estimatedDeliveryAt);

    // Müşteri uyarısı varsa önem derecesine göre göster
    const aiWarnBox = document.getElementById("tr-ai-warning");
    if (shipment.aiCustomerWarning) {
      document.getElementById("tr-ai-warning-text").textContent = shipment.aiCustomerWarning;
      aiWarnBox.classList.toggle("is-critical", isCriticalCustomerWarning(shipment));
      aiWarnBox.classList.remove("hidden");
    } else {
      aiWarnBox.classList.remove("is-critical");
      aiWarnBox.classList.add("hidden");
    }

    // Kronolojik hareket geçmişi (Timeline)
    const timeline = document.getElementById("tr-timeline");
    timeline.innerHTML = "";
    const events = Array.isArray(shipment.events) ? shipment.events : [];

    if (events.length === 0) {
      timeline.innerHTML = `<li class="timeline-item"><p class="timeline-desc">Henüz hareket kaydı bulunmuyor.</p></li>`;
    } else {
      events.forEach((ev) => {
        const li = document.createElement("li");
        li.className = "timeline-item";
        li.innerHTML = `
          <div class="timeline-head">
            <span class="badge">${escapeHtml(formatStatus(ev.status))}</span>
            <span class="timeline-time">${escapeHtml(formatDate(ev.timestamp))}</span>
          </div>
          <p class="timeline-desc">${escapeHtml(ev.description)}</p>
        `;
        timeline.appendChild(li);
      });
    }

    resultCard.classList.remove("hidden");
    resultCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    if (btnElement && originalText !== null) {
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

  let hasCompletedLabel = false;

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

    if (restoreDefaults && !hasCompletedLabel) {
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

  function highlightLabelMissingFields(missingFields, detected) {
    if (!shippingLabelEl) return;
    clearLabelMissingState(false);

    const missingKeys = new Set((missingFields || []).map((f) => f.key).filter(Boolean));
    if (missingKeys.size === 0) return;

    shippingLabelEl.classList.add("has-missing");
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
        ? "Girdiğin metin ve ekli dosyalar korundu. Birkaç saniye sonra tekrar deneyebilir veya aşağıdaki manuel gönderi formuyla devam edebilirsin."
        : "",
      showManualFallback = isError
    } = options;
    clearLabelMissingState(false);
    missingCard.classList.toggle("is-error", isError);
    if (missingEyebrow) missingEyebrow.textContent = eyebrow;
    if (missingTitle) missingTitle.textContent = message;
    if (missingDesc) {
      missingDesc.textContent = desc;
      missingDesc.classList.toggle("hidden", !desc);
    }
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
    fallbackManualRow?.classList.toggle("hidden", !showManualFallback);
    if (missingEyebrow) missingEyebrow.textContent = "Velo AI Asistan";
    if (missingTitle) {
      missingTitle.textContent = payload?.message || "Gönderini hazırlayabilmem için birkaç bilgiyi daha paylaşır mısın?";
    }
    if (missingDesc) {
      missingDesc.textContent = "Eksik alanları sağdaki etikette işaretledik. Aşağıdaki başlıklardan veya etikette yanıp sönen alanlardan birine tıklayarak hemen ekleyebilirsin.";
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
        showToast(`En fazla ${MAX_AI_IMAGES} görsel ekleyebilirsin.`, "error");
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
      if (imgs.length > 0) addImages(imgs);
      if (audio) {
        setAudioAttachment(audio);
        showToast("Ses dosyası eklendi.");
      }
      if (imgs.length === 0 && !audio && files.length > 0) {
        showToast("Sadece görsel veya ses dosyaları bırakabilirsin.", "error");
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
      textarea.focus();
    });
  }

  if (sampleAirBtn) {
    sampleAirBtn.addEventListener("click", () => {
      textarea.value = "Ege Medikal A.Ş. (0232 464 82 15) tarafından İstanbul Kadıköy Bağdat Caddesi no 120'deki Dr. Selin Kaya'ya (0533 742 65 18, alıcı mail: velo35lojistik@outlook.com) uçak kargo ile acil 2 kg medikal ilaç paketi gidecek, soğuk zincir lazım.";
      clearValidation();
      hideMissingCard(true);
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

    const text = textarea.value.trim();
    const hasMedia = selectedImages.length > 0 || selectedAudio !== null;

    if (!hasMedia && text.length === 0) {
      showMissingCard({
        message: "Gönderini hazırlayabilmem için gönderici ve alıcının ad-soyad ile telefon numaralarını, teslimat PIN kodunun gönderileceği alıcı e-postasını, varış ilçesini, açık adresi ve paketin içindeki ürünü paylaşır mısın?",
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

    try {
      const result = await runWithAiRetry(
        () => apiFetch("/api/shipments/ai", {
          method: "POST",
          body: buildFormData(),
          timeoutMs: AI_ATTEMPT_TIMEOUT_MS
        }),
        (retryNumber, maxRetries) => {
          const retryMessage = retryNumber < maxRetries
            ? `Yanıt alınamadı, tekrar deneniyor (${retryNumber}/${maxRetries})...`
            : `Yanıt alınamadı, son deneme (${retryNumber}/${maxRetries})...`;
          submitBtn.textContent = retryMessage;
          setLabelAnalyzingState(true, retryMessage);
        }
      );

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

      // Oturum geçmişine (localStorage) kaydet ve listeyi yenile
      saveRecentShipment(result);
      renderRecentShipments();

      if (result.requiresBranchApproval || result.submissionSource === "AiBranchApproval") {
        showToast(
          `Ön kayıt alındı (${result.trackingCode})! Ruhsat kontrolü için gönderiyi şubeye teslim etmeniz gerekir; teslimat PIN kodu dağıtıma çıkıldığında yalnızca alıcının e-postasına gönderilecektir.`,
          "success"
        );
      } else if (result.createdEmailSent) {
        showToast(
          `Gönderi oluşturuldu (${result.trackingCode})! Alıcıya takip bilgisi e-posta ile iletildi; 4 haneli teslimat PIN kodu kargo dağıtıma çıktığında gönderilecektir.`,
          "success"
        );
      } else {
        showToast(`Gönderi oluşturuldu! Takip kodun: ${result.trackingCode}`, "success");
      }
    } catch (err) {
      if (err?.status === 422 && err?.payload?.code === "SECURITY_VIOLATION") {
        showInlineNotice(
          err.message || "Girdiğiniz bilgilerde HTML etiketi veya zararlı kod parçacığı (XSS/script) tespit edildiği için güvenlik politikamız gereği işlem engellendi.",
          true,
          {
            eyebrow: "Güvenlik Filtresi · XSS / Kod Koruması",
            desc: "Gönderi talebi veritabanına kaydedilmedi. HTML etiketi veya script ifadelerini temizleyip yalnızca düz metin olarak tekrar deneyebilirsin.",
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
      } else {
        showInlineNotice(err.message || "Gönderi şu an analiz edilemedi, lütfen tekrar dene.", true);
      }
    } finally {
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
        showToast("Ses kaydı metne çevrildi. Kontrol edip gönderi oluşturabilirsin.", "success");
      } else {
        onFallbackAttach(file);
        showToast("Metin boş döndü; ses kaydı gönderiye eklendi, doğrudan analiz edebilirsin.");
      }
    } catch (err) {
      onFallbackAttach(file);
      showToast(`${err.message} Ses kaydı eklendi, 'Gönderi oluştur' ile doğrudan gönderebilirsin.`, "error");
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
      showToast("Tarayıcın canlı ses kaydını desteklemiyor. Gönderini yazarak veya görsel ekleyerek oluşturabilirsin.", "error");
      return;
    }

    try {
      activeStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      const name = err?.name || "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        showToast("Mikrofon izni reddedildi. Tarayıcı adres çubuğundan mikrofon izni verin.", "error");
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        showToast("Bağlı mikrofon bulunamadı. Gönderini yazarak veya görsel ekleyerek oluşturabilirsin.", "error");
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
  const isBranchApproval = Boolean(data.requiresBranchApproval) || data.submissionSource === "AiBranchApproval";
  const isPendingApproval = data.status === "PendingApproval" || Boolean(data.requiresAdminApproval);
  document.getElementById("lbl-tracking").textContent = data.trackingCode || "—";
  // Güvenlik: 4 haneli teslimat PIN kodu hiçbir zaman termal etikette gösterilmez; kargo dağıtıma çıktığında yalnızca alıcının e-postasına iletilir
  document.getElementById("lbl-pin").textContent = isBranchApproval
    ? "ŞUBE SONRASI"
    : (isPendingApproval ? "ONAY SONRASI" : "DAĞITIMDA");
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
    pendingBanner.textContent = isBranchApproval
      ? "RUHSAT & ŞUBE ÖN KONTROLÜ · YALNIZCA ŞUBEDEN TESLİM ALINIR · PIN ŞUBE SONRASI ALICI MAİLİNE GİDER"
      : "ÖN KAYIT ALINDI · ONAY SONRASI TESLİMAT PIN KODU ALICI MAİLİNE GÖNDERİLİR";
    pendingBanner.classList.toggle("hidden", !isPending);
  }

  // Müşteri uyarısı (operasyonel taşıma rozetleri yalnızca personel/admin panelinde gösterilir)
  const warnBox = document.getElementById("lbl-ai-warn");
  if (warnBox) {
    if (data.aiCustomerWarning) {
      warnBox.innerHTML = `<strong class="warn-prefix"><span class="warn-dot" aria-hidden="true"></span>Uyarı:</strong><span>${escapeHtml(data.aiCustomerWarning)}</span>`;
      warnBox.classList.toggle("is-critical", isCriticalCustomerWarning(data));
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
let triggerQuickQuoteFn = null;

/* --------------------------------------------------------------------------
   6B. HIZLI FİYAT TEKLİFİ HESAPLAYICI (POST /api/shipments/quote)
   -------------------------------------------------------------------------- */
// LogisticsEngine ile birebir aynı formülü tarayıcıda anlık hesaplar (sıfır gecikme, rate-limit riski yok)
function roundCurrency2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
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
  isColdChain = false
}) {
  const isAir = Boolean(airCargoDestinationCode);
  const targetId = isAir ? 19 : (Number(districtId) || 3);
  const district = allDistricts.find((d) => d.id === targetId) || (
    isAir
      ? { id: 19, name: "Adnan Menderes Havalimanı Kargo", corridor: "South", distanceFromKonakKm: 18.2 }
      : { id: 3, name: "Karşıyaka", corridor: "North", distanceFromKonakKm: 11.4 }
  );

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

  const distanceKm = Number(district.distanceFromKonakKm) || 0;
  const baseFee = 85;
  const billableWeight = roundCurrency2(Math.max(safeWeight, safeVolumetric));
  const distanceFee = roundCurrency2(distanceKm * 3.5);
  const volumeFee = roundCurrency2(billableWeight * 18);
  const fragileFee = isFragile ? 45 : 0;
  const subtotalBeforeExpress = baseFee + distanceFee + volumeFee + fragileFee;
  const expressExtraFee = isExpress ? roundCurrency2(subtotalBeforeExpress * 0.4) : 0;
  const coldChainFee = isColdChain ? 120 : 0;
  const airCargoFee = isAir ? 250 : 0;
  const totalFee = roundCurrency2(subtotalBeforeExpress + expressExtraFee + coldChainFee + airCargoFee);

  let recommendedVehicleLabel;
  if (isAir) {
    recommendedVehicleLabel = isColdChain ? "Hava Kargo + Frigorifik" : "Hava Kargo + Kurye";
  } else if (isColdChain) {
    recommendedVehicleLabel = "Frigorifik";
  } else if (packageType === "Pallet" || safeWeight > 1200 || safeVolumetric > 1200) {
    recommendedVehicleLabel = "Kamyonet";
  } else if (safeWeight <= 25 && safeVolumetric <= 20) {
    recommendedVehicleLabel = "Motokurye";
  } else {
    recommendedVehicleLabel = "Panelvan";
  }

  const baseHours = isExpress ? 2.0 : 5.0;
  const totalHours = Math.round((baseHours + distanceKm / 30.0) * 10) / 10;

  return {
    districtId: district.id,
    district: district.name,
    corridor: district.corridor,
    corridorLabel: formatCorridor(district.corridor),
    distanceFromKonakKm: distanceKm,
    airCargoDestinationCode: isAir ? airCargoDestinationCode : null,
    isAirCargo: isAir,
    packageType,
    weightKg: safeWeight,
    volumetricWeight: safeVolumetric,
    billableWeight,
    isFragile,
    isExpress,
    isColdChain,
    recommendedVehicleLabel,
    estimatedDurationHours: totalHours,
    estimatedDurationLabel: isAir
      ? (isExpress ? "Aynı gün uçuş" : "Ertesi iş günü")
      : `~${totalHours.toFixed(1)} saat`,
    totalFee,
    breakdown: {
      baseFee,
      distanceFee,
      volumeFee,
      billableWeight,
      fragileFee,
      expressExtraFee,
      coldChainFee,
      airCargoFee,
      totalFee
    }
  };
}

function initQuickQuote() {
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
    "Ücretlendirme ağırlık ve desi değerlerinden yüksek olanı üzerinden hesaplanır. Kesin ücret, kabul tartımı sonrası teyit edilir.";
  const AIR_DISCLAIMER =
    "Şehir dışı hava kargo başlangıç aktarma tutarıdır. Kesin ücret, kabul tartımı ve uçuş tarifesi sonrası teyit edilir.";

  let quoteMode = "izmir";
  let selectedPkg = "Box";
  let lastQuoteResult = null;

  function setMode(nextMode) {
    quoteMode = nextMode === "air" ? "air" : "izmir";
    modeIzmirBtn?.classList.toggle("is-active", quoteMode === "izmir");
    modeAirBtn?.classList.toggle("is-active", quoteMode === "air");
    districtWrap?.classList.toggle("hidden", quoteMode === "air");
    airWrap?.classList.toggle("hidden", quoteMode !== "air");
    recomputeQuote();
  }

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

    if (quoteMode === "air") {
      const cityName = formatAirCity(airSelect?.value || "IST");
      corridorBadge.textContent = `Hava Kargo · ${cityName}`;
      if (distanceLabelEl) distanceLabelEl.textContent = "Çıkış Aktarma";
      distanceEl.textContent = "Havalimanı · 18.2 km";
      etaEl.textContent = expressChk?.checked ? "Aynı gün uçuş" : "Ertesi iş günü";
      routeSummaryEl.textContent = `Merkez Şube → Hava Kargo (${cityName}) · Ağırlık veya ölçü girin.`;
      if (disclaimerEl) disclaimerEl.textContent = AIR_DISCLAIMER;
    } else {
      const selectedId = Number(districtSelect?.value) || 3;
      const d = allDistricts.find((item) => item.id === selectedId);
      corridorBadge.textContent = d ? `${formatCorridor(d.corridor)} Koridoru` : "İzmir İçi";
      if (distanceLabelEl) distanceLabelEl.textContent = "Şubeye Mesafe";
      distanceEl.textContent = d ? `${Number(d.distanceFromKonakKm).toFixed(1)} km` : "— km";
      etaEl.textContent = "— saat";
      routeSummaryEl.textContent = d
        ? `Merkez Şube → ${d.name} · Ağırlık veya ölçü girdiğinde ücret hesaplanır.`
        : "Ağırlık veya paket ölçüsü girdiğinde ücret anında hesaplanır.";
      if (disclaimerEl) disclaimerEl.textContent = DEFAULT_DISCLAIMER;
    }

    breakdownList.innerHTML = `<li class="quote-breakdown-empty"><span>Fiyat dökümünü görmek için ağırlık (kg) veya paket ölçüsü girin.</span></li>`;
  }

  function buildPayload() {
    const m = readQuoteMeasures();
    const weightKg = m.rawWeight !== null ? Math.max(0.1, m.rawWeight) : 0.5;
    const volumetricWeight = m.rawDesi !== null ? Math.max(0.5, m.rawDesi) : null;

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
      isColdChain: Boolean(coldChk?.checked)
    };
  }

  function renderQuote(data) {
    lastQuoteResult = data;
    totalPriceEl.textContent = formatCurrency(data.totalFee);
    const isAir = Boolean(data.airCargoDestinationCode);
    const airCity = isAir ? formatAirCity(data.airCargoDestinationCode) : "";

    corridorBadge.textContent = isAir
      ? `Hava Kargo · ${airCity}`
      : `${data.corridorLabel} Koridoru`;

    const destLabel = isAir
      ? `Hava Kargo (${airCity})`
      : formatDistrictDisplay(data.district, data.districtId);
    routeSummaryEl.textContent = `Merkez Şube → ${destLabel} · ${formatPackageType(data.packageType)} (${data.billableWeight} kg/desi)`;

    if (distanceLabelEl) {
      distanceLabelEl.textContent = isAir ? "Çıkış Aktarma" : "Şubeye Mesafe";
    }
    distanceEl.textContent = isAir
      ? `Havalimanı · ${Number(data.distanceFromKonakKm).toFixed(1)} km`
      : `${Number(data.distanceFromKonakKm).toFixed(1)} km`;
    etaEl.textContent = data.estimatedDurationLabel || `~${Number(data.estimatedDurationHours).toFixed(1)} saat`;
    vehicleEl.textContent = data.recommendedVehicleLabel || "—";
    if (disclaimerEl) {
      disclaimerEl.textContent = isAir ? AIR_DISCLAIMER : DEFAULT_DISCLAIMER;
    }

    const b = data.breakdown || {};
    const rows = [
      { label: "Taban gönderi ücreti", val: b.baseFee },
      {
        label: isAir
          ? `Havalimanı transferi (${Number(data.distanceFromKonakKm).toFixed(1)} km × 3,5 ₺)`
          : `Mesafe ücreti (${Number(data.distanceFromKonakKm).toFixed(1)} km × 3,5 ₺)`,
        val: b.distanceFee
      },
      { label: `Ağırlık / Desi ücreti (${b.billableWeight} × 18 ₺)`, val: b.volumeFee }
    ];
    if (Number(b.fragileFee) > 0) rows.push({ label: "Kırılacak özel koruma", val: b.fragileFee });
    if (Number(b.expressExtraFee) > 0) rows.push({ label: "Ekspres hızlı teslimat (+%40)", val: b.expressExtraFee });
    if (Number(b.coldChainFee) > 0) rows.push({ label: "Soğuk zincir (Frigorifik)", val: b.coldChainFee });
    if (Number(b.airCargoFee) > 0) rows.push({ label: `Hava kargo başlangıç aktarma (${airCity})`, val: b.airCargoFee });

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
      routeSummaryEl.textContent = result.error;
      breakdownList.innerHTML = `<li class="quote-breakdown-empty"><span style="color:var(--error-text);">${escapeHtml(result.error)}</span></li>`;
      return;
    }
    renderQuote(result);
  }

  triggerQuickQuoteFn = recomputeQuote;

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
    const starterSentence = `${targetName} için ${modePhrase}${measureText}${pkgLabel} göndereceğim${extraText}. `;

    if (typeof switchComposerModeFn === "function") switchComposerModeFn("ai");
    if (aiTextarea) {
      aiTextarea.value = starterSentence;
      aiTextarea.focus();
      aiTextarea.setSelectionRange(starterSentence.length, starterSentence.length);
    }
    document.getElementById("how-it-works")?.scrollIntoView({ behavior: "smooth", block: "start" });
    showToast("Teklif bilgileri Velo AI kutusuna eklendi; gönderici, alıcı, adres ve ürünü devamına yazabilirsin.", "success");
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

  function openManualAndFocus() {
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
    const result = calculateLocalQuote({
      districtId: isAir ? 19 : (Number(districtSelect?.value) || 3),
      airCargoDestinationCode: isAir ? (airSelect?.value || "IST") : null,
      packageType: pkgSelect?.value || "Box",
      weightKg: hasWeight ? Math.max(0.1, rawWeight) : 0.5,
      volumetricWeight: hasDesi ? Math.max(0.1, rawDesi) : null,
      isFragile: Boolean(fragileChk?.checked),
      isExpress: Boolean(expressChk?.checked),
      isColdChain: Boolean(coldChk?.checked)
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

  const FIELD_INPUT_MAP = {
    senderName: "man-sender-name",
    senderPhone: "man-sender-phone",
    recipientName: "man-recipient-name",
    recipientPhone: "man-recipient-phone",
    recipientEmail: "man-recipient-email",
    districtId: "man-district",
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

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearManualFieldErrors();

    const measureCheck = validateManualMeasureInline(true);
    if (measureCheck.summary) {
      showToast(measureCheck.summary, "error");
      (measureCheck.weightKg ? weightInput : desiInput)?.focus();
      return;
    }

    const isAir = deliveryModeSelect?.value === "air";
    const payload = {
      senderName: document.getElementById("man-sender-name").value.trim(),
      senderPhone: document.getElementById("man-sender-phone").value.trim(),
      recipientName: document.getElementById("man-recipient-name").value.trim(),
      recipientPhone: document.getElementById("man-recipient-phone").value.trim(),
      recipientEmail: document.getElementById("man-recipient-email").value.trim(),
      districtId: isAir ? 19 : (Number(districtSelect?.value) || null),
      airCargoDestinationCode: isAir ? (airSelect?.value || "IST") : null,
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
      manDimsBox?.classList.add("hidden");
      if (manDimToggleBtn) manDimToggleBtn.textContent = "Ölçüden hesapla";
      syncDeliveryModeUi();
      manualFormOpenedAt = Date.now();

      showToast(
        `Gönderi talebiniz alındı (${result.trackingCode})! Operasyon onayı ardından alıcıya takip bilgisi iletilecek; teslimat PIN kodu ise dağıtıma çıkıldığında gönderilecektir.`,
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
    populateDistrictSelect(document.getElementById("quote-district"), allDistricts, 3);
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
   11. SAYFA BAŞLATICI
   -------------------------------------------------------------------------- */
document.addEventListener("DOMContentLoaded", () => {
  initTheme();
  initNavbar();
  initHeroSlider();
  initTracking();
  initQuickQuote();
  initAiShipment();
  initComposerModeAndManualForm();
  initCorridorNetwork();
  initFeatureCards();
  initContactForm();
  initFaqAccordion();
  initSectionScrollSpy();
  initScrollingPlaceholders();
});