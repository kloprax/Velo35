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

// Backend'den gelen ASCII koridor adlarını Türkçe karşılığına çevirir
function formatKoridor(koridor) {
  const map = {
    Merkez: "Merkez",
    Kuzey: "Kuzey",
    Dogu: "Doğu",
    Guney: "Güney",
    Bati: "Batı"
  };
  return map[koridor] || koridor || "—";
}

// Backend'den gelen ASCII kargo durumlarını Türkçe karşılığına çevirir
function formatDurum(durum) {
  const map = {
    Alindi: "Alındı",
    Aktarmada: "Aktarmada",
    Dagitimda: "Dağıtımda",
    TeslimEdildi: "Teslim Edildi",
    IptalEdildi: "İptal Edildi"
  };
  return map[durum] || durum || "—";
}

// ISO tarih metnini Türkiye formatına çevirir (Örn: 30.11.2026 19:30)
function formatTarih(isoString) {
  if (!isoString) return "—";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "—";

  const gun = String(d.getDate()).padStart(2, "0");
  const ay = String(d.getMonth() + 1).padStart(2, "0");
  const yil = d.getFullYear();
  const saat = String(d.getHours()).padStart(2, "0");
  const dk = String(d.getMinutes()).padStart(2, "0");
  return `${gun}.${ay}.${yil} ${saat}:${dk}`;
}

// Ücret değerini Türk Lirası formatında gösterir
function formatPara(tutar) {
  const sayi = Number(tutar);
  if (Number.isNaN(sayi)) return "0,00 ₺";
  return `${sayi.toLocaleString("tr-TR", {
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
      const hataMesaji = (data && data.mesaj) ? data.mesaj : `İşlem başarısız oldu (Kod: ${response.status}).`;
      throw new Error(hataMesaji);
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
   4. HERO SLAYT GEÇİŞİ (3,5 SANİYEDE BİR SENKRON BAŞLIK + GÖRSEL)
   -------------------------------------------------------------------------- */
function initHeroSlider() {
  const slides = document.querySelectorAll(".hero-slide");
  const titles = document.querySelectorAll(".hero-title-item");
  const dots = document.querySelectorAll(".hero-dot");
  if (slides.length === 0) return;

  let activeIndex = 0;

  setInterval(() => {
    slides[activeIndex].classList.remove("is-active");
    titles[activeIndex].classList.remove("is-active");
    dots[activeIndex].classList.remove("is-active");

    activeIndex = (activeIndex + 1) % slides.length;

    slides[activeIndex].classList.add("is-active");
    titles[activeIndex].classList.add("is-active");
    dots[activeIndex].classList.add("is-active");
  }, 3500);
}

/* --------------------------------------------------------------------------
   5. CANLI KARGO TAKİBİ (GET /api/kargo/takip/{takipKodu})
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
    const kod = input.value.trim().toUpperCase();

    if (!kod) {
      showToast("Lütfen bir takip kodu girin (Örn: VL-10482).", "error");
      input.focus();
      return;
    }

    await sorgulaVeGoster(kod, submitBtn);
  });
}

// Takip kodunu API'den sorgular ve sonuç kartını doldurur (Son gönderiler listesi de bunu çağırır)
async function sorgulaVeGoster(takipKodu, btnElement = null) {
  const resultCard = document.getElementById("track-result-card");
  const originalText = btnElement ? btnElement.innerHTML : null;

  if (btnElement) {
    btnElement.disabled = true;
    btnElement.textContent = "Sorgulanıyor...";
  }

  try {
    const kargo = await apiFetch(`/api/kargo/takip/${encodeURIComponent(takipKodu)}`);

    // Başlık ve durum rozeti
    document.getElementById("tr-code").textContent = kargo.takipKodu;
    const statusBadge = document.getElementById("tr-status-badge");
    statusBadge.textContent = formatDurum(kargo.durum);
    statusBadge.className = "badge";
    if (kargo.durum === "IptalEdildi") {
      statusBadge.classList.add("badge-error");
    } else if (kargo.durum === "TeslimEdildi") {
      statusBadge.classList.add("badge-success");
    } else {
      statusBadge.classList.add("badge-dark");
    }

    // 4 aşamalı durum çubuğu (İptal edildiyse çubuğu gizle)
    const stepper = document.getElementById("tr-stepper");
    if (kargo.durum === "IptalEdildi") {
      stepper.classList.add("hidden");
    } else {
      stepper.classList.remove("hidden");
      const currentStep = Number(kargo.durumKodu) || 1;
      stepper.querySelectorAll(".step-item").forEach((item) => {
        const stepNo = Number(item.getAttribute("data-step"));
        item.classList.remove("is-done", "is-current");
        if (stepNo < currentStep) item.classList.add("is-done");
        if (stepNo === currentStep) item.classList.add("is-current");
      });
    }

    // Özet bilgiler
    document.getElementById("tr-parties").textContent = `${kargo.gondericiAd} → ${kargo.aliciAd}`;
    const varisMetni = kargo.havaKargoVarisKodu
      ? `${kargo.ilce} → ${kargo.havaKargoVarisKodu} (${formatKoridor(kargo.koridor)})`
      : `${kargo.ilce} (${formatKoridor(kargo.koridor)})`;
    document.getElementById("tr-route").textContent = varisMetni;
    document.getElementById("tr-vehicle").textContent = kargo.atananArac || "Atama bekleniyor";
    document.getElementById("tr-eta").textContent = formatTarih(kargo.tahminiTeslimatTarihi);

    // AI Müşteri Uyarısı varsa göster
    const aiWarnBox = document.getElementById("tr-ai-warning");
    if (kargo.aiMusteriUyarisi) {
      document.getElementById("tr-ai-warning-text").textContent = kargo.aiMusteriUyarisi;
      aiWarnBox.classList.remove("hidden");
    } else {
      aiWarnBox.classList.add("hidden");
    }

    // Kronolojik hareket geçmişi (Timeline)
    const timeline = document.getElementById("tr-timeline");
    timeline.innerHTML = "";
    const hareketler = Array.isArray(kargo.hareketler) ? kargo.hareketler : [];

    if (hareketler.length === 0) {
      timeline.innerHTML = `<li class="timeline-item"><p class="timeline-desc">Henüz hareket kaydı bulunmuyor.</p></li>`;
    } else {
      hareketler.forEach((h) => {
        const li = document.createElement("li");
        li.className = "timeline-item";
        li.innerHTML = `
          <div class="timeline-head">
            <span class="badge">${escapeHtml(formatDurum(h.durum))}</span>
            <span class="timeline-time">${escapeHtml(formatTarih(h.zamanDamgasi))}</span>
          </div>
          <p class="timeline-desc">${escapeHtml(h.aciklama)}</p>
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
   6. VELO AI HIZLI GÖNDERİ, WEB SPEECH MİKROFON & TERMAL ETİKET
   -------------------------------------------------------------------------- */
function initAiShipment() {
  const form = document.getElementById("ai-shipment-form");
  const textarea = document.getElementById("ai-prompt-input");
  const errorEl = document.getElementById("ai-prompt-error");
  const submitBtn = document.getElementById("ai-submit-btn");
  const sampleIzmirBtn = document.getElementById("sample-izmir-btn");
  const sampleAirBtn = document.getElementById("sample-air-btn");
  const printBtn = document.getElementById("print-label-btn");

  if (!form || !textarea) return;

  // Örnek taslak doldurma butonları (Hem İzmir içi hem ADB hava kargo)
  if (sampleIzmirBtn) {
    sampleIzmirBtn.addEventListener("click", () => {
      textarea.value = "Ben Mert, Karşıyaka Bostanlı Cemal Gürsel Caddesi no 42'de oturan Ahmet Yılmaz'a acil olarak 1 adet laptop göndereceğim. Kırılacak eşya.";
      errorEl.textContent = "";
      textarea.classList.remove("is-invalid");
      textarea.focus();
    });
  }

  if (sampleAirBtn) {
    sampleAirBtn.addEventListener("click", () => {
      textarea.value = "İstanbul'a uçak kargo ile acil 2 kg medikal ilaç paketi gidecek, soğuk zincir lazım. Alıcı Dr. Selin Kaya.";
      errorEl.textContent = "";
      textarea.classList.remove("is-invalid");
      textarea.focus();
    });
  }

  // Etiket yazdırma (CSS @media print sayesinde sadece fiş yazdırılır)
  if (printBtn) {
    printBtn.addEventListener("click", () => window.print());
  }

  // Tarayıcı yerleşik Web Speech API (Türkçe sesli dikte)
  initVoiceDictation(textarea);

  // Gönderi oluşturma isteği -> POST /api/kargo/ai
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const metin = textarea.value.trim();

    if (metin.length < 10) {
      errorEl.textContent = "Lütfen alıcı, adres veya paket bilgisini içeren kısa bir cümle yazın.";
      textarea.classList.add("is-invalid");
      textarea.focus();
      return;
    }

    errorEl.textContent = "";
    textarea.classList.remove("is-invalid");
    submitBtn.disabled = true;
    submitBtn.textContent = "Velo AI analiz ediyor...";

    try {
      const sonuc = await apiFetch("/api/kargo/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ metin })
      });

      // Sağdaki beyaz termal etiketi dinamik doldur
      updateShippingLabel(sonuc);

      // Oturum geçmişine (localStorage) kaydet ve listeyi yenile
      saveRecentShipment(sonuc);
      renderRecentShipments();

      showToast(`Gönderi oluşturuldu! Takip kodun: ${sonuc.takipKodu}`, "success");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Gönderi oluştur";
    }
  });
}

// Tarayıcı destekliyorsa mikrofonla Türkçe dikte özelliğini açar, desteklemiyorsa gizler
function initVoiceDictation(textarea) {
  const micBtn = document.getElementById("mic-btn");
  if (!micBtn) return;

  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    micBtn.classList.add("hidden");
    return;
  }

  const recognition = new SpeechRecognition();
  recognition.lang = "tr-TR";
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  let isListening = false;

  micBtn.addEventListener("click", () => {
    if (isListening) {
      recognition.stop();
      return;
    }
    try {
      recognition.start();
    } catch {
      showToast("Mikrofon başlatılamadı.", "error");
    }
  });

  recognition.addEventListener("start", () => {
    isListening = true;
    micBtn.classList.add("is-listening");
    showToast("Dinleniyor... Gönderini söyleyebilirsin.");
  });

  recognition.addEventListener("result", (event) => {
    const spoken = event.results[0][0].transcript;
    textarea.value = textarea.value ? `${textarea.value.trim()} ${spoken}` : spoken;
  });

  recognition.addEventListener("error", () => {
    showToast("Ses algılanamadı veya mikrofon izni verilmedi.", "error");
  });

  recognition.addEventListener("end", () => {
    isListening = false;
    micBtn.classList.remove("is-listening");
  });
}

// POST /api/kargo/ai yanıtıyla sağdaki termal etiketi günceller
function updateShippingLabel(data) {
  document.getElementById("lbl-tracking").textContent = data.takipKodu || "—";
  document.getElementById("lbl-pin").textContent = data.teslimatPin || "----";
  document.getElementById("lbl-sender").textContent = data.gondericiAd || "—";
  document.getElementById("lbl-receiver").textContent = data.aliciAd || "—";
  document.getElementById("lbl-district").textContent = data.havaKargoVarisKodu
    ? `${data.ilce} → ${data.havaKargoVarisKodu}`
    : (data.ilce || "—");
  document.getElementById("lbl-corridor").textContent = formatKoridor(data.koridor);
  document.getElementById("lbl-address").textContent = data.acikAdres || "Belirtilmedi";
  document.getElementById("lbl-specs").textContent = `${data.paketTipi || "Koli"} · ${data.agirlikKg} kg · ${data.desi} desi`;
  document.getElementById("lbl-eta").textContent = formatTarih(data.tahminiTeslimatTarihi);
  document.getElementById("lbl-price").textContent = formatPara(data.ucret);

  // Özel taşıma rozetleri (Kırılacak, Ekspres, Soğuk Zincir, Hava Kargo)
  const tagsWrap = document.getElementById("lbl-tags");
  tagsWrap.innerHTML = "";
  const tags = [];
  if (data.kirilacakMi) tags.push("KIRILACAK");
  if (data.ekspresMi) tags.push("EKSPRES");
  if (data.sogukZincirMi) tags.push("SOĞUK ZİNCİR");
  if (data.havaKargoVarisKodu) tags.push(`ADB → ${data.havaKargoVarisKodu}`);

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

  // AI müşteri uyarısı
  const warnBox = document.getElementById("lbl-ai-warn");
  if (data.aiMusteriUyarisi) {
    warnBox.textContent = `AI Uyarısı: ${data.aiMusteriUyarisi}`;
    warnBox.classList.remove("hidden");
  } else {
    warnBox.classList.add("hidden");
  }
}

/* --------------------------------------------------------------------------
   7. İZMİR KORİDOR AĞI (GET /api/ilce) & SON OLUŞTURULAN GÖNDERİLER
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
    allDistricts = await apiFetch("/api/ilce");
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
    ? allDistricts.filter((item) => item.koridor === selectedCorridor)
    : allDistricts;

  if (countEl) {
    countEl.textContent = `${filtered.length} hizmet noktası`;
  }

  if (filtered.length === 0) {
    grid.innerHTML = `<p style="color:var(--text-muted); font-size:0.9rem;">Bu koridorda kayıt bulunamadı.</p>`;
    return;
  }

  grid.innerHTML = filtered.map((ilce) => `
    <div class="district-card">
      <div class="district-top">
        <span class="district-name">${escapeHtml(ilce.ad)}</span>
        <span class="badge">${escapeHtml(formatKoridor(ilce.koridor))}</span>
      </div>
      <div class="district-meta">
        <span>Konak'a mesafe</span>
        <strong>${Number(ilce.konakMesafeKm).toFixed(1)} km</strong>
      </div>
    </div>
  `).join("");
}

// AI ile oluşturulan kargoyu localStorage listesine ekler
function saveRecentShipment(kargo) {
  let list = [];
  try {
    list = JSON.parse(localStorage.getItem(RECENT_SHIPMENTS_KEY) || "[]");
  } catch {
    list = [];
  }

  // En yeni en üstte olacak şekilde en fazla 6 gönderi sakla
  const yeniKayit = {
    takipKodu: kargo.takipKodu,
    aliciAd: kargo.aliciAd,
    ilce: kargo.ilce,
    koridor: kargo.koridor,
    ucret: kargo.ucret
  };

  list = [yeniKayit, ...list.filter((item) => item.takipKodu !== kargo.takipKodu)].slice(0, 6);
  localStorage.setItem(RECENT_SHIPMENTS_KEY, JSON.stringify(list));
}

// "Son Oluşturduğun Gönderiler" alanını ekrana çizer; tıklandığında takibi açar
function renderRecentShipments() {
  const wrapper = document.getElementById("recent-shipments");
  const listEl = document.getElementById("recent-list");
  if (!wrapper || !listEl) return;

  let list = [];
  try {
    list = JSON.parse(localStorage.getItem(RECENT_SHIPMENTS_KEY) || "[]");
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
        <strong class="mono">${escapeHtml(item.takipKodu)}</strong>
        <span class="badge">${escapeHtml(formatKoridor(item.koridor))}</span>
      </div>
      <span style="font-size:0.86rem; color:var(--text-body);">${escapeHtml(item.aliciAd)} · ${escapeHtml(item.ilce)}</span>
      <span class="mono" style="font-size:0.78rem; color:var(--text-muted);">${escapeHtml(formatPara(item.ucret))} · Takip için tıkla</span>
    `;

    btn.addEventListener("click", () => {
      const trackInput = document.getElementById("track-code-input");
      if (trackInput) trackInput.value = item.takipKodu;
      sorgulaVeGoster(item.takipKodu);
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
   9. İLETİŞİM FORMU (JS DOM DOĞRULAMA + CANLI SAYAÇ + POST /api/iletisim)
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

    const adSoyadFirma = nameInput.value.trim();
    const eposta = emailInput.value.trim();
    const mesaj = msgInput.value.trim();
    let isValid = true;

    if (!adSoyadFirma) {
      nameError.textContent = "Ad soyad veya firma adı zorunludur.";
      nameInput.classList.add("is-invalid");
      isValid = false;
    }

    if (!eposta) {
      emailError.textContent = "E-posta adresi zorunludur.";
      emailInput.classList.add("is-invalid");
      isValid = false;
    } else if (!emailRegex.test(eposta)) {
      emailError.textContent = "Lütfen geçerli bir e-posta adresi girin.";
      emailInput.classList.add("is-invalid");
      isValid = false;
    }

    if (!mesaj) {
      msgError.textContent = "Mesaj alanı boş bırakılamaz.";
      msgInput.classList.add("is-invalid");
      isValid = false;
    }

    if (!isValid) return;

    submitBtn.disabled = true;
    submitBtn.textContent = "Gönderiliyor...";

    try {
      const sonuc = await apiFetch("/api/iletisim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adSoyadFirma, eposta, mesaj })
      });

      showToast(sonuc.mesaj || "Talebiniz başarıyla alındı.", "success");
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