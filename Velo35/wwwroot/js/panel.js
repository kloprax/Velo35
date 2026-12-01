/* ==========================================================================
   VELO35 - OPERASYON VE ADMİN PANELİ JAVASCRIPT (js/panel.js)
   Sadece panel.html giriş, JWT oturum ve operasyon/admin API çağrılarını yönetir.
   ========================================================================== */

// Göreli API adresi: ASP.NET Core wwwroot içinde port değişse bile doğrudan çalışır
const API_BASE = "";

// localStorage anahtar isimleri
const THEME_STORAGE_KEY = "velo35_theme";
const TOKEN_STORAGE_KEY = "velo35_jwt_token";

// Giriş yapmış aktif kullanıcının bilgilerini tutar ({ id, adSoyad, eposta, rol })
let currentUser = null;

/* --------------------------------------------------------------------------
   1. YARDIMCI FONKSİYONLAR (ENUM ÇEVİRİ, TARİH, PARA, GÜVENLİK, BİLDİRİM)
   -------------------------------------------------------------------------- */

// Backend'den gelen ASCII koridor değerlerini Türkçe gösterir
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

// Backend'den gelen ASCII kargo durumlarını Türkçe gösterir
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

// Duruma göre rozet CSS sınıfı döner
function durumBadgeClass(durum) {
  if (durum === "TeslimEdildi") return "badge-success";
  if (durum === "IptalEdildi") return "badge-error";
  if (durum === "Dagitimda") return "badge-dark";
  return "";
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

// XSS güvenliği için metinleri HTML'den arındırır
function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text ?? "";
  return div.innerHTML;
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
  const headers = { ...(options.headers || {}) };

  if (requiresAuth) {
    const token = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
  }

  try {
    const response = await fetch(`${API_BASE}${path}`, {
      ...options,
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
      const hataMesaji = (data && data.mesaj) ? data.mesaj : `İşlem başarısız oldu (Kod: ${response.status}).`;
      throw new Error(hataMesaji);
    }

    return data;
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error("Sunucuya ulaşılamadı. Bu işlem ASP.NET Core sunucusu çalıştığında aktif olur.");
    }
    throw err;
  }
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

// 401 veya çıkış durumunda token'ı silip giriş kartını gösterir
function handleUnauthorized() {
  localStorage.removeItem(TOKEN_STORAGE_KEY);
  currentUser = null;
  document.getElementById("dashboard-section").classList.add("hidden");
  document.getElementById("panel-user-bar").classList.add("hidden");
  document.getElementById("login-section").classList.remove("hidden");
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

    const eposta = emailInput.value.trim();
    const sifre = passInput.value;
    let isValid = true;

    if (!eposta) {
      emailError.textContent = "E-posta alanı zorunludur.";
      emailInput.classList.add("is-invalid");
      isValid = false;
    }
    if (!sifre) {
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
        body: JSON.stringify({ eposta, sifre })
      }, false);

      localStorage.setItem(TOKEN_STORAGE_KEY, res.token);
      form.reset();
      showToast(`Hoş geldin, ${res.adSoyad}.`, "success");
      enterDashboard({
        id: res.id,
        adSoyad: res.adSoyad,
        eposta: res.eposta,
        rol: res.rol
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
  currentUser = user;
  const isAdmin = currentUser.rol === "Admin";

  // Üst bar kullanıcı bilgisi
  document.getElementById("user-display-name").textContent = currentUser.adSoyad || currentUser.eposta;
  document.getElementById("user-role-badge").textContent = currentUser.rol || "Personel";
  document.getElementById("panel-user-bar").classList.remove("hidden");

  // Giriş kartını gizle, Dashboard'u göster
  document.getElementById("login-section").classList.add("hidden");
  document.getElementById("dashboard-section").classList.remove("hidden");

  // Sadece Admin rolüne özel alanları aç/kapat
  document.getElementById("admin-tab-btn").classList.toggle("hidden", !isAdmin);
  document.getElementById("admin-add-vehicle-card").classList.toggle("hidden", !isAdmin);

  // İlk açılışta tüm temel verileri yükle
  loadKpiSummary();
  loadKargolar();
  loadRotalar();
  loadFilo();
  if (isAdmin) {
    loadIletisimTalepleri();
    loadPersoneller();
  }
}

/* --------------------------------------------------------------------------
   4. SEKME GEÇİŞLERİ
   -------------------------------------------------------------------------- */
function initTabs() {
  const tabButtons = document.querySelectorAll(".tab-btn");
  const tabPanels = document.querySelectorAll(".tab-panel");

  tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-tab");

      tabButtons.forEach((b) => {
        b.classList.remove("is-active");
        b.setAttribute("aria-selected", "false");
      });
      tabPanels.forEach((p) => p.classList.add("hidden"));

      btn.classList.add("is-active");
      btn.setAttribute("aria-selected", "true");

      const activePanel = document.getElementById(`tab-${target}`);
      if (activePanel) activePanel.classList.remove("hidden");

      // İlgili sekmeye geçildiğinde güncel veriyi tazele
      if (target === "kargolar") loadKargolar();
      if (target === "rotalar") loadRotalar();
      if (target === "filo") loadFilo();
      if (target === "admin" && currentUser?.rol === "Admin") {
        loadIletisimTalepleri();
        loadPersoneller();
      }
    });
  });
}

/* --------------------------------------------------------------------------
   5. KPI ÖZET KARTLARI (GET /api/kargo/ozet)
   -------------------------------------------------------------------------- */
async function loadKpiSummary() {
  try {
    const ozet = await authFetch("/api/kargo/ozet");
    document.getElementById("kpi-total").textContent = ozet.toplamKargo ?? 0;
    document.getElementById("kpi-pending").textContent = ozet.bekleyen ?? 0;
    document.getElementById("kpi-transit").textContent = ozet.dagitimda ?? 0;
    document.getElementById("kpi-delivered").textContent = ozet.teslimEdilen ?? 0;
    document.getElementById("kpi-revenue").textContent = formatPara(ozet.toplamCiro ?? 0);
    document.getElementById("kpi-fleet").textContent = `${ozet.musaitAracSayisi ?? 0} / ${ozet.toplamAracSayisi ?? 0}`;
  } catch (err) {
    showToast(err.message, "error");
  }
}

/* --------------------------------------------------------------------------
   6. SEKME 1: KARGOLAR (FİLTRELEME + DURUM & PIN GÜNCELLEME)
   -------------------------------------------------------------------------- */
function initKargoControls() {
  const durumSelect = document.getElementById("filter-durum");
  const koridorSelect = document.getElementById("filter-koridor");
  const refreshBtn = document.getElementById("refresh-kargolar-btn");

  if (durumSelect) durumSelect.addEventListener("change", loadKargolar);
  if (koridorSelect) koridorSelect.addEventListener("change", loadKargolar);
  if (refreshBtn) refreshBtn.addEventListener("click", () => {
    loadKpiSummary();
    loadKargolar();
  });
}

// GET /api/kargo?durum=&koridor=
async function loadKargolar() {
  const tbody = document.getElementById("kargolar-tbody");
  if (!tbody) return;

  const durum = document.getElementById("filter-durum")?.value || "";
  const koridor = document.getElementById("filter-koridor")?.value || "";

  const params = new URLSearchParams();
  if (durum) params.set("durum", durum);
  if (koridor) params.set("koridor", koridor);

  const queryStr = params.toString() ? `?${params.toString()}` : "";

  try {
    const kargolar = await authFetch(`/api/kargo${queryStr}`);

    if (!Array.isArray(kargolar) || kargolar.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--text-muted); padding:28px;">Filtreye uygun kargo bulunamadı.</td></tr>`;
      return;
    }

    tbody.innerHTML = "";
    kargolar.forEach((k) => {
      const tr = document.createElement("tr");

      // Özel taşıma rozetleri
      const flags = [];
      if (k.kirilacakMi) flags.push("Kırılacak");
      if (k.ekspresMi) flags.push("Ekspres");
      if (k.sogukZincirMi) flags.push("Soğuk Zincir");
      if (k.havaKargoVarisKodu) flags.push(`ADB→${k.havaKargoVarisKodu}`);

      tr.innerHTML = `
        <td>
          <div class="mono" style="font-weight:600;">${escapeHtml(k.takipKodu)}</div>
          <div class="mono" style="font-size:0.78rem; color:var(--text-muted); margin-top:4px;">PIN: ${escapeHtml(k.teslimatPin || "----")}</div>
          <div style="margin-top:6px;">
            <span class="badge ${durumBadgeClass(k.durum)}">${escapeHtml(formatDurum(k.durum))}</span>
          </div>
        </td>
        <td>
          <div style="font-weight:600;">${escapeHtml(k.aliciAd)}</div>
          <div style="font-size:0.8rem; color:var(--text-muted);">${escapeHtml(k.acikAdres || "Adres belirtilmedi")}</div>
          <div style="font-size:0.78rem; color:var(--text-muted); margin-top:3px;">Gönderici: ${escapeHtml(k.gondericiAd)}</div>
        </td>
        <td>
          <div><strong>${escapeHtml(k.ilce)}</strong> · ${escapeHtml(formatKoridor(k.koridor))}</div>
          <div class="mono" style="font-size:0.78rem; color:var(--text-muted); margin-top:3px;">${escapeHtml(k.paketTipi)} · ${k.agirlikKg} kg · ${formatPara(k.ucret)}</div>
          ${flags.length ? `<div style="margin-top:6px; display:flex; gap:4px; flex-wrap:wrap;">${flags.map((f) => `<span class="badge">${escapeHtml(f)}</span>`).join("")}</div>` : ""}
        </td>
        <td>
          ${k.seferKodu
            ? `<div class="mono" style="font-weight:600;">${escapeHtml(k.seferKodu)}</div><div class="mono" style="font-size:0.78rem; color:var(--text-muted);">${escapeHtml(k.aracPlaka || "")}</div>`
            : `<span style="color:var(--text-muted); font-size:0.82rem;">Sefer bekleniyor</span>`
          }
        </td>
        <td style="max-width:210px; font-size:0.82rem; color:var(--text-body);">
          ${escapeHtml(k.aiOperasyonNotu || "—")}
        </td>
        <td>
          <div class="status-control">
            <select class="form-select row-status-select" aria-label="Yeni kargo durumu">
              <option value="Alindi" ${k.durum === "Alindi" ? "selected" : ""}>Alındı</option>
              <option value="Aktarmada" ${k.durum === "Aktarmada" ? "selected" : ""}>Aktarmada</option>
              <option value="Dagitimda" ${k.durum === "Dagitimda" ? "selected" : ""}>Dağıtımda</option>
              <option value="TeslimEdildi" ${k.durum === "TeslimEdildi" ? "selected" : ""}>Teslim Edildi</option>
              <option value="IptalEdildi" ${k.durum === "IptalEdildi" ? "selected" : ""}>İptal Edildi</option>
            </select>
            <input type="text" class="form-input mono row-pin-input hidden" placeholder="Teslimat PIN (4 hane)" maxlength="6">
            <button type="button" class="btn btn-primary btn-sm row-update-btn">Güncelle</button>
          </div>
        </td>
      `;

      // TeslimEdildi seçilince PIN giriş kutusunu aç
      const selectEl = tr.querySelector(".row-status-select");
      const pinInput = tr.querySelector(".row-pin-input");
      const updateBtn = tr.querySelector(".row-update-btn");

      selectEl.addEventListener("change", () => {
        pinInput.classList.toggle("hidden", selectEl.value !== "TeslimEdildi");
      });

      // PATCH /api/kargo/{id}/durum
      updateBtn.addEventListener("click", async () => {
        const yeniDurum = selectEl.value;
        const teslimatPin = yeniDurum === "TeslimEdildi" ? pinInput.value.trim() : null;

        updateBtn.disabled = true;
        updateBtn.textContent = "Kaydediliyor...";

        try {
          const res = await authFetch(`/api/kargo/${k.id}/durum`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              yeniDurum,
              aciklama: null,
              teslimatPin: teslimatPin || null
            })
          });

          showToast(res.mesaj || "Durum güncellendi.", "success");
          loadKpiSummary();
          loadKargolar();
        } catch (err) {
          showToast(err.message, "error");
          updateBtn.disabled = false;
          updateBtn.textContent = "Güncelle";
        }
      });

      tbody.appendChild(tr);
    });
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--error-text); padding:24px;">${escapeHtml(err.message)}</td></tr>`;
  }
}

/* --------------------------------------------------------------------------
   7. SEKME 2: ROTALAR & SEFERLER (POST /api/rota/olustur, GET, PATCH tamamla)
   -------------------------------------------------------------------------- */
function initRotaControls() {
  const form = document.getElementById("create-route-form");
  const select = document.getElementById("route-corridor-select");
  const submitBtn = document.getElementById("create-route-btn");
  const refreshBtn = document.getElementById("refresh-rotalar-btn");

  if (refreshBtn) refreshBtn.addEventListener("click", loadRotalar);
  if (!form) return;

  // Seçilen koridordaki bekleyen kargolara tek tıkla araç atayıp sefer başlatır
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const koridor = select.value;

    submitBtn.disabled = true;
    submitBtn.textContent = "Oluşturuluyor...";

    try {
      const rota = await authFetch("/api/rota/olustur", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ koridor })
      });

      showToast(`${rota.seferKodu} seferi ${rota.arac.plaka} ile başlatıldı!`, "success");
      loadKpiSummary();
      loadRotalar();
      loadKargolar();
      loadFilo();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Sefer başlat";
    }
  });
}

// GET /api/rota
async function loadRotalar() {
  const grid = document.getElementById("routes-grid");
  if (!grid) return;

  try {
    const rotalar = await authFetch("/api/rota");

    if (!Array.isArray(rotalar) || rotalar.length === 0) {
      grid.innerHTML = `<div class="card" style="grid-column:1 / -1; color:var(--text-muted);">Henüz oluşturulmuş bir dağıtım seferi bulunmuyor.</div>`;
      return;
    }

    grid.innerHTML = "";
    rotalar.forEach((r) => {
      const card = document.createElement("article");
      card.className = "route-card";

      const duraklarHtml = (r.duraklar || []).map((d) => `
        <li class="route-stop-row">
          <span class="mono">${escapeHtml(d.takipKodu)} · ${escapeHtml(d.ilce)}</span>
          <span class="badge ${durumBadgeClass(d.durum)}">${escapeHtml(formatDurum(d.durum))}</span>
        </li>
      `).join("");

      card.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px;">
          <div>
            <h3 class="mono" style="font-size:1.02rem;">${escapeHtml(r.seferKodu)}</h3>
            <p style="font-size:0.82rem; color:var(--text-muted); margin-top:2px;">${escapeHtml(formatTarih(r.olusturmaTarihi))}</p>
          </div>
          <span class="badge ${r.tamamlandiMi ? "badge-success" : "badge-dark"}">
            ${r.tamamlandiMi ? "Tamamlandı" : "Aktif Sefer"}
          </span>
        </div>

        <div style="display:flex; flex-wrap:wrap; gap:8px; font-size:0.84rem;">
          <span class="badge">${escapeHtml(formatKoridor(r.koridor))} Koridoru</span>
          <span class="badge mono">${escapeHtml(r.aracPlaka)} (${escapeHtml(r.aracModel)})</span>
          <span class="badge mono">${r.toplamMesafeKm} km · ~${r.tahminiSureDakika} dk</span>
        </div>

        <ul class="route-stops">
          ${duraklarHtml || `<li style="color:var(--text-muted);">Durak bilgisi yok</li>`}
        </ul>

        ${!r.tamamlandiMi ? `<button type="button" class="btn btn-primary btn-sm complete-route-btn">Seferi Tamamla</button>` : ""}
      `;

      // PATCH /api/rota/{id}/tamamla
      const completeBtn = card.querySelector(".complete-route-btn");
      if (completeBtn) {
        completeBtn.addEventListener("click", async () => {
          completeBtn.disabled = true;
          completeBtn.textContent = "Tamamlanıyor...";
          try {
            const res = await authFetch(`/api/rota/${r.id}/tamamla`, { method: "PATCH" });
            showToast(res.mesaj || "Sefer tamamlandı.", "success");
            loadKpiSummary();
            loadRotalar();
            loadFilo();
          } catch (err) {
            showToast(err.message, "error");
            completeBtn.disabled = false;
            completeBtn.textContent = "Seferi Tamamla";
          }
        });
      }

      grid.appendChild(card);
    });
  } catch (err) {
    grid.innerHTML = `<div class="card" style="grid-column:1 / -1; color:var(--error-text);">${escapeHtml(err.message)}</div>`;
  }
}

/* --------------------------------------------------------------------------
   8. SEKME 3: FİLO YÖNETİMİ (GET /api/arac + Admin POST & PATCH müsaitlik)
   -------------------------------------------------------------------------- */
function initFiloControls() {
  const form = document.getElementById("add-vehicle-form");
  const submitBtn = document.getElementById("add-vehicle-btn");
  if (!form) return;

  // POST /api/arac (Sadece Admin)
  form.addEventListener("submit", async (e) => {
    e.preventDefault();

    const plaka = document.getElementById("veh-plate").value.trim().toUpperCase();
    const markaModel = document.getElementById("veh-model").value.trim();
    const tip = document.getElementById("veh-type").value;
    const kapasiteKg = Number(document.getElementById("veh-capacity").value);
    const sogukZincirVarMi = document.getElementById("veh-cold").checked;

    if (!plaka || !markaModel || !kapasiteKg || kapasiteKg <= 0) {
      showToast("Lütfen plaka, marka/model ve geçerli bir kapasite girin.", "error");
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "Ekleniyor...";

    try {
      const res = await authFetch("/api/arac", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plaka, markaModel, tip, kapasiteKg, sogukZincirVarMi })
      });

      showToast(res.mesaj || "Araç filoya eklendi.", "success");
      form.reset();
      loadKpiSummary();
      loadFilo();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Araç ekle";
    }
  });
}

// GET /api/arac
async function loadFilo() {
  const tbody = document.getElementById("filo-tbody");
  if (!tbody) return;

  const isAdmin = currentUser?.rol === "Admin";

  try {
    const araclar = await authFetch("/api/arac");

    if (!Array.isArray(araclar) || araclar.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--text-muted); padding:24px;">Kayıtlı araç bulunamadı.</td></tr>`;
      return;
    }

    tbody.innerHTML = "";
    araclar.forEach((a) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td class="mono" style="font-weight:600;">${escapeHtml(a.plaka)}</td>
        <td>${escapeHtml(a.markaModel)}</td>
        <td><span class="badge">${escapeHtml(a.tip)}</span></td>
        <td class="mono">${a.kapasiteKg} kg</td>
        <td>${a.sogukZincirVarMi ? `<span class="badge badge-dark">Var</span>` : `<span style="color:var(--text-muted);">Yok</span>`}</td>
        <td>
          <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
            <span class="badge ${a.musaitMi ? "badge-success" : "badge-warn"}">${a.musaitMi ? "Müsait" : "Görevde"}</span>
            ${isAdmin ? `<button type="button" class="btn btn-secondary btn-sm toggle-avail-btn">${a.musaitMi ? "Görevde Yap" : "Müsait Yap"}</button>` : ""}
          </div>
        </td>
      `;

      // PATCH /api/arac/{id}/musaitlik?musaitMi=true|false (Sadece Admin)
      const toggleBtn = tr.querySelector(".toggle-avail-btn");
      if (toggleBtn) {
        toggleBtn.addEventListener("click", async () => {
          const yeniDurum = !a.musaitMi;
          toggleBtn.disabled = true;
          try {
            const res = await authFetch(`/api/arac/${a.id}/musaitlik?musaitMi=${yeniDurum}`, { method: "PATCH" });
            showToast(res.mesaj || "Araç durumu güncellendi.", "success");
            loadKpiSummary();
            loadFilo();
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
function initAdminControls() {
  const refreshIletisimBtn = document.getElementById("refresh-iletisim-btn");
  const staffForm = document.getElementById("add-staff-form");
  const staffBtn = document.getElementById("add-staff-btn");

  if (refreshIletisimBtn) refreshIletisimBtn.addEventListener("click", loadIletisimTalepleri);
  if (!staffForm) return;

  // POST /api/auth/personel-ekle
  staffForm.addEventListener("submit", async (e) => {
    e.preventDefault();

    const adSoyad = document.getElementById("staff-name").value.trim();
    const eposta = document.getElementById("staff-email").value.trim();
    const sifre = document.getElementById("staff-password").value;
    const rol = document.getElementById("staff-role").value;

    if (!adSoyad || !eposta || sifre.length < 6) {
      showToast("Ad soyad, e-posta ve en az 6 karakterli şifre zorunludur.", "error");
      return;
    }

    staffBtn.disabled = true;
    staffBtn.textContent = "Oluşturuluyor...";

    try {
      const res = await authFetch("/api/auth/personel-ekle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adSoyad, eposta, sifre, rol })
      });

      showToast(res.mesaj || "Personel hesabı oluşturuldu.", "success");
      staffForm.reset();
      loadPersoneller();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      staffBtn.disabled = false;
      staffBtn.textContent = "Personel oluştur";
    }
  });
}

// GET /api/iletisim
async function loadIletisimTalepleri() {
  const tbody = document.getElementById("iletisim-tbody");
  if (!tbody) return;

  try {
    const talepler = await authFetch("/api/iletisim");

    if (!Array.isArray(talepler) || talepler.length === 0) {
      tbody.innerHTML = `<tr><td colspan="3" style="text-align:center; color:var(--text-muted); padding:24px;">Gelen iletişim talebi bulunmuyor.</td></tr>`;
      return;
    }

    tbody.innerHTML = "";
    talepler.forEach((t) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>
          <div style="font-weight:600;">${escapeHtml(t.adSoyadFirma)}</div>
          <div class="mono" style="font-size:0.78rem; color:var(--text-muted);">${escapeHtml(t.eposta)}</div>
          <div class="mono" style="font-size:0.74rem; color:var(--text-muted); margin-top:3px;">${escapeHtml(formatTarih(t.olusturmaTarihi))}</div>
        </td>
        <td style="font-size:0.84rem; color:var(--text-body);">${escapeHtml(t.mesaj)}</td>
        <td>
          ${t.okunduMu
            ? `<span class="badge badge-success">Okundu</span>`
            : `<button type="button" class="btn btn-primary btn-sm mark-read-btn">Okundu İşaretle</button>`
          }
        </td>
      `;

      // PATCH /api/iletisim/{id}/okundu
      const readBtn = tr.querySelector(".mark-read-btn");
      if (readBtn) {
        readBtn.addEventListener("click", async () => {
          readBtn.disabled = true;
          try {
            const res = await authFetch(`/api/iletisim/${t.id}/okundu`, { method: "PATCH" });
            showToast(res.mesaj || "Okundu olarak işaretlendi.", "success");
            loadIletisimTalepleri();
          } catch (err) {
            showToast(err.message, "error");
            readBtn.disabled = false;
          }
        });
      }

      tbody.appendChild(tr);
    });
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="3" style="text-align:center; color:var(--error-text); padding:24px;">${escapeHtml(err.message)}</td></tr>`;
  }
}

// GET /api/auth/personeller
async function loadPersoneller() {
  const tbody = document.getElementById("personel-tbody");
  if (!tbody) return;

  try {
    const personeller = await authFetch("/api/auth/personeller");

    if (!Array.isArray(personeller) || personeller.length === 0) {
      tbody.innerHTML = `<tr><td colspan="3" style="text-align:center; color:var(--text-muted); padding:24px;">Kayıtlı personel yok.</td></tr>`;
      return;
    }

    tbody.innerHTML = personeller.map((p) => `
      <tr>
        <td>
          <div style="font-weight:600;">${escapeHtml(p.adSoyad)}</div>
          <div class="mono" style="font-size:0.78rem; color:var(--text-muted);">${escapeHtml(p.eposta)}</div>
        </td>
        <td><span class="badge ${p.rol === "Admin" ? "badge-dark" : ""}">${escapeHtml(p.rol)}</span></td>
        <td class="mono" style="font-size:0.8rem; color:var(--text-muted);">${escapeHtml(formatTarih(p.olusturmaTarihi))}</td>
      </tr>
    `).join("");
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="3" style="text-align:center; color:var(--error-text); padding:24px;">${escapeHtml(err.message)}</td></tr>`;
  }
}

/* --------------------------------------------------------------------------
   10. SAYFA BAŞLATICI
   -------------------------------------------------------------------------- */
document.addEventListener("DOMContentLoaded", () => {
  initTheme();
  initLoginForm();
  initTabs();
  initKargoControls();
  initRotaControls();
  initFiloControls();
  initAdminControls();
  checkSessionOnLoad();
});