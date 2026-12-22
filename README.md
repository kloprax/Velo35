# Velo35 — Yapay Zeka Destekli B2B SaaS Kargo ve Lojistik Platformu

[![.NET 10](https://img.shields.io/badge/.NET-10.0-512BD4?logo=dotnet&logoColor=white)](https://dotnet.microsoft.com/)
[![EF Core SQLite](https://img.shields.io/badge/EF%20Core%2010-SQLite-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![Google Gemini](https://img.shields.io/badge/AI-Google%20Gemini-4285F4?logo=googlegemini&logoColor=white)](https://ai.google.dev/)
[![OpenRouteService](https://img.shields.io/badge/Rota-OpenRouteService%20%2B%20VROOM-FF6B00)](https://openrouteservice.org/)
[![Azure App Service](https://img.shields.io/badge/Deploy-Azure%20App%20Service-0078D4?logo=microsoftazure&logoColor=white)](https://velo35-beta.azurewebsites.net)
[![Public Beta](https://img.shields.io/badge/S%C3%BCr%C3%BCm-Public%20Beta-10B981)](https://velo35-beta.azurewebsites.net)
[![Lisans](https://img.shields.io/badge/Lisans-T%C3%BCm%20Haklar%C4%B1%20Sakl%C4%B1d%C4%B1r-18181B)](LICENSE)

**Velo35**, gönderi kabulünden şube tartımına, koridor bazlı araç optimizasyonundan saha kurye teslimatına kadar tüm kargo operasyonunu tek bir çatı altında birleştiren **B2B SaaS** tabanlı uçtan uca lojistik platformudur.

Platform şu anda **Velo35** markasıyla **Public Beta** olarak yayındadır ve pilot ağ olarak **İzmir'in 30 ilçesi ile Adnan Menderes Havalimanı (ADB) Kargo Terminali'nden oluşan 31 hizmet noktasını** (ve 13 şehir dışı hava kargo destinasyonunu) kapsamaktadır.

- **Canlı Public Beta:** [https://velo35-beta.azurewebsites.net](https://velo35-beta.azurewebsites.net)
- **Yönetim & Şube Paneli:** `/panel.html`
- **Saha Dağıtıcı (Kurye) Paneli:** `/courier.html`
- **Sağlık Kontrolü:** `GET /health`

![Velo35 Müşteri Portalı ve Canlı Kargo Takip Ekranı](docs/screenshots/01-hero-ve-canli-takip.png)

---

## İçindekiler

- [Proje Amacı ve Hedef Kitle](#proje-amacı-ve-hedef-kitle)
- [Sistem Mimarisi](#sistem-mimarisi)
- [Özellikler ve Ekran Görüntüleri](#özellikler-ve-ekran-görüntüleri)
  - [A. Müşteri Portalı (`index.html`)](#a-müşteri-portalı-indexhtml)
  - [B. Yönetim ve Şube Operasyon Paneli (`panel.html`)](#b-yönetim-ve-şube-operasyon-paneli-panelhtml)
  - [C. Saha Dağıtıcı (Kurye) Paneli (`courier.html`)](#c-saha-dağıtıcı-kurye-paneli-courierhtml)
  - [D. Çift Aşamalı E-Posta ve Teslimat PIN Akışı](#d-çift-aşamalı-e-posta-ve-teslimat-pin-akışı)
- [Lojistik ve Fiyatlandırma Motoru](#lojistik-ve-fiyatlandırma-motoru)
- [Güvenlik, Mevzuat Uyumu ve Anti-Spam](#güvenlik-mevzuat-uyumu-ve-anti-spam)
- [Teknoloji Yığını](#teknoloji-yığını)
- [Hızlı Başlangıç (Yerel Kurulum)](#hızlı-başlangıç-yerel-kurulum)
- [Yapılandırma ve Ortam Değişkenleri](#yapılandırma-ve-ortam-değişkenleri)
- [API Uç Noktaları Özeti](#api-uç-noktaları-özeti)
- [Veritabanı Şeması ve Proje Yapısı](#veritabanı-şeması-ve-proje-yapısı)
- [CI/CD ve Azure Dağıtımı](#cicd-ve-azure-dağıtımı)
- [Yol Haritası: Public Beta → B2B SaaS](#yol-haritası-public-beta--b2b-saas)
- [Telif Hakkı ve Lisans](#telif-hakkı-ve-lisans)

---

## Proje Amacı ve Hedef Kitle

Kargo ve şehir içi dağıtım şirketleri; dağınık sipariş girişi, hatalı manuel adres/desi hesapları, verimsiz rota planlaması, teslimat güvenliği (PIN/OTP) eksikleri ve mevzuata aykırı içerik riskleriyle karşı karşıyadır.

**Velo35'in amacı**, çok modlu yapay zeka (metin, görsel, ses, toplu dosya), gerçek yol ağı tabanlı rota optimizasyonu ve sıfır ek donanım gerektiren web tabanlı barkod/QR okuyucuları birleştirerek B2B lojistik operasyonlarını modernize etmektir.

| Kullanıcı Rolü | Arayüz | Temel Sorumluluklar ve Kazançlar |
| :--- | :--- | :--- |
| **Müşteri / Gönderici & Alıcı** | `index.html` | Doğal Türkçe, ses, fotoğraf veya `.xlsx`/`.csv`/`.docx` ile gönderi açma; şeffaf anlık fiyat teklifi; termal barkod/QR etiketi yazdırma; KVKK uyumlu canlı takip (yüksek güvenlikli gönderilerde OTP doğrulamalı, hava kargoda 3 adımlı çözüm ortağı akışı); dağıtım anında e-posta ile 4 haneli teslimat PIN'i alma. |
| **Şube / Operasyon Personeli (`Staff`)** | `panel.html` | Barkod/QR/kamera ile hızlı şube kabulü ve kantar tartımı; manuel talep inceleme ve onay/red; 2/2 teslim edilemeyen kargoları şubeden PIN ile teslim etme; koridor bazlı sefer başlatma. |
| **Sistem Yöneticisi (`Admin`)** | `panel.html` | Tüm operasyon ve ciro KPI'ları; PIN görüntüleme/yeniden üretme ve yönetici teslimi; filo ve personel CRUD; AI tabanlı iletişim talebi triage'ı; AI test sandbox'ı; toplu temizlik ve mevzuat (6136/2521) son onayı. |
| **Saha Dağıtıcısı (`Courier`)** | `courier.html` | Açık sefer üstlenme veya müsait filo aracını seçerek kendi seferini başlatma; tek aktif sefer kilidi; Türkçe sesli AI sefer brifingi; harita + navigasyon + PIN ile teslimat; kapıdan alım onayı; ADB hava kargo terminal devri. |

---

## Sistem Mimarisi

```mermaid
flowchart TB
    subgraph Clients["İstemci Katmanı (Vanilla HTML / CSS / JS)"]
        C1["Müşteri Portalı (index.html)"]
        C2["Yönetim & Şube Paneli (panel.html)"]
        C3["Saha Dağıtıcı Paneli (courier.html)"]
    end

    subgraph BrowserTools["Tarayıcı İçi Araçlar (Sıfır Sunucu Yükü)"]
        B1["SheetJS 0.20.3 & Mammoth.js 1.11.0 (Toplu Dosya Okuma)"]
        B2["barcode.js (Code 128B SVG) & qrcode.js (ECC-Q QR)"]
        B3["ZXing-C++ WASM (Kamera & Görsel Barkod Okuyucu)"]
        B4["Leaflet 1.9.4 + OSM & Web Speech API (tr-TR)"]
    end

    subgraph API["ASP.NET Core 10 Backend (Velo35)"]
        MW["Güvenlik Katmanı (CSP, HSTS, Rate Limit, ForwardedHeaders, JWT)"]
        CTRL["REST Controllers (Auth, Shipments, Routes, Vehicles, Districts, Contacts)"]
        SEC["InputSecurityGuard (XSS, 6136/2521 Mevzuat, Anti-Spam)"]
        LOG["LogisticsEngine (Tarife, 5 Kademe Desi, Koridor, UTC+3 ETA)"]
        DB[("SQLite + EF Core 10 (WAL, 7 Türkçe Tablo)")]
    end

    subgraph External["Harici Servisler ve Yedek Mekanizmalar"]
        AI["Google Gemini API (gemini-3.5-flash-lite + Yükseltme Zinciri)"]
        ORS["OpenRouteService (Pelias + VROOM + Directions GeoJSON)"]
        MAIL["Brevo REST API v3 (Çift Aşamalı E-Posta & PIN)"]
    end

    C1 --> B1
    C1 --> B2
    C2 --> B3
    C2 --> B4
    C3 --> B4

    C1 --> MW
    C2 --> MW
    C3 --> MW
    MW --> CTRL
    CTRL --> SEC
    CTRL --> LOG
    CTRL --> DB
    CTRL --> AI
    CTRL --> ORS
    CTRL --> MAIL
```

---

## Özellikler ve Ekran Görüntüleri

### A. Müşteri Portalı (`index.html`)

- **Hero ve KVKK Uyumlu Canlı Kargo Takip** *(yukarıdaki kapak görseli — `01-hero-ve-canli-takip.png`)*: Standart İzmir içi gönderilerde 4 aşamalı (`Alındı` → `Aktarmada` → `Dağıtımda` → `Teslim Edildi`), hava kargo gönderilerinde 3 aşamalı (`Alındı` → `ADB Transferde` → `Çözüm Ortağına Devredildi`) ilerleme çubuğu, tahmini teslimat zamanı ve hareket geçmişi. Araç plakası yalnızca standart İzmir içi gönderilerde **`Dağıtımda`** aşamasında gösterilir. Yüksek güvenlikli gönderilerde (ruhsatlı silah, mücevher/değerli eşya) araç plakası ve sefer bilgileri hiçbir aşamada paylaşılmaz; takip detayları alıcı e-postasına gönderilen **6 haneli tek kullanımlık doğrulama kodu (OTP)** ile açılır. Gönderici/alıcı adları maskelenir; paket içeriği ve teslimat PIN kodu herkese açık takip ekranında asla gösterilmez.
- **Velo AI Çok Modlu Gönderi Oluşturma ve Termal Etiket**: Doğal Türkçe metin, en fazla 3 fotoğraf (görsel başına maks. 8 MB), ses kaydı/dosyası (maks. 15 MB / 2 dk, istek sınırı 25 MB) ile tek adımda gönderi oluşturulur. Sağ tarafta **Code 128B barkod**, **ECC-Q QR kod** ve **105×148 mm tek sayfalık termal yazdırma** destekli etiket üretilir (etikette güvenlik gereği PIN yer almaz).

![Velo AI Gönderi Oluşturma ve Barkodlu Termal Etiket](docs/screenshots/02-velo-ai-gonderi-ve-etiket.png)

- **Velo AI Toplu Dosya Yükleme (`.xlsx` / `.csv` / `.docx`)**: Dosyalar yalnızca kullanıcının tarayıcısında SheetJS/Mammoth.js ile ayrıştırılır (maks. 5 MB / 120.000 karakter / 50 gönderi). Makrolu uzantılar ve `vbaProject.bin` içeren ZIP arşivleri reddedilir; UTF-8 ve Windows-1254 CSV kodlamaları desteklenir. Eksik/hatalı satırlar ve 6136/2521 kapsamında **şube onayı** gerektiren satırlar onay öncesi ayrı ayrı işaretlenir.

![Velo AI Toplu Dosya Önizleme ve Doğrulama Tablosu](docs/screenshots/03-velo-ai-toplu-dosya-onizleme.png)

- **Manuel Gönderi Formu (Tekli & Toplu Sepet)**: AI kullanmak istemeyen kullanıcılar için kapıdan alım veya şubeye elden seçenekli, otomatik desi hesaplayan (`En × Boy × Yükseklik ÷ 3000`) ve anti-spam korumalı manuel form. Manuel talepler onaylanmadan dağıtım havuzuna alınmaz (`PendingApproval`).

![Manuel Gönderi Formu](docs/screenshots/04-manuel-gonderi-formu.png)

- **Anlık Şeffaf Fiyat Teklifi**: İzmir içi 30 ilçe veya şehir dışı hava kargo için araç açılış, km/koridor, adresten alım, 5 kademeli ağırlık/desi, kırılacak (ücretsiz etiket), soğuk zincir, ekspres ve %8 yakıt katkı payı dökümü anlık hesaplanır. Teklif bilgileri tek tıkla gönderi formuna aktarılabilir.

![Hızlı Fiyat Teklifi ve Döküm](docs/screenshots/05-hizli-fiyat-teklifi.png)

- **İzmir Koridor Ağı (31 Hizmet Noktası)**: Konak Merkez Şube çıkışlı 5 ana koridora (Merkez, Kuzey, Doğu, Güney, Batı) ayrılan **30 İzmir ilçesi + ADB Havalimanı Kargo Terminali**, şubeye mesafe ve arama/filtre desteği ile listelenir. Alt bölümde tarayıcıdaki son gönderiler tek tıkla takibe açılır.

![İzmir Koridor Ağı ve Son Gönderiler](docs/screenshots/06-izmir-koridor-agi.png)

- **Aydınlık / Karanlık Tema Desteği**: Müşteri, yönetim ve kurye portallarının tamamı tek tıkla değiştirilebilen yüksek kontrastlı aydınlık/karanlık temayı destekler.

![Karanlık Mod Arayüzü](docs/screenshots/07-karanlik-mod.png)

---

### B. Yönetim ve Şube Operasyon Paneli (`panel.html`)

- **Rol Tabanlı Giriş Ekranı**: Tek giriş noktasından (`POST /api/auth/login`) kullanıcı rolüne göre otomatik yönlendirme yapılır (`Admin`/`Staff` → `panel.html`, `Courier` → `courier.html`).

![Velo35 Panel Giriş Ekranı](docs/screenshots/08-panel-giris.png)

- **Admin Kargolar, KPI'lar ve Operasyon Kuyrukları**: Toplam kargo, bekleyen, dağıtımda, teslim edilen, toplam ciro *(yalnızca Admin)* ve müsait araç KPI'ları. Kuyruk filtreleri (`Dağıtıma Hazır`, `Şubeye Teslim Bekleyen`, `Kapıdan Alım Bekleyen`, `Şubede Bekleyen (2/2)`, `Hava Kargo / Partner Devri`), manuel ve 6136/2521 mevzuat onay şeridi, 48 saat+ onaysız kayıt temizliği ve hızlı barkod arama çubuğu.

![Admin Kargolar Tablosu ve Operasyon Kuyrukları](docs/screenshots/09-admin-kargolar-ve-kuyruk.png)

- **Şube Bankosu — Hızlı Barkod/QR Kabul ve Kantar Tartımı**: `VL-` kodu yazarak, USB barkod okuyucuyla, cihaz kamerasıyla veya görsel/`Ctrl+V` yapıştırarak (ZXing-C++ WASM; QR, Code128, Code39, EAN13, DataMatrix; aynalanmış tarama + kontrast artırma) paket kartı açılır. Kantar ağırlığı/desi güncellendiğinde yeni ücret farkı anlık hesaplanır ve paket dağıtım havuzuna alınır.

![Şube Bankosu Barkod Kabul ve Kantar Tartımı Modalı](docs/screenshots/10-sube-bankosu-kabul-modali.png)

- **Rota Optimizasyonu, Canlı Harita ve AI Sefer Brifingi**: Koridor bazlı hazır kargoları tek tıkla veya seçili koridorlarla araçlara atayıp dağıtıma çıkarır. **OpenRouteService** (Pelias + VROOM + GeoJSON yol ağı) ile optimize edilmiş rotayı **Leaflet/OSM** haritasında çizer, **Velo AI** Türkçe yükleme brifingi üretir ve dağıtıma çıkan her gönderinin alıcısına 4 haneli teslimat PIN e-postasını tetikler.

![Rota Optimizasyonu, Harita ve AI Sefer Brifingi](docs/screenshots/11-rota-optimizasyon-ve-harita.png)

- **Filo Yönetimi**: Tohumlanmış 16 araç (`35 VLO 001`–`016`: 3 Motokurye, 4 Panelvan, 3 Kamyonet, 2 Frigorifik, 4 Özel Sevk / Ford Transit Courier) üzerinden müsait/görevde durumu yönetilir ve yeni araç eklenebilir.

![Filo Yönetimi](docs/screenshots/12-filo-yonetimi.png)

- **İletişim Talepleri (AI Triage) ve Personel Yönetimi**: Gelen kurumsal talepler Gemini tarafından `+ Acil`, `• Gerçek`, `+ Troll` ve `+ Spam` olarak sınıflandırılır; tek tıkla yeniden analiz (`retriage`), okundu işaretleme ve silme yapılır. Sağ bölümde `Admin`, `Staff` ve `Courier` hesapları yönetilir.

![İletişim Talepleri AI Triage ve Personel Yönetimi](docs/screenshots/13-admin-iletisim-triage-ve-personel.png)

- **Admin Yapay Zeka Test Sandbox'ı**: Yalnızca `Admin` yetkisine açıktır; katı doğrulama kurallarına takılmadan metin, görsel veya sesli test gönderilerini analiz eder, isteğe bağlı olarak veritabanına kaydetmeden önizleme etiketi ve ham Gemini JSON çıktısını gösterir.

![Admin Yapay Zeka Test Sandbox Paneli](docs/screenshots/14-admin-yapay-zeka-test.png)

#### Rol Bazlı Erişim Matrisi (RBAC)

| Yetki / Modül | `Admin` | `Staff` | `Courier` |
| :--- | :---: | :---: | :---: |
| Ciro KPI'ları görüntüleme | ✅ | ❌ | ❌ |
| Şube bankosu kabul, kantar tartımı, etiket yazdırma | ✅ | ✅ | ❌ |
| Manuel gönderi onay / red | ✅ | ✅ | ❌ |
| 6136 / 2521 ruhsatlı silah son onayı | ✅ | ❌ *(Admin'e eskalasyon)* | ❌ |
| 2/2 şubede bekleyen kargoyu PIN ile teslim | ✅ | ✅ | ❌ |
| Teslimat PIN görüntüleme / yeniden üretme / yönetici teslimi | ✅ | ❌ | ❌ *(Yalnızca doğrulama)* |
| Gönderi düzenleme, silme ve toplu temizlik | ✅ | ❌ | ❌ |
| Rota başlatma ve sefer atama | ✅ | ✅ | ✅ *(Açık sefer üstlenme / kendi seferi)* |
| Filo ekleme ve müsaitlik güncelleme | ✅ | Görüntüleme | Müsait araç seçimi |
| İletişim talepleri (AI triage) ve personel yönetimi | ✅ | ❌ | ❌ |
| Yapay Zeka Test Sandbox (`admin-test`) | ✅ | ❌ | ❌ |
| Kapıdan alım onayı, PIN teslimatı, 1 tık ulaşılamadı | — | — | ✅ |

---

### C. Saha Dağıtıcı (Kurye) Paneli (`courier.html`)

- **Aktif Seferim, Harita ve Türkçe Sesli Brifing**: Her kurye tek aktif sefer kilidine sahiptir. Sıradaki durak kartı navigasyon ve arama kısayollarını, operasyon uyarısını ve 4 haneli PIN teslimat / `Ulaşılamadı` aksiyonlarını sunar. `Sesli Dinle` düğmesi Web Speech API (`tr-TR`) ile AI sefer brifingini sesli okur. 2. başarısız teslimatta (`2/2`) paket otomatik şube rafına düşürülür.

![Kurye Aktif Sefer ve Rota Haritası](docs/screenshots/15-kurye-aktif-sefer-ve-harita.png)

- **Dağıtıma Çık (Açık Sefer Üstlenme & Kendi Seferini Başlatma)**: Kurye, şube tarafından hazırlanmış açık seferleri üstlenebilir veya koridor + müsait filo aracı seçerek kendi optimize seferini başlatabilir (ağır yük, soğuk zincir ve 25 km motokurye kuralları otomatik uygulanır).

![Kurye Dağıtıma Çık Ekranı](docs/screenshots/16-kurye-dagitima-cik.png)

- **Kapıdan Alım Görevleri**: Adresten alım bekleyen İzmir içi ve hava kargo gönderileri gönderici iletişim/navigasyon bağlantılarıyla listelenir; `Kapıdan Teslim Alındı` ile paket anında dağıtım havuzuna aktarılır.

![Kurye Kapıdan Alım Görevleri](docs/screenshots/17-kurye-kapidan-alim.png)

---

### D. Çift Aşamalı E-Posta ve Teslimat PIN Akışı

Brevo REST API v3 üzerinden gönderilen e-postalar **Gmail mobil karanlık mod** korumalı HTML (`gmail-blend-screen` / `gmail-blend-difference`) ve düz metin (`textContent`) olarak iletilir. İlk takip bilgilendirme e-postası yalnızca paket şube tartımından geçtiğinde veya kurye tarafından kapıdan teslim alındığında gönderilir (çevrimiçi ön kayıtta gönderilmez). Güvenlik gereği **4 haneli teslimat PIN kodu** gönderi kabulünde veya termal etikette üretilmez; yalnızca kargo dağıtıma çıktığında taze üretilir ve sadece alıcının e-posta adresine gönderilir. Ayrıca hava kargolarda **ADB çözüm ortağı devri** bildirimi, yüksek güvenlikli gönderilerin takibinde ise **6 haneli tek kullanımlık doğrulama kodu (OTP)** e-postası iletilir.

![Çift Aşamalı E-Posta ve Teslimat PIN Şablonları](docs/screenshots/18-cift-asamali-eposta-pin.png)

---

## Lojistik ve Fiyatlandırma Motoru

Tüm tarife, araç seçimi, desi hesabı, yakıt katkı payı ve Türkiye (`UTC+3`) teslimat tahminleri [`LogisticsEngine.cs`](Velo35/Services/LogisticsEngine.cs) içinde deterministik olarak hesaplanır.

### Paket Tipleri ve Limitler

| Paket Tipi | Ağırlık Aralığı | Desi Aralığı | Tek Kenar Üst Sınırı |
| :--- | :---: | :---: | :---: |
| **Zarf** | 0,1 – 2 kg | 0,1 – 2 desi | 45 cm |
| **Koli** | 0,1 – 100 kg | 0,1 – 300 desi | 200 cm |
| **Palet** | 0,1 – 3.500 kg | 0,1 – 5.000 desi | 400 cm |

### Araç Tarifeleri ve 25 km Motokurye Kuralı

| Araç Tipi | Açılış Ücreti | km Ücreti (0–25 km) | Koridor km (>25 km) | Filo Adedi |
| :--- | :---: | :---: | :---: | :---: |
| **Motokurye** | 95 ₺ | 4,0 ₺/km | 4,0 ₺/km | 3 (`25 kg`) |
| **Panelvan** | 135 ₺ | 5,5 ₺/km | 2,5 ₺/km | 4 (`800–1200 kg`) |
| **Özel Sevk (Ford Transit Courier)** | 165 ₺ | 6,0 ₺/km | 3,0 ₺/km | 4 (`500 kg`, yüksek güvenlik) |
| **Frigorifik** | 190 ₺ | 7,5 ₺/km | 3,5 ₺/km | 2 (`600 kg`, soğuk zincir) |
| **Kamyonet** | 320 ₺ | 11,0 ₺/km | 6,0 ₺/km | 3 (`2500–3500 kg`) |

- **Standart Zarf (ekspres ve soğuk zincir değilse):** `85 ₺ + 1,1 ₺/km`
- **25 km Motokurye Kuralı:** Konak Merkez Şube'ye 25 km üzerindeki ilçelere motokurye atanmaz ve önerilmez; sistem otomatik **Panelvan** seçer.
- **Yüksek Güvenlikli Gönderiler (Özel Sevk):** Ruhsatlı silah, mücevher, altın ve kıymetli evrak gönderileri hiçbir koşulda **Motokurye**'ye atanmaz; otomatik olarak **Özel Sevk (Ford Transit Courier)** seçilir.

### 5 Kademeli Ücretlendirilen Ağırlık (`max(kg, desi)`)

| Kademe | Birim Ücret |
| :--- | :---: |
| 0 – 5 kg/desi | 16,0 ₺ |
| 5 – 20 kg/desi | 13,0 ₺ |
| 20 – 100 kg/desi | 10,0 ₺ |
| 100 – 500 kg/desi | 5,5 ₺ |
| 500+ kg/desi | 2,5 ₺ |

### Kapıdan Alım Tarifeleri

Ekspres direkt noktadan noktaya gönderilerde merkez aktarma km'si düşülerek `Haversine × 1,28` mesafe çarpanı kullanılır.

| Tip | Baz Ücret | km Ücreti (Konak'a) |
| :--- | :---: | :---: |
| **Zarf** | 30 ₺ | 1,2 ₺/km |
| **Motokurye** | 40 ₺ | 2,0 ₺/km |
| **Panelvan** | 65 ₺ | 3,0 ₺/km |
| **Özel Sevk** | 75 ₺ | 3,0 ₺/km |
| **Frigorifik** | 85 ₺ | 3,5 ₺/km |
| **Kamyonet** | 120 ₺ | 5,0 ₺/km |

### Hava Kargo (13 Şehir Dışı Destinasyon — ADB Aktarmalı)

Eşik değer **50 kg/desi**'dir.

| Bölge | Havalimanı Kodları | Baz Ücret | ≤ 50 kg/desi | > 50 kg/desi |
| :--- | :--- | :---: | :---: | :---: |
| **Bölge 1** | `IST`, `BJV`, `DLM` | 320 ₺ | 18 ₺/kg | 12 ₺/kg |
| **Bölge 2** | `ESB`, `AYT`, `ASR`, `COV` | 390 ₺ | 22 ₺/kg | 15 ₺/kg |
| **Bölge 3** | `TZX`, `GZT`, `DIY`, `SZF`, `VAN`, `ERZ` | 460 ₺ | 26 ₺/kg | 18 ₺/kg |

### Ek Hizmetler ve Yakıt Katkı Payı

- **Kırılacak etiketi:** Ücretsiz (`0 ₺` — özel etiket ve dikkatli istifleme)
- **Soğuk zincir (Frigorifik):** `+180 ₺`
- **Ekspres öncelikli çıkış:** `+%30`
- **Yakıt katkı payı:** Baz `60 ₺/L`, kilitli beta fiyatı `80 ₺/L` → **%8**

### Sefer Kesim ve ETA Takvimi (`UTC+3` — Türkiye Saati)

- **Kabul saatleri:** Her gün `08:30 – 20:00`
- **Standart İzmir içi:** Pzt–Cmt `12:00` dalgası (şube kesimi `11:30`, yakın kapıdan alım `10:30`, uzak kapıdan alım `09:30`)
- **Ekspres İzmir içi:** Pazar dahil haftanın 7 günü (en geç `21:30` teslim; sonrası ertesi gün `08:30` ilk çıkış)
- **Hava kargo:** `11:00` ADB havalimanı servisi, `12:00` uçuş (ekspres şube kesimi `10:30`, yakın alım `09:30`, uzak alım `08:30`; `IST` aynı gün akşam, diğerleri İstanbul aktarmalı)

---

## Güvenlik, Mevzuat Uyumu ve Anti-Spam

### 7 Sabit Pencereli (Fixed-Window) IP Rate Limit Politikası

| Politika | Uç Nokta Alanı | Limit | Süre |
| :--- | :--- | :---: | :---: |
| `auth-login` | Panel girişi | 10 istek | 5 dk |
| `public-track` | Canlı kargo takip | 30 istek | 1 dk |
| `public-quote` | Anlık fiyat teklifi | 120 istek | 1 dk |
| `public-ai` | Tekil AI gönderi / transkripsiyon | 18 istek | 1 dk |
| `public-manual` | Manuel gönderi formu | 15 istek | 5 dk |
| `public-ai-bulk` | Toplu AI dosya ayrıştırma / onay | 6 istek | 5 dk |
| `public-contact` | İletişim formu | 5 istek | 5 dk |

### Uygulanan Güvenlik ve Uyum Katmanları

- **HTTP & Kimlik Doğrulama Güvenliği:** `ForwardedHeaders` (`ForwardLimit=1`), sıkı CSP (`'wasm-unsafe-eval'` dahil), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS. Üretim ortamında JWT anahtarı en az 32 karakter olmalıdır (varsayılan geliştirme anahtarı reddedilir). JWT süresi 12 saattir ve `OnTokenValidated` her istekte kullanıcının veritabanındaki aktiflik/rol durumunu canlı doğrular.
- **`InputSecurityGuard`:** Ham, HTML-decode ve URL-decode edilmiş girdilerde XSS, HTML enjeksiyonu, event-handler ve script-scheme kalıplarını engeller (AI çağrısından önce, OCR sonrasında ve tüm formlarda çalışır).
- **6136 ve 2521 Mevzuat Uyumu:** Tam otomatik silahlar, mühimmat, patlayıcılar ve uyuşturucu maddeler anında engellenir (`PROHIBITED_CONTENT`). Ruhsatlı ve mühimmatsız ateşli silahlar `AiBranchApproval` kuyruğuna alınır (kapıdan alım engellenir, Admin şube onayı zorunludur). Yasal gıda/eşya ürünleri (haşhaş ezmesi, kenevir tohumu yağı, zeytinyağı, mutfak bıçağı, oyuncak tabanca) yanlış pozitiften korunur.
- **Toplu Dosya Güvenliği:** Dosyalar sunucuya ham yüklenmeden tarayıcıda okunur; makrolu uzantılar (`.xlsm`, `.docm` vb.) reddedilir, ZIP magic bytes doğrulanır ve ikili içerikte `vbaProject.bin` taraması yapılır.
- **Manuel Form Anti-Spam:** Honeypot `website` alanı, minimum 2.500 ms form doldurma süresi, 45 sn mükerrer gönderi engeli, bekleyen kayıt limitleri (`10 / IP`, `10 / telefon`, `100 / genel`) ve 48 saat üzeri onaysız/reddedilmiş kayıtların otomatik temizlenmesi.
- **PIN Brute-Force Kilidi, Plaka Gizliliği & OTP Takip:** 5 hatalı PIN denemesinde 15 dakika kilit (**SQLite'ta kalıcı** — `FailedPinAttempts` / `PinLockedUntilUtc`, uygulama yeniden başlatılsa da sıfırlanmaz). IP rate limit ise tek-instance Public Beta için bellek içidir. Herkese açık takip ekranında isimler maskelenir, içerik ve PIN gizlenir; araç plakası yalnızca standart İzmir içi gönderilerde `Dağıtımda` aşamasında gösterilir. Yüksek güvenlikli gönderilerde (ruhsatlı silah, mücevher/değerli eşya) plaka hiçbir aşamada paylaşılmaz ve detaylar alıcı e-postasına gönderilen **6 haneli OTP** koduyla açılır.
- **KVKK Aydınlatma, Saklama/Silme & Yurtdışı Aktarım:** Müşteri portalındaki Velo AI, Manuel Gönderi ve İletişim formlarında **6698 sayılı KVKK Aydınlatma Metni** modalı ve açık onay kutusu bulunur. Onaylanmayan/reddedilen ön kayıtlar **48 saat** içinde otomatik silinir. Teknik işleme için kullanılan yurtdışı alt işleyiciler: **Google Gemini API** (AI çözümleme & triage), **Brevo REST API** (e-posta / PIN / OTP), **OpenRouteService** (geocoding & rota) ve **Microsoft Azure App Service** (barındırma). Public Beta'da gerçek hassas kişisel veri paylaşılmaması önerilir.
- **AI Dayanıklılık ve Triage:** Gemini varsayılan olarak `gemini-3.5-flash-lite` (3 deneme, 12 sn timeout) kullanır; gerektiğinde yalnızca yukarı yönlü yükseltme zincirine (`gemini-4-helium` → `gemini-4-hydrogen` → `gemini-3.8-flash` → `gemini-3.5-flash`, 22 sn timeout) geçer. İletişim triage'ı (`HIGH` thinking) 6 fizik/mantık/prompt-injection kontrolü çalıştırır. Sefer brifinginde 6 sn timeout + deterministik yedek metin vardır.
- **OpenRouteService Yedekleri:** Pelias geocoding İzmir sınır/25 km kontrolü + DB önbellek, VROOM optimizasyonu için nearest-neighbor yedeği, yol ağı için Haversine yedeği (+5 dk/durak, +15 dk/palet).

---

## Teknoloji Yığını

| Katman | Teknoloji |
| :--- | :--- |
| **Backend** | ASP.NET Core 10 (`net10.0`), `Microsoft.AspNetCore.Authentication.JwtBearer 10.0.0`, `Microsoft.AspNetCore.OpenApi 10.0.0` (yalnızca Development) |
| **ORM & Veritabanı** | Entity Framework Core 10 + SQLite (`Microsoft.EntityFrameworkCore.Sqlite 10.0.0`, `ValueConverter` ile UTC tarih okuma) |
| **Frontend** | Vanilla HTML5 / CSS3 / JavaScript, `Inter` & `DM Mono`, Aydınlık/Karanlık tema |
| **Harita & Rota** | Leaflet 1.9.4 + OpenStreetMap, OpenRouteService (Pelias, VROOM, Directions GeoJSON) |
| **Yapay Zeka** | Google Gemini API (çok modlu parsing, ses transkripsiyonu, toplu analiz, sefer brifingi, iletişim triage) |
| **Dosya & Barkod/QR** | SheetJS 0.20.3, Mammoth.js 1.11.0, `barcode.js` (Code 128B SVG), `qrcode.js` (ECC-Q QR), self-hosted ZXing-C++ WASM (`zxing_reader.wasm`) |
| **Ses & E-Posta** | Web Speech API (`tr-TR`), Brevo REST API v3 |
| **CI/CD & Hosting** | GitHub Actions, Azure OIDC Login, Azure App Service (`velo35-beta`) |
| **Geliştirme & Tasarım Araçları** | .NET 10 SDK, Figma (wireframe), Google Antigravity (AI destekli geliştirme ve hata ayıklama) |

---

## Hızlı Başlangıç (Yerel Kurulum)

### Ön Gereksinimler

- [.NET 10 SDK](https://dotnet.microsoft.com/download/dotnet/10.0)

### Çalıştırma

```bash
git clone https://github.com/kloprax/Velo35.git
cd Velo35

# Geliştirme ortamı yapılandırması (isteğe bağlı harici API anahtarları)
dotnet user-secrets init --project Velo35/Velo35.csproj
dotnet user-secrets set "Gemini:ApiKey" "<GEMINI_API_KEY>" --project Velo35/Velo35.csproj
dotnet user-secrets set "OpenRouteService:ApiKey" "<ORS_API_KEY>" --project Velo35/Velo35.csproj
dotnet user-secrets set "Email:BrevoApiKey" "<BREVO_API_KEY>" --project Velo35/Velo35.csproj

# Uygulamayı çalıştır (otomatik migration + Development seed verileri)
dotnet run --project Velo35/Velo35.csproj
```

Alternatif olarak `Velo35/appsettings.Development.json` dosyası oluşturulabilir (bu dosya `.gitignore` kapsamındadır ve Release yayına dahil edilmez):

```json
{
  "ConnectionStrings": {
    "DefaultConnection": "Data Source=velo35.db"
  },
  "Jwt": {
    "Key": "<en-az-32-karakterli-guclu-gizli-anahtar>",
    "Issuer": "Velo35API",
    "Audience": "Velo35Client"
  },
  "Gemini": {
    "ApiKey": "",
    "Model": "gemini-3.5-flash-lite"
  },
  "OpenRouteService": {
    "ApiKey": ""
  },
  "Email": {
    "BrevoApiKey": "",
    "SenderEmail": "ornek@alanadiniz.com",
    "SenderName": "Velo35 Lojistik",
    "PublicBaseUrl": "http://localhost:5080"
  }
}
```

### Yerel Adresler (`launchSettings.json`)

- **HTTP:** `http://localhost:5080`
- **HTTPS (`--launch-profile https`):** `https://localhost:7165`
- **OpenAPI (yalnızca `Development`):** `/openapi/v1.json`

### Geliştirme Ortamı Varsayılan Hesapları (`DbInitializer.cs`)

> Bu hesaplar **yalnızca `ASPNETCORE_ENVIRONMENT=Development`** ortamında otomatik oluşturulur. Üretimde `Seed:AdminEmail` ve `Seed:AdminPassword` ortam değişkenleri kullanılmalıdır.

| Rol | E-Posta | Şifre | Açılış Paneli |
| :--- | :--- | :--- | :--- |
| `Admin` | `admin@velo35.com` | `Admin123!` | `/panel.html` |
| `Staff` | `personel@velo35.com` | `Personel123!` | `/panel.html` |
| `Courier` | `dagitici@velo35.com` | `Dagitici123!` | `/courier.html` |

---

## Yapılandırma ve Ortam Değişkenleri

Ortam değişkenlerinde `:` yerine `__` kullanın (ör. `Gemini__ApiKey`).

| Anahtar | Zorunluluk | Varsayılan / Yedek Davranış |
| :--- | :---: | :--- |
| `Jwt:Key` | **Üretimde Zorunlu** | Üretimde min. 32 karakter; varsayılan dev anahtarı reddedilir. |
| `Jwt:Issuer` | Opsiyonel | `Velo35API` |
| `Jwt:Audience` | Opsiyonel | `Velo35Client` |
| `ConnectionStrings:DefaultConnection` | Opsiyonel | `Data Source=velo35.db` |
| `Gemini:ApiKey` | Opsiyonel | Yoksa AI uç noktaları kontrollü hata döndürür; sefer brifingi deterministik yedeğe düşer. |
| `Gemini:Model` | Opsiyonel | `gemini-3.5-flash-lite` |
| `OpenRouteService:ApiKey` | Opsiyonel | Yoksa ilçe merkezi koordinatları, nearest-neighbor sıra ve Haversine mesafe/süre yedeği çalışır. |
| `Email:BrevoApiKey` | Opsiyonel | Yoksa e-posta gönderimi atlanır ve uyarı loglanır (sipariş/sefer akışı kesilmez). |
| `Email:SenderEmail` | Opsiyonel | `velo35lojistik@outlook.com` |
| `Email:SenderName` | Opsiyonel | `Velo35 Lojistik` |
| `Email:PublicBaseUrl` | Opsiyonel | `https://velo35-beta.azurewebsites.net` |
| `Cors:AllowedOrigins` | Opsiyonel | Yapılandırılmadığında aynı origin (same-origin) çalışır. |
| `Seed:AdminEmail` | Opsiyonel | Üretimde ilk yönetici hesabını tohumlamak için kullanılır. |
| `Seed:AdminPassword` | Opsiyonel | Üretimde `Seed:AdminEmail` ile birlikte kullanılır. |

---

## API Uç Noktaları Özeti

| Grup | Metot & Yol | Açıklama |
| :--- | :--- | :--- |
| **Health** | `GET /health` | Uygulama ve veritabanı sağlık kontrolü |
| **Auth** | `POST /api/auth/login` | Giriş yap ve 12 saatlik JWT al |
| | `GET /api/auth/me` | Aktif oturum bilgisi |
| | `GET /api/auth/staff`, `POST /api/auth/staff`, `DELETE /api/auth/staff/{id}` | Personel listeleme, ekleme ve silme (`Admin`) |
| | `GET /api/auth/couriers` | Dağıtıcı listesi (`Admin` / `Staff`) |
| **Districts** | `GET /api/districts` | 30 İzmir ilçesi + ADB Terminali (31 nokta) |
| **Shipments** | `POST /api/shipments/ai` | Çok modlu AI gönderi oluşturma (metin/görsel/ses) |
| | `POST /api/shipments/ai/transcribe` | Ses dosyasını/kaydını metne dökme |
| | `POST /api/shipments/ai/bulk-parse`, `POST /api/shipments/ai/bulk-confirm` | Toplu dosya doğrulama ve onaylı kayıt |
| | `POST /api/shipments/ai/admin-test` | Kısıtlamasız AI test sandbox (`Admin`) |
| | `POST /api/shipments/quote` | Anlık fiyat ve araç teklifi |
| | `POST /api/shipments/manual`, `POST /api/shipments/manual/staff` | Müşteri manuel talebi ve personel kaydı |
| | `GET /api/shipments/track/{trackingCode}` | KVKK maskeli canlı takip |
| | `POST /api/shipments/track/{trackingCode}/request-otp`, `POST /api/shipments/track/{trackingCode}/verify-otp` | Yüksek güvenlikli gönderilerde 6 haneli OTP takip doğrulaması |
| | `GET /api/shipments`, `GET /api/shipments/lookup/{code}`, `GET /api/shipments/summary`, `GET /api/shipments/pending-pickups` | Listeleme, barkod arama, KPI özeti ve alım kuyruğu |
| | `PUT /api/shipments/{id}`, `DELETE /api/shipments/{id}`, `DELETE /api/shipments?scope=completed\|all`, `DELETE /api/shipments/pending/expired` | Düzenleme, silme ve toplu temizlik (`Admin`) |
| | `POST /api/shipments/{id}/approve`, `POST /api/shipments/{id}/reject`, `POST /api/shipments/{id}/resend-pin` | Onay, red ve yeni PIN e-postası |
| | `PATCH /api/shipments/{id}/branch-intake`, `branch-deliver`, `status`, `confirm-pickup`, `weigh-in` | Şube kabul, 2/2 teslim, durum, alım onayı ve kantar tartımı |
| **Routes** | `GET /api/routes/pending-overview`, `GET /api/routes` | Koridor havuzu özeti ve sefer listesi |
| | `POST /api/routes`, `POST /api/routes/morning-dispatch` | Tek koridor veya toplu sabah dağıtım başlatma |
| | `PATCH /api/routes/{id}/assign-courier`, `POST /api/routes/{id}/claim`, `PATCH /api/routes/{id}/complete` | Kurye atama, açık sefer üstlenme ve sefer tamamlama |
| **Vehicles** | `GET /api/vehicles`, `POST /api/vehicles`, `PATCH /api/vehicles/{id}/availability` | Filo listeleme, araç ekleme ve müsaitlik güncelleme |
| **Contacts** | `POST /api/contacts` | Müşteri iletişim talebi (AI triage tetikler) |
| | `GET /api/contacts`, `POST /api/contacts/retriage`, `PATCH /api/contacts/{id}/read`, `DELETE /api/contacts/{id}` | Talep yönetimi ve yeniden AI analizi (`Admin`) |

---

## Veritabanı Şeması ve Proje Yapısı

### SQLite Tabloları (`VeloDbContext.cs`)

| Tablo Adı | Entity | İçerik |
| :--- | :--- | :--- |
| `Kullanicilar` | `User` | Kullanıcı hesapları, roller (`Admin`, `Staff`, `Courier`), şifre hash ve aktiflik durumu |
| `Ilceler` | `District` | 30 İzmir ilçesi + ADB Havalimanı Kargo Terminali (31 tohumlanmış kayıt, koridor ve koordinat) |
| `Araclar` | `Vehicle` | 16 tohumlanmış filo aracı (`35 VLO 001`–`016`), kapasite, soğuk zincir ve müsaitlik |
| `DagitimRotalari` | `DeliveryRoute` | Sefer kodu (`SFR-YYYYMMDD-XXX`), araç, kurye, polyline geometrisi ve AI brifingi |
| `Kargolar` | `ShipmentOrder` | Takip kodu, teslimat PIN'i, adresler, ağırlık/desi, ücret, durum ve AI/mevzuat notları |
| `KargoHareketleri` | `ShipmentEvent` | Kargo yaşam döngüsü zaman çizelgesi kayıtları |
| `IletisimTalepleri` | `ContactRequest` | İletişim mesajları ve AI triage sınıflandırması (`Urgent`, `Genuine`, `Troll`, `Spam`) |

### Dizin Yapısı

```text
Velo35/
├── .github/workflows/
│   └── azure-deploy.yml          # Azure App Service OIDC CI/CD akışı
├── docs/screenshots/             # 18 adet canlı arayüz ekran görüntüsü
├── Velo35.slnx                   # Çözüm dosyası (Velo35 + Velo35.Tests)
├── Velo35.Tests/                 # xUnit birim ve WebApplicationFactory entegrasyon testleri
│   ├── LogisticsEngineTests.cs
│   ├── SecurityAndComplianceTests.cs
│   ├── ApiIntegrationTests.cs
│   ├── OtpAndDeliveryLifecycleTests.cs
│   ├── AirCargoAndIntakeTests.cs
│   └── FleetAndDispatchTests.cs
├── Velo35/                       # Ana ASP.NET Core 10 projesi
│   ├── Controllers/              # Auth, Contacts, Districts, Routes, Shipments, Vehicles
│   ├── DTOs/                     # AuthDtos, OperationDtos, ShipmentDtos
│   ├── Data/                     # VeloDbContext, DbInitializer
│   ├── Migrations/               # EF Core InitialCreate migration'ı
│   ├── Models/                   # 7 entity modeli + Enums
│   ├── Properties/               # launchSettings.json (5080 / 7165)
│   ├── Services/                 # Email, Gemini, InputSecurityGuard, Jwt, LogisticsEngine, OpenRouteService
│   ├── wwwroot/
│   │   ├── index.html            # Müşteri Portalı
│   │   ├── panel.html            # Yönetim & Şube Operasyon Paneli
│   │   ├── courier.html          # Saha Dağıtıcı (Kurye) Paneli
│   │   ├── css/style.css         # Aydınlık / karanlık tema stilleri
│   │   ├── img/                  # Hero ve e-posta banner görselleri
│   │   ├── js/                   # app.js, panel.js, courier.js, barcode.js
│   │   └── lib/                  # qrcode.js & self-hosted ZXing-C++ WASM
│   ├── Program.cs                # Middleware, CSP, Rate Limit, DI, sağlık kontrolü
│   ├── Velo35.csproj             # NuGet bağımlılıkları (net10.0)
│   ├── Velo35.http               # Örnek HTTP istekleri
│   └── appsettings.json          # Temel yapılandırma (gizli anahtarları prod env'de verin)
├── LICENSE                       # Tüm Hakları Saklıdır telif bildirimi
└── README.md
```

> **Not:** Depo kökündeki `Velo35.csproj` dosyası boş (0 bayt) bir kalıntıdır; çözüm dosyası (`Velo35.slnx`) ve tüm `dotnet` komutları gerçek proje olan `Velo35/Velo35.csproj` dosyasını hedefler. Ayrıca `Velo35/Velo35.http` içindeki eski yorumda "19 kayıt" geçse de güncel tohum verisi **31 hizmet noktası**dır (30 İzmir ilçesi + ADB Terminali).

---

## CI/CD ve Azure Dağıtımı

[`.github/workflows/azure-deploy.yml`](.github/workflows/azure-deploy.yml) iş akışı, `master` dalında `Velo35/**`, `Velo35.Tests/**` veya iş akışı dosyası değiştiğinde ya da manuel `workflow_dispatch` tetiklemesinde çalışır:

1. `node --check` ile frontend JS sözdizimi (`app.js`, `panel.js`, `courier.js`, `barcode.js`) ve `dotnet test Velo35.Tests/Velo35.Tests.csproj -c Release` ile otomatik test kapısı doğrulanır.
2. `Velo35/Velo35.csproj` için `Release` derleme ve `publish` alınır.
3. `appsettings.Development.json` ve yerel SQLite dosyaları (`*.db*`) paketten temizlenir.
4. Paket `velo35-release.zip` olarak sıkıştırılır.
5. **Azure OIDC** (`azure/login@v2`) ile kimlik doğrulanır ve `az webapp deploy` ile `velo35-rg` kaynak grubundaki `velo35-beta` Azure App Service uygulamasına `--clean true` parametresiyle dağıtılır.

---

## Yol Haritası: Public Beta → B2B SaaS

- **Çok Kiracılı (Multi-Tenant) Mimari:** Kurumsal müşteri/lojistik firması izolasyonu, tenant bazlı özel alan adı, logo ve tarife yönetimi.
- **Veritabanı Ölçekleme:** SQLite'tan PostgreSQL / SQL Server geçişi ve dağıtık rate-limit / PIN kilidi için Redis entegrasyonu.
- **Kurumsal Entegrasyonlar:** E-ticaret/ERP webhook ve REST API anahtarları, faturalandırma & sözleşmeli cari hesap modülü.
- **Gelişmiş Saha Deneyimi:** Gerçek zamanlı kurye GPS konumu takibi, teslimat fotoğrafı kanıtı (POD) ve offline-first PWA desteği.

---

## Telif Hakkı ve Lisans

**Copyright © 2026 Alperen Çakır & Emirhan Tulumoğlu (Velo35). Tüm Hakları Saklıdır.**

Bu depo geçici olarak yalnızca **inceleme ve değerlendirme** amacıyla herkese açık (`public`) olarak erişime sunulmuştur; açık kaynak lisanslı değildir. Telif hakkı sahiplerinin önceden yazılı izni olmaksızın kaynak kodun, arayüz tasarımlarının veya görsel varlıkların kopyalanması, değiştirilmesi, dağıtılması, yayınlanması veya ticari/ticari olmayan amaçla kullanılması yasaktır.

Detaylı telif koşulları ve üçüncü parti açık kaynak bileşen bildirimleri için [`LICENSE`](LICENSE) dosyasına bakınız.
