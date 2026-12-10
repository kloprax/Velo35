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

// ISO tarih metnini Türkiye formatına çevirir (Örn: 30.11.2026 19:30)
function formatDate(isoString) {
  if (!isoString) return "—";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "—";

  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const year = date.getFullYear();
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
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

// HTML enjeksiyonunu (XSS) önlemek için metinleri güvenli hale getirir
function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text ?? "";
  return div.innerHTML;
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

// Tüm fetch istekleri için ortak hata yakalayıcı
async function apiFetch(path, options = {}) {
  try {
    const response = await fetch(`${API_BASE}${path}`, options);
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
      throw new Error(errorMessage);
    }

    return data;
  } catch (err) {
    // Sunucu kapalıysa veya yerel önizleme (file://) yapılıyorsa kullanıcı dostu mesaj üret
    if (err instanceof TypeError) {
      throw new Error("Sunucuya ulaşılamadı. Bu işlem ASP.NET Core sunucusu çalıştığında aktif olur.");
    }
    throw err;
  }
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
    document.getElementById("tr-code").textContent = shipment.trackingCode;
    const statusBadge = document.getElementById("tr-status-badge");
    statusBadge.textContent = formatStatus(shipment.status);
    statusBadge.className = "badge";
    if (shipment.status === "Cancelled") {
      statusBadge.classList.add("badge-error");
    } else if (shipment.status === "Delivered") {
      statusBadge.classList.add("badge-success");
    } else {
      statusBadge.classList.add("badge-dark");
    }

    // 4 aşamalı durum çubuğu (İptal edildiyse çubuğu gizle)
    const stepper = document.getElementById("tr-stepper");
    if (shipment.status === "Cancelled") {
      stepper.classList.add("hidden");
    } else {
      stepper.classList.remove("hidden");
      const currentStep = Number(shipment.statusCode) || 1;
      stepper.querySelectorAll(".step-item").forEach((item) => {
        const stepNo = Number(item.getAttribute("data-step"));
        item.classList.remove("is-done", "is-current");
        if (stepNo < currentStep) item.classList.add("is-done");
        if (stepNo === currentStep) item.classList.add("is-current");
      });
    }

    // Özet bilgiler
    document.getElementById("tr-parties").textContent = `${shipment.senderName} → ${shipment.recipientName}`;
    const destinationText = shipment.airCargoDestinationCode
      ? `${shipment.district} → ${shipment.airCargoDestinationCode} (${formatCorridor(shipment.corridor)})`
      : `${shipment.district} (${formatCorridor(shipment.corridor)})`;
    document.getElementById("tr-route").textContent = destinationText;
    document.getElementById("tr-vehicle").textContent = shipment.assignedVehicle || "Atama bekleniyor";
    document.getElementById("tr-eta").textContent = formatDate(shipment.estimatedDeliveryAt);

    // AI Müşteri Uyarısı varsa göster
    const aiWarnBox = document.getElementById("tr-ai-warning");
    if (shipment.aiCustomerWarning) {
      document.getElementById("tr-ai-warning-text").textContent = shipment.aiCustomerWarning;
      aiWarnBox.classList.remove("hidden");
    } else {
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

  if (!form || !textarea) return;

  // Ekli medya durumu
  let selectedImages = []; // { file: File, url: string }
  let selectedAudio = null; // { file: File, url: string } | null
  let isTranscribing = false;

  function clearValidation() {
    errorEl.textContent = "";
    composerBox?.classList.remove("is-invalid");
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
      textarea.value = "Ben Mert, Karşıyaka Bostanlı Cemal Gürsel Caddesi no 42'de oturan Ahmet Yılmaz'a acil olarak 1 adet laptop göndereceğim. Kırılacak eşya.";
      clearValidation();
      textarea.focus();
    });
  }

  if (sampleAirBtn) {
    sampleAirBtn.addEventListener("click", () => {
      textarea.value = "İstanbul'a uçak kargo ile acil 2 kg medikal ilaç paketi gidecek, soğuk zincir lazım. Alıcı Dr. Selin Kaya.";
      clearValidation();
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

    if (!hasMedia && text.length < 8) {
      setValidationError("Lütfen kısa bir gönderi talimatı yazın, görsel ekleyin veya ses kaydı gönderin.");
      textarea.focus();
      return;
    }

    clearValidation();
    const formData = new FormData();
    if (text) formData.append("text", text);
    selectedImages.forEach((item) => formData.append("images", item.file, item.file.name));
    if (selectedAudio) formData.append("audio", selectedAudio.file, selectedAudio.file.name);

    submitBtn.disabled = true;
    submitBtn.textContent = hasMedia ? "Medya ve bilgiler analiz ediliyor..." : "Velo AI analiz ediyor...";

    try {
      const result = await apiFetch("/api/shipments/ai", {
        method: "POST",
        body: formData
      });

      // Sağdaki beyaz termal etiketi dinamik doldur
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

      showToast(`Gönderi oluşturuldu! Takip kodun: ${result.trackingCode}`, "success");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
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
    transcribingBar?.classList.remove("hidden");
    if (micBtn) micBtn.disabled = true;
    onBusyChange(true);

    try {
      const formData = new FormData();
      formData.append("audio", file, file.name);
      const data = await apiFetch("/api/shipments/ai/transcribe", {
        method: "POST",
        body: formData
      });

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
      showToast("Tarayıcın canlı ses kaydını desteklemiyor. 'Ses dosyası' butonuyla kayıt yükleyebilirsin.", "error");
      return;
    }

    try {
      activeStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      const name = err?.name || "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        showToast("Mikrofon izni reddedildi. Tarayıcı adres çubuğundan mikrofon izni verin.", "error");
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        showToast("Bağlı mikrofon bulunamadı. 'Ses dosyası' ile kayıt yükleyebilirsin.", "error");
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

// POST /api/shipments/ai yanıtıyla sağdaki termal etiketi günceller
function updateShippingLabel(data) {
  document.getElementById("lbl-tracking").textContent = data.trackingCode || "—";
  document.getElementById("lbl-pin").textContent = data.deliveryPin || "----";
  document.getElementById("lbl-sender").textContent = data.senderName || "—";
  document.getElementById("lbl-receiver").textContent = data.recipientName || "—";
  document.getElementById("lbl-district").textContent = data.airCargoDestinationCode
    ? `${data.district} → ${data.airCargoDestinationCode}`
    : (data.district || "—");
  document.getElementById("lbl-corridor").textContent = formatCorridor(data.corridor);
  document.getElementById("lbl-address").textContent = data.streetAddress || "Belirtilmedi";
  document.getElementById("lbl-specs").textContent = `${formatPackageType(data.packageType)} · ${data.weightKg} kg · ${data.volumetricWeight} desi`;
  document.getElementById("lbl-eta").textContent = formatDate(data.estimatedDeliveryAt);
  document.getElementById("lbl-price").textContent = formatCurrency(data.fee);

  // Özel taşıma rozetleri (Kırılacak, Ekspres, Soğuk Zincir, Hava Kargo)
  const tagsWrap = document.getElementById("lbl-tags");
  tagsWrap.innerHTML = "";
  const tags = [];
  if (data.isFragile) tags.push("KIRILACAK");
  if (data.isExpress) tags.push("EKSPRES");
  if (data.isColdChain) tags.push("SOĞUK ZİNCİR");
  if (data.airCargoDestinationCode) tags.push(`ADB → ${data.airCargoDestinationCode}`);

  if (tags.length > 0) {
    tags.forEach((tag) => {
      const span = document.createElement("span");
      span.className = "label-tag";
      span.textContent = tag;
      tagsWrap.appendChild(span);
    });
    tagsWrap.classList.remove("hidden");
  } else {
    tagsWrap.classList.add("hidden");
  }

  // AI müşteri uyarısı
  const warnBox = document.getElementById("lbl-ai-warn");
  if (data.aiCustomerWarning) {
    warnBox.textContent = `AI Uyarısı: ${data.aiCustomerWarning}`;
    warnBox.classList.remove("hidden");
  } else {
    warnBox.classList.add("hidden");
  }
}

/* --------------------------------------------------------------------------
   7. İZMİR KORİDOR AĞI (GET /api/districts) & SON OLUŞTURULAN GÖNDERİLER
   -------------------------------------------------------------------------- */
async function initCorridorNetwork() {
  const filtersWrap = document.getElementById("corridor-filters");
  const grid = document.getElementById("districts-grid");
  const clearRecentBtn = document.getElementById("clear-recent-btn");

  // Oturumda oluşturulan gönderileri localStorage'dan yükle
  renderRecentShipments();

  if (clearRecentBtn) {
    clearRecentBtn.addEventListener("click", () => {
      localStorage.removeItem(RECENT_SHIPMENTS_KEY);
      renderRecentShipments();
    });
  }

  // Koridor filtre düğmeleri
  if (filtersWrap) {
    filtersWrap.addEventListener("click", (e) => {
      const btn = e.target.closest(".filter-pill");
      if (!btn) return;

      filtersWrap.querySelectorAll(".filter-pill").forEach((p) => p.classList.remove("is-active"));
      btn.classList.add("is-active");
      renderDistricts(btn.getAttribute("data-corridor") || "");
    });
  }

  // İzmir'in 19 hizmet noktasını backend'den çek
  try {
    allDistricts = await apiFetch("/api/districts");
    renderDistricts("");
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

// Seçili koridora göre İzmir noktalarını ve Konak'a mesafesini listeler
function renderDistricts(selectedCorridor) {
  const grid = document.getElementById("districts-grid");
  const countEl = document.getElementById("corridor-count");
  if (!grid) return;

  const filtered = selectedCorridor
    ? allDistricts.filter((item) => item.corridor === selectedCorridor)
    : allDistricts;

  if (countEl) {
    countEl.textContent = `${filtered.length} hizmet noktası`;
  }

  if (filtered.length === 0) {
    grid.innerHTML = `<p style="color:var(--text-muted); font-size:0.9rem;">Bu koridorda kayıt bulunamadı.</p>`;
    return;
  }

  grid.innerHTML = filtered.map((district) => `
    <div class="district-card">
      <div class="district-top">
        <span class="district-name">${escapeHtml(district.name)}</span>
        <span class="badge">${escapeHtml(formatCorridor(district.corridor))}</span>
      </div>
      <div class="district-meta">
        <span>Konak'a mesafe</span>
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
    district: shipment.district,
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
   8. NEDEN VELO35? KARTLARI (DOKUNMATİK OYNAT / DURDUR ETKİLEŞİMİ)
   -------------------------------------------------------------------------- */
function initFeatureCards() {
  document.querySelectorAll(".feature-card").forEach((card) => {
    const touchBtn = card.querySelector(".feature-touch-btn");
    if (!touchBtn) return;

    touchBtn.addEventListener("click", () => {
      const isPlaying = card.classList.toggle("is-playing");
      touchBtn.textContent = isPlaying ? "Durdur" : "Oynat";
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
   11. SAYFA BAŞLATICI
   -------------------------------------------------------------------------- */
document.addEventListener("DOMContentLoaded", () => {
  initTheme();
  initNavbar();
  initHeroSlider();
  initTracking();
  initAiShipment();
  initCorridorNetwork();
  initFeatureCards();
  initContactForm();
  initFaqAccordion();
});