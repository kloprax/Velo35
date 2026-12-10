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
    Received: "Alındı",
    InTransit: "Aktarmada",
    OutForDelivery: "Dağıtımda",
    Delivered: "Teslim Edildi",
    Cancelled: "İptal Edildi"
  };
  return map[status] || status || "—";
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
    Staff: "Personel"
  };
  return map[role] || role || "Personel";
}

// Duruma göre rozet CSS sınıfı döner
function statusBadgeClass(status) {
  if (status === "Delivered") return "badge-success";
  if (status === "Cancelled") return "badge-error";
  if (status === "OutForDelivery") return "badge-dark";
  return "";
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
      const errorMessage = (data && data.message) ? data.message : `İşlem başarısız oldu (Kod: ${response.status}).`;
      throw new Error(errorMessage);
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
  currentUser = user;
  const isAdmin = currentUser.role === "Admin";

  // Üst bar kullanıcı bilgisi
  document.getElementById("user-display-name").textContent = currentUser.fullName || currentUser.email;
  document.getElementById("user-role-badge").textContent = formatUserRole(currentUser.role);
  document.getElementById("panel-user-bar").classList.remove("hidden");

  // Giriş kartını gizle, Dashboard'u göster
  document.getElementById("login-section").classList.add("hidden");
  document.getElementById("dashboard-section").classList.remove("hidden");

  // Sadece Admin rolüne özel alanları aç/kapat
  document.getElementById("admin-tab-btn").classList.toggle("hidden", !isAdmin);
  document.getElementById("admin-add-vehicle-card").classList.toggle("hidden", !isAdmin);

  // İlk açılışta tüm temel verileri yükle
  loadKpiSummary();
  loadShipments();
  loadRoutes();
  loadFleet();
  if (isAdmin) {
    loadContactRequests();
    loadStaff();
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
      if (target === "shipments") loadShipments();
      if (target === "routes") loadRoutes();
      if (target === "fleet") loadFleet();
      if (target === "admin" && currentUser?.role === "Admin") {
        loadContactRequests();
        loadStaff();
      }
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
  } catch (err) {
    showToast(err.message, "error");
  }
}

/* --------------------------------------------------------------------------
   6. SEKME 1: KARGOLAR (FİLTRELEME + DURUM & PIN GÜNCELLEME)
   -------------------------------------------------------------------------- */
function initShipmentControls() {
  const statusSelect = document.getElementById("filter-status");
  const corridorSelect = document.getElementById("filter-corridor");
  const refreshBtn = document.getElementById("refresh-shipments-btn");

  if (statusSelect) statusSelect.addEventListener("change", loadShipments);
  if (corridorSelect) corridorSelect.addEventListener("change", loadShipments);
  if (refreshBtn) refreshBtn.addEventListener("click", () => {
    loadKpiSummary();
    loadShipments();
  });
}

// GET /api/shipments?status=&corridor=
async function loadShipments() {
  const tbody = document.getElementById("shipments-tbody");
  if (!tbody) return;

  const status = document.getElementById("filter-status")?.value || "";
  const corridor = document.getElementById("filter-corridor")?.value || "";

  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (corridor) params.set("corridor", corridor);

  const queryStr = params.toString() ? `?${params.toString()}` : "";

  try {
    const shipments = await authFetch(`/api/shipments${queryStr}`);

    if (!Array.isArray(shipments) || shipments.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--text-muted); padding:28px;">Filtreye uygun kargo bulunamadı.</td></tr>`;
      return;
    }

    tbody.innerHTML = "";
    shipments.forEach((shipment) => {
      const tr = document.createElement("tr");

      // Özel taşıma rozetleri
      const flags = [];
      if (shipment.isFragile) flags.push("Kırılacak");
      if (shipment.isExpress) flags.push("Ekspres");
      if (shipment.isColdChain) flags.push("Soğuk Zincir");
      if (shipment.airCargoDestinationCode) flags.push(`ADB→${shipment.airCargoDestinationCode}`);

      tr.innerHTML = `
        <td>
          <div class="mono" style="font-weight:600;">${escapeHtml(shipment.trackingCode)}</div>
          <div class="mono" style="font-size:0.78rem; color:var(--text-muted); margin-top:4px;">PIN: ${escapeHtml(shipment.deliveryPin || "----")}</div>
          <div style="margin-top:6px;">
            <span class="badge ${statusBadgeClass(shipment.status)}">${escapeHtml(formatStatus(shipment.status))}</span>
          </div>
        </td>
        <td>
          <div style="font-weight:600;">${escapeHtml(shipment.recipientName)}</div>
          <div style="font-size:0.8rem; color:var(--text-muted);">${escapeHtml(shipment.streetAddress || "Adres belirtilmedi")}</div>
          <div style="font-size:0.78rem; color:var(--text-muted); margin-top:3px;">Gönderici: ${escapeHtml(shipment.senderName)}</div>
        </td>
        <td>
          <div><strong>${escapeHtml(shipment.district)}</strong> · ${escapeHtml(formatCorridor(shipment.corridor))}</div>
          <div class="mono" style="font-size:0.78rem; color:var(--text-muted); margin-top:3px;">${escapeHtml(formatPackageType(shipment.packageType))} · ${shipment.weightKg} kg · ${formatCurrency(shipment.fee)}</div>
          ${flags.length ? `<div style="margin-top:6px; display:flex; gap:4px; flex-wrap:wrap;">${flags.map((flag) => `<span class="badge">${escapeHtml(flag)}</span>`).join("")}</div>` : ""}
        </td>
        <td>
          ${shipment.dispatchCode
            ? `<div class="mono" style="font-weight:600;">${escapeHtml(shipment.dispatchCode)}</div><div class="mono" style="font-size:0.78rem; color:var(--text-muted);">${escapeHtml(shipment.vehiclePlate || "")}</div>`
            : `<span style="color:var(--text-muted); font-size:0.82rem;">Sefer bekleniyor</span>`
          }
        </td>
        <td style="max-width:210px; font-size:0.82rem; color:var(--text-body);">
          ${escapeHtml(shipment.aiOperationNote || "—")}
        </td>
        <td>
          <div class="status-control">
            <select class="form-select row-status-select" aria-label="Yeni kargo durumu">
              <option value="Received" ${shipment.status === "Received" ? "selected" : ""}>Alındı</option>
              <option value="InTransit" ${shipment.status === "InTransit" ? "selected" : ""}>Aktarmada</option>
              <option value="OutForDelivery" ${shipment.status === "OutForDelivery" ? "selected" : ""}>Dağıtımda</option>
              <option value="Delivered" ${shipment.status === "Delivered" ? "selected" : ""}>Teslim Edildi</option>
              <option value="Cancelled" ${shipment.status === "Cancelled" ? "selected" : ""}>İptal Edildi</option>
            </select>
            <input type="text" class="form-input mono row-pin-input hidden" placeholder="Teslimat PIN (4 hane)" maxlength="6">
            <button type="button" class="btn btn-primary btn-sm row-update-btn">Güncelle</button>
          </div>
        </td>
      `;

      // Delivered seçilince PIN giriş kutusunu aç
      const selectEl = tr.querySelector(".row-status-select");
      const pinInput = tr.querySelector(".row-pin-input");
      const updateBtn = tr.querySelector(".row-update-btn");

      selectEl.addEventListener("change", () => {
        pinInput.classList.toggle("hidden", selectEl.value !== "Delivered");
      });

      // PATCH /api/shipments/{id}/status
      updateBtn.addEventListener("click", async () => {
        const newStatus = selectEl.value;
        const deliveryPin = newStatus === "Delivered" ? pinInput.value.trim() : null;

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
   7. SEKME 2: ROTALAR & SEFERLER (POST /api/routes, GET, PATCH complete)
   -------------------------------------------------------------------------- */
function initRouteControls() {
  const form = document.getElementById("create-route-form");
  const select = document.getElementById("route-corridor-select");
  const submitBtn = document.getElementById("create-route-btn");
  const refreshBtn = document.getElementById("refresh-routes-btn");

  if (refreshBtn) refreshBtn.addEventListener("click", loadRoutes);
  if (!form) return;

  // Seçilen koridordaki bekleyen kargolara tek tıkla araç atayıp sefer başlatır
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const corridor = select.value;

    submitBtn.disabled = true;
    submitBtn.textContent = "Oluşturuluyor...";

    try {
      const route = await authFetch("/api/routes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ corridor })
      });

      showToast(`${route.dispatchCode} seferi ${route.vehicle.licensePlate} ile başlatıldı!`, "success");
      loadKpiSummary();
      loadRoutes();
      loadShipments();
      loadFleet();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Sefer başlat";
    }
  });
}

// GET /api/routes
async function loadRoutes() {
  const grid = document.getElementById("routes-grid");
  if (!grid) return;

  try {
    const routes = await authFetch("/api/routes");

    if (!Array.isArray(routes) || routes.length === 0) {
      grid.innerHTML = `<div class="card" style="grid-column:1 / -1; color:var(--text-muted);">Henüz oluşturulmuş bir dağıtım seferi bulunmuyor.</div>`;
      return;
    }

    grid.innerHTML = "";
    routes.forEach((route) => {
      const card = document.createElement("article");
      card.className = "route-card";

      const stopsHtml = (route.stops || []).map((stop) => `
        <li class="route-stop-row">
          <span class="mono">${escapeHtml(stop.trackingCode)} · ${escapeHtml(stop.district)}</span>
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
          <span class="badge">${escapeHtml(formatCorridor(route.corridor))} Koridoru</span>
          <span class="badge mono">${escapeHtml(route.vehiclePlate)} (${escapeHtml(route.vehicleModel)})</span>
          <span class="badge mono">${route.totalDistanceKm} km · ~${route.estimatedDurationMinutes} dk</span>
        </div>

        <ul class="route-stops">
          ${stopsHtml || `<li style="color:var(--text-muted);">Durak bilgisi yok</li>`}
        </ul>

        ${!route.isCompleted ? `<button type="button" class="btn btn-primary btn-sm complete-route-btn">Seferi Tamamla</button>` : ""}
      `;

      // PATCH /api/routes/{id}/complete
      const completeBtn = card.querySelector(".complete-route-btn");
      if (completeBtn) {
        completeBtn.addEventListener("click", async () => {
          completeBtn.disabled = true;
          completeBtn.textContent = "Tamamlanıyor...";
          try {
            const res = await authFetch(`/api/routes/${route.id}/complete`, { method: "PATCH" });
            showToast(res.message || "Sefer tamamlandı.", "success");
            loadKpiSummary();
            loadRoutes();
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
  } catch (err) {
    grid.innerHTML = `<div class="card" style="grid-column:1 / -1; color:var(--error-text);">${escapeHtml(err.message)}</div>`;
  }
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
function initAdminControls() {
  const refreshContactsBtn = document.getElementById("refresh-contacts-btn");
  const staffForm = document.getElementById("add-staff-form");
  const staffBtn = document.getElementById("add-staff-btn");

  if (refreshContactsBtn) refreshContactsBtn.addEventListener("click", loadContactRequests);
  if (!staffForm) return;

  // POST /api/auth/staff
  staffForm.addEventListener("submit", async (e) => {
    e.preventDefault();

    const fullName = document.getElementById("staff-name").value.trim();
    const email = document.getElementById("staff-email").value.trim();
    const password = document.getElementById("staff-password").value;
    const role = document.getElementById("staff-role").value;

    if (!fullName || !email || password.length < 6) {
      showToast("Ad soyad, e-posta ve en az 6 karakterli şifre zorunludur.", "error");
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
      loadStaff();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      staffBtn.disabled = false;
      staffBtn.textContent = "Personel oluştur";
    }
  });
}

// GET /api/contacts
async function loadContactRequests() {
  const tbody = document.getElementById("contacts-tbody");
  if (!tbody) return;

  try {
    const requests = await authFetch("/api/contacts");

    if (!Array.isArray(requests) || requests.length === 0) {
      tbody.innerHTML = `<tr><td colspan="3" style="text-align:center; color:var(--text-muted); padding:24px;">Gelen iletişim talebi bulunmuyor.</td></tr>`;
      return;
    }

    tbody.innerHTML = "";
    requests.forEach((request) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>
          <div style="font-weight:600;">${escapeHtml(request.fullNameOrCompany)}</div>
          <div class="mono" style="font-size:0.78rem; color:var(--text-muted);">${escapeHtml(request.email)}</div>
          <div class="mono" style="font-size:0.74rem; color:var(--text-muted); margin-top:3px;">${escapeHtml(formatDate(request.createdAt))}</div>
        </td>
        <td style="font-size:0.84rem; color:var(--text-body);">${escapeHtml(request.message)}</td>
        <td>
          ${request.isRead
            ? `<span class="badge badge-success">Okundu</span>`
            : `<button type="button" class="btn btn-primary btn-sm mark-read-btn">Okundu İşaretle</button>`
          }
        </td>
      `;

      // PATCH /api/contacts/{id}/read
      const readBtn = tr.querySelector(".mark-read-btn");
      if (readBtn) {
        readBtn.addEventListener("click", async () => {
          readBtn.disabled = true;
          try {
            const res = await authFetch(`/api/contacts/${request.id}/read`, { method: "PATCH" });
            showToast(res.message || "Okundu olarak işaretlendi.", "success");
            loadContactRequests();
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

// GET /api/auth/staff
async function loadStaff() {
  const tbody = document.getElementById("staff-tbody");
  if (!tbody) return;

  try {
    const staff = await authFetch("/api/auth/staff");

    if (!Array.isArray(staff) || staff.length === 0) {
      tbody.innerHTML = `<tr><td colspan="3" style="text-align:center; color:var(--text-muted); padding:24px;">Kayıtlı personel yok.</td></tr>`;
      return;
    }

    tbody.innerHTML = staff.map((member) => `
      <tr>
        <td>
          <div style="font-weight:600;">${escapeHtml(member.fullName)}</div>
          <div class="mono" style="font-size:0.78rem; color:var(--text-muted);">${escapeHtml(member.email)}</div>
        </td>
        <td><span class="badge ${member.role === "Admin" ? "badge-dark" : ""}">${escapeHtml(formatUserRole(member.role))}</span></td>
        <td class="mono" style="font-size:0.8rem; color:var(--text-muted);">${escapeHtml(formatDate(member.createdAt))}</td>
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
  initShipmentControls();
  initRouteControls();
  initFleetControls();
  initAdminControls();
  checkSessionOnLoad();
});