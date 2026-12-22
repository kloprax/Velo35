using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json;
using Velo35.Models;

namespace Velo35.Services;

/// <summary>
/// Sends Velo35 transactional emails via Brevo REST API v3 over HTTPS:
/// 1) Shipment Accepted / Tracking Info email (Option B, no PIN, motion Ford Transit Custom banner) on creation/approval.
/// 2) Out-for-Delivery PIN email (dark obsidian 4-tile card + parked Ford Transit Custom & courier banner) on dispatch or Admin resend.
/// </summary>
public class EmailService
{
    private const string BrevoSendUrl = "https://api.brevo.com/v3/smtp/email";
    private const string DefaultSenderEmail = "velo35lojistik@outlook.com";
    private const string DefaultSenderName = "Velo35 Lojistik";
    private const string DefaultPublicBaseUrl = "https://velo35-beta.azurewebsites.net";

    private readonly HttpClient _httpClient;
    private readonly IConfiguration _config;
    private readonly ILogger<EmailService> _logger;

    public EmailService(HttpClient httpClient, IConfiguration config, ILogger<EmailService> logger)
    {
        _httpClient = httpClient;
        _config = config;
        _logger = logger;
    }

    public bool IsConfigured =>
        !string.IsNullOrWhiteSpace(GetApiKey()) &&
        !string.IsNullOrWhiteSpace(GetSenderEmail());

    /// <summary>
    /// Mail 1 (Option B): Sent when shipment is accepted (Received) with tracking code & ETA — no PIN yet.
    /// </summary>
    public async Task<(bool Sent, string? Error)> SendShipmentCreatedEmailAsync(
        ShipmentOrder shipment,
        string districtName,
        CancellationToken ct = default)
    {
        var recipientEmail = shipment.RecipientEmail?.Trim();
        if (string.IsNullOrWhiteSpace(recipientEmail))
            return (false, "Alıcı e-posta adresi tanımlı değil.");

        var subject = $"Velo35 Gönderiniz Kargoya Verildi - {shipment.TrackingCode}";
        var destinationLabel = FormatDestination(shipment, districtName);
        var etaLabel = FormatEtaTurkey(shipment.EstimatedDeliveryAt);
        var baseUrl = GetPublicBaseUrl();
        var isAirCargo = !string.IsNullOrWhiteSpace(shipment.AirCargoDestinationCode);
        var airCityLabel = isAirCargo ? FormatAirCity(shipment.AirCargoDestinationCode!) : null;

        var htmlContent = BuildShipmentCreatedHtml(
            baseUrl,
            shipment.RecipientName,
            shipment.SenderName,
            shipment.TrackingCode,
            destinationLabel,
            etaLabel,
            isAirCargo,
            airCityLabel);

        var textContent = BuildShipmentCreatedPlainText(
            shipment.RecipientName,
            shipment.SenderName,
            shipment.TrackingCode,
            destinationLabel,
            etaLabel,
            isAirCargo,
            airCityLabel);

        return await SendBrevoEmailAsync(
            recipientEmail,
            shipment.RecipientName,
            subject,
            htmlContent,
            textContent,
            shipment.TrackingCode,
            "kabul/takip",
            ct);
    }

    /// <summary>
    /// Mail 2 (Option B): Sent exclusively to recipient when shipment goes OutForDelivery (or Admin resends/regenerates PIN).
    /// </summary>
    public async Task<(bool Sent, string? Error)> SendDeliveryPinEmailAsync(
        ShipmentOrder shipment,
        string districtName,
        bool isRegenerated = false,
        CancellationToken ct = default)
    {
        var recipientEmail = shipment.RecipientEmail?.Trim();
        if (string.IsNullOrWhiteSpace(recipientEmail))
            return (false, "Alıcı e-posta adresi tanımlı değil.");

        var pin = shipment.DeliveryPin?.Trim();
        if (string.IsNullOrWhiteSpace(pin) || pin == "----" || pin.Length < 4)
            return (false, "Geçerli bir teslimat PIN kodu henüz üretilmedi.");

        var isBranchHold = shipment.Status == Models.ShipmentStatus.InTransit &&
                           shipment.DeliveryRouteId == null &&
                           shipment.DeliveryAttemptCount >= 2;
        var isOutForDelivery = shipment.Status == Models.ShipmentStatus.OutForDelivery;

        var subject = isRegenerated
            ? $"Velo35 Yeni Teslimat PIN Kodunuz - {shipment.TrackingCode}"
            : $"Velo35 Teslimat PIN Kodunuz - {shipment.TrackingCode}";

        var destinationLabel = FormatDestination(shipment, districtName);
        var etaLabel = FormatEtaTurkey(shipment.EstimatedDeliveryAt);
        var statusBadgeLabel = isBranchHold
            ? "Şubeden Teslim"
            : (isOutForDelivery ? "Dağıtımda" : (isRegenerated ? "Yeni PIN" : "Teslimata Hazır"));

        var baseUrl = GetPublicBaseUrl();

        var htmlContent = BuildDeliveryPinHtml(
            baseUrl,
            shipment.TrackingCode,
            pin,
            statusBadgeLabel,
            isRegenerated,
            isBranchHold);

        var textContent = BuildDeliveryPinPlainText(
            shipment.RecipientName,
            shipment.SenderName,
            shipment.TrackingCode,
            pin,
            destinationLabel,
            etaLabel,
            isRegenerated,
            isBranchHold,
            isOutForDelivery);

        return await SendBrevoEmailAsync(
            recipientEmail,
            shipment.RecipientName,
            subject,
            htmlContent,
            textContent,
            shipment.TrackingCode,
            "teslimat PIN",
            ct);
    }

    /// <summary>
    /// Sent when an air cargo shipment is handed over to the partner airline/carrier at ADB Cargo Terminal.
    /// </summary>
    public async Task<(bool Sent, string? Error)> SendAirportHandoverEmailAsync(
        ShipmentOrder shipment,
        string airCityLabel,
        bool isDirectIstanbul,
        CancellationToken ct = default)
    {
        var recipientEmail = shipment.RecipientEmail?.Trim();
        if (string.IsNullOrWhiteSpace(recipientEmail))
            return (false, "Alıcı e-posta adresi tanımlı değil.");

        var subject = $"Velo35 Hava Kargonuz Çözüm Ortağına Devredildi - {shipment.TrackingCode}";
        var baseUrl = GetPublicBaseUrl();
        var flightText = isDirectIstanbul
            ? "İstanbul direkt uçuşu"
            : $"İstanbul Hub aktarmalı {airCityLabel} uçuşu";
        var safeCode = WebUtility.HtmlEncode(shipment.TrackingCode);
        var safeCity = WebUtility.HtmlEncode(airCityLabel);
        var safeFlight = WebUtility.HtmlEncode(flightText);
        var safeSender = WebUtility.HtmlEncode(string.IsNullOrWhiteSpace(shipment.SenderName) ? "Gönderici" : shipment.SenderName.Trim());
        var safeRecipient = WebUtility.HtmlEncode(string.IsNullOrWhiteSpace(shipment.RecipientName) ? "Sayın Alıcı" : shipment.RecipientName.Trim());
        var logoUrl = $"{baseUrl}/img/velo35-email-mark.png";
        var lockUrl = $"{baseUrl}/img/velo35-email-lock.png";
        var trackUrl = $"{baseUrl}/#hero";

        var htmlContent = $$"""
        <!DOCTYPE html>
        <html lang="tr">
        <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><title>Velo35 Çözüm Ortağına Devredildi</title></head>
        <body bgcolor="#050507" style="margin:0;padding:20px 10px;background-color:#050507;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#FFFFFF;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr><td align="center">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#090A0C" style="max-width:560px;width:100%;background-color:#090A0C;border-radius:24px;border:1px solid #22262E;overflow:hidden;">
                <tr><td style="padding:24px 24px 12px 24px;">
                  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                    <tr>
                      <td align="left" valign="middle"><img src="{{logoUrl}}" alt="velo35" width="22" height="22" style="vertical-align:middle;margin-right:6px;" /><strong style="font-size:18px;color:#FFFFFF;">velo35</strong></td>
                      <td align="right" valign="middle"><span style="display:inline-block;padding:5px 12px;border-radius:999px;background-color:#102A1D;border:1px solid #1E6B45;color:#6EE7B7;font-size:11px;font-weight:600;">Çözüm Ortağına Devredildi</span></td>
                    </tr>
                  </table>
                </td></tr>
                <tr><td align="center" style="padding:18px 24px 24px 24px;">
                  <h1 style="margin:0 0 12px 0;font-size:26px;font-weight:700;color:#FFFFFF;">Hava kargonuz uçuşa verildi</h1>
                  <div style="display:inline-block;padding:8px 18px;border-radius:12px;background:#14161A;border:1px solid #2C303A;font-family:monospace;font-size:20px;font-weight:700;letter-spacing:0.08em;color:#FFFFFF;margin-bottom:18px;">{{safeCode}}</div>
                  <p style="margin:0 0 12px 0;font-size:14px;line-height:1.6;color:#C8CCD6;"><strong>{{safeSender}}</strong> → <strong>{{safeRecipient}}</strong></p>
                  <p style="margin:0 0 22px 0;font-size:13.5px;line-height:1.65;color:#B4B9C4;">Gönderiniz ADB Havalimanı Kargo Terminali'nde hava kargo çözüm ortağımıza devredildi. <strong>{{safeFlight}}</strong> ile sevk edilmektedir. <strong>{{safeCity}}</strong> varış noktasında teslim alındığında e-posta ile bilgilendirileceksiniz.</p>
                  <a href="{{trackUrl}}" style="display:inline-block;padding:10px 24px;border-radius:999px;background:#181A1F;border:1px solid #383E4A;color:#FFFFFF;text-decoration:none;font-size:13px;font-weight:600;">Kargoyu takip et</a>
                </td></tr>
                <tr><td align="center" style="padding:14px 20px 22px 20px;border-top:1px solid #1C1F26;">
                  <img src="{{lockUrl}}" alt="" width="13" height="13" style="vertical-align:middle;margin-right:6px;" /><span style="font-size:12px;color:#8E94A0;">Hava kargo gönderileri çözüm ortağı ağı ile taşınır; teslimat PIN kodu gerekmez.</span>
                </td></tr>
              </table>
            </td></tr>
          </table>
        </body>
        </html>
        """;

        var textContent = $"""
        Merhaba {(string.IsNullOrWhiteSpace(shipment.RecipientName) ? "Sayın Alıcı" : shipment.RecipientName.Trim())},

        {shipment.TrackingCode} takip kodlu hava kargo gönderiniz ADB Havalimanı Kargo Terminali'nde çözüm ortağımıza devredildi.
        Uçuş Planı: {flightText}
        Varış Noktası: {airCityLabel}

        {airCityLabel} varış noktasında teslim alındığında e-posta ile bilgilendirileceksiniz.

        Velo35 Lojistik
        """;

        return await SendBrevoEmailAsync(
            recipientEmail,
            shipment.RecipientName,
            subject,
            htmlContent,
            textContent,
            shipment.TrackingCode,
            "ADB çözüm ortağı devri",
            ct);
    }

    /// <summary>
    /// Sent to recipient of a high-security shipment (firearms / jewelry / valuables) to unlock OTP-protected tracking.
    /// </summary>
    public async Task<(bool Sent, string? Error)> SendTrackingOtpEmailAsync(
        ShipmentOrder shipment,
        string otpCode,
        int validMinutes,
        CancellationToken ct = default)
    {
        var recipientEmail = shipment.RecipientEmail?.Trim();
        if (string.IsNullOrWhiteSpace(recipientEmail))
            return (false, "Alıcı e-posta adresi tanımlı değil.");

        var subject = $"Velo35 Takip Doğrulama Kodunuz - {shipment.TrackingCode}";
        var baseUrl = GetPublicBaseUrl();
        var safeCode = WebUtility.HtmlEncode(shipment.TrackingCode);
        var digits = otpCode.Trim().PadRight(6, ' ').ToCharArray();
        var tilesHtml = string.Join("", digits.Take(6).Select(d =>
            $"<td align=\"center\" valign=\"middle\" style=\"padding:0 4px;\"><div style=\"width:44px;height:54px;line-height:54px;background:#15171C;border:1px solid #303540;border-radius:12px;font-family:monospace;font-size:26px;font-weight:700;color:#FFFFFF;\">{WebUtility.HtmlEncode(d.ToString())}</div></td>"));
        var logoUrl = $"{baseUrl}/img/velo35-email-mark.png";
        var lockUrl = $"{baseUrl}/img/velo35-email-lock.png";

        var htmlContent = $$"""
        <!DOCTYPE html>
        <html lang="tr">
        <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><title>Velo35 Güvenlik Doğrulaması</title></head>
        <body bgcolor="#050507" style="margin:0;padding:20px 10px;background-color:#050507;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#FFFFFF;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr><td align="center">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#090A0C" style="max-width:560px;width:100%;background-color:#090A0C;border-radius:24px;border:1px solid #22262E;overflow:hidden;">
                <tr><td style="padding:24px 24px 12px 24px;">
                  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                    <tr>
                      <td align="left" valign="middle"><img src="{{logoUrl}}" alt="velo35" width="22" height="22" style="vertical-align:middle;margin-right:6px;" /><strong style="font-size:18px;color:#FFFFFF;">velo35</strong></td>
                      <td align="right" valign="middle"><span style="display:inline-block;padding:5px 12px;border-radius:999px;background-color:#181A1F;border:1px solid #383E4A;color:#E5E7EB;font-size:11px;font-weight:600;">Güvenlik Doğrulaması</span></td>
                    </tr>
                  </table>
                </td></tr>
                <tr><td align="center" style="padding:18px 20px 26px 20px;">
                  <h1 style="margin:0 0 8px 0;font-size:24px;font-weight:700;color:#FFFFFF;">Tek kullanımlık takip kodunuz</h1>
                  <p style="margin:0 0 20px 0;font-size:13px;color:#8E94A0;font-family:monospace;">{{safeCode}}</p>
                  <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin-bottom:20px;">
                    <tr>{{tilesHtml}}</tr>
                  </table>
                  <p style="margin:0;font-size:13px;line-height:1.6;color:#B4B9C4;">Yüksek güvenlikli gönderinizin takip detaylarını görüntülemek için<br />bu kodu takip ekranına girin. Kod <strong>{{validMinutes}} dakika</strong> geçerlidir.</p>
                </td></tr>
                <tr><td align="center" style="padding:14px 20px 22px 20px;border-top:1px solid #1C1F26;">
                  <img src="{{lockUrl}}" alt="" width="13" height="13" style="vertical-align:middle;margin-right:6px;" /><span style="font-size:12px;color:#8E94A0;">Güvenlik nedeniyle araç plakası ve sefer bilgileri hiçbir aşamada paylaşılmaz.</span>
                </td></tr>
              </table>
            </td></tr>
          </table>
        </body>
        </html>
        """;

        var textContent = $"""
        Merhaba {(string.IsNullOrWhiteSpace(shipment.RecipientName) ? "Sayın Alıcı" : shipment.RecipientName.Trim())},

        {shipment.TrackingCode} takip kodlu yüksek güvenlikli gönderinizin takip detaylarını görüntülemek için tek kullanımlık doğrulama kodunuz:

        DOĞRULAMA KODU: {otpCode}

        Bu kod {validMinutes} dakika geçerlidir. Güvenliğiniz için kimseyle paylaşmayın.

        Velo35 Lojistik
        """;

        return await SendBrevoEmailAsync(
            recipientEmail,
            shipment.RecipientName,
            subject,
            htmlContent,
            textContent,
            shipment.TrackingCode,
            "takip OTP",
            ct);
    }

    private static string FormatAirCity(string code) => code.Trim().ToUpperInvariant() switch
    {
        "IST" => "İstanbul",
        "ESB" => "Ankara",
        "AYT" => "Antalya",
        "ADB" => "İzmir",
        "BJV" => "Muğla (Bodrum)",
        "DLM" => "Muğla (Dalaman)",
        "TZX" => "Trabzon",
        "COV" => "Adana / Mersin",
        "GZT" => "Gaziantep",
        "DIY" => "Diyarbakır",
        "VAN" => "Van",
        "ASR" => "Kayseri",
        "ERZ" => "Erzurum",
        "SZF" => "Samsun",
        _ => code.Trim().ToUpperInvariant()
    };

    private async Task<(bool Sent, string? Error)> SendBrevoEmailAsync(
        string recipientEmail,
        string? recipientName,
        string subject,
        string htmlContent,
        string textContent,
        string trackingCode,
        string emailKindLabel,
        CancellationToken ct)
    {
        var apiKey = GetApiKey();
        var senderEmail = GetSenderEmail();
        var senderName = GetSenderName();

        if (string.IsNullOrWhiteSpace(apiKey) || string.IsNullOrWhiteSpace(senderEmail))
        {
            _logger.LogWarning("Brevo e-posta servisi yapılandırılmadığı için {TrackingCode} ({Kind}) e-postası gönderilemedi.", trackingCode, emailKindLabel);
            return (false, "E-posta gönderim servisi yapılandırılmadı.");
        }

        var payload = new
        {
            sender = new { name = senderName, email = senderEmail },
            to = new[]
            {
                new
                {
                    email = recipientEmail,
                    name = string.IsNullOrWhiteSpace(recipientName) ? "Sayın Alıcı" : recipientName.Trim()
                }
            },
            subject,
            htmlContent,
            textContent
        };

        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, BrevoSendUrl)
            {
                Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json")
            };
            request.Headers.Add("api-key", apiKey);
            request.Headers.Add("Accept", "application/json");

            using var response = await _httpClient.SendAsync(request, ct);
            if (response.IsSuccessStatusCode)
            {
                _logger.LogInformation(
                    "Velo35 {Kind} e-postası gönderildi: {TrackingCode} -> {MaskedRecipient}",
                    emailKindLabel,
                    trackingCode,
                    MaskEmailForLog(recipientEmail));
                return (true, null);
            }

            var errorBody = await response.Content.ReadAsStringAsync(ct);
            _logger.LogWarning(
                "Brevo {Kind} e-posta gönderimi başarısız ({StatusCode}) - {TrackingCode}: {ErrorSnippet}",
                emailKindLabel,
                (int)response.StatusCode,
                trackingCode,
                Truncate(errorBody, 240));

            return (false, $"E-posta servisi HTTP {(int)response.StatusCode} yanıtı verdi.");
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Brevo {Kind} e-posta gönderiminde ağ/zaman aşımı hatası: {TrackingCode}", emailKindLabel, trackingCode);
            return (false, "E-posta servisine geçici olarak ulaşılamadı.");
        }
    }

    private string? GetApiKey() => _config["Email:BrevoApiKey"]?.Trim();

    private string GetSenderEmail()
    {
        var configured = _config["Email:SenderEmail"]?.Trim();
        return string.IsNullOrWhiteSpace(configured) ? DefaultSenderEmail : configured;
    }

    private string GetSenderName()
    {
        var configured = _config["Email:SenderName"]?.Trim();
        return string.IsNullOrWhiteSpace(configured) ? DefaultSenderName : configured;
    }

    private string GetPublicBaseUrl()
    {
        var configured = _config["Email:PublicBaseUrl"]?.Trim().TrimEnd('/');
        return string.IsNullOrWhiteSpace(configured) ? DefaultPublicBaseUrl : configured;
    }

    private static string FormatDestination(ShipmentOrder shipment, string districtName) =>
        string.IsNullOrWhiteSpace(shipment.AirCargoDestinationCode)
            ? $"{districtName} / İzmir"
            : $"İzmir → {shipment.AirCargoDestinationCode.Trim().ToUpperInvariant()} (Hava Kargo)";

    private static string FormatEtaTurkey(DateTime? estimatedDeliveryAt)
    {
        var trCulture = CultureInfo.GetCultureInfo("tr-TR");
        return estimatedDeliveryAt.HasValue
            ? estimatedDeliveryAt.Value.ToUniversalTime().AddHours(3).ToString("dd.MM.yyyy HH:mm", trCulture)
            : "Planlanıyor";
    }

    private static string BuildDeliveryPinHtml(
        string baseUrl,
        string trackingCode,
        string pin,
        string statusBadgeLabel,
        bool isRegenerated,
        bool isBranchHold = false)
    {
        var safeCode = WebUtility.HtmlEncode(trackingCode);
        var safeStatus = WebUtility.HtmlEncode(statusBadgeLabel);
        var digits = pin.Trim().PadRight(4, ' ').ToCharArray();
        var d0 = WebUtility.HtmlEncode(digits[0].ToString());
        var d1 = WebUtility.HtmlEncode(digits[1].ToString());
        var d2 = WebUtility.HtmlEncode(digits[2].ToString());
        var d3 = WebUtility.HtmlEncode(digits[3].ToString());

        var headingText = isRegenerated ? "Yeni teslimat PIN kodunuz" : "Teslimat PIN kodunuz";
        var shareWith = isBranchHold ? "Velo35 şube görevlisiyle paylaşın." : "velo35 kuryesiyle paylaşın.";
        var subNoteHtml = isRegenerated
            ? $"Önceki PIN kodu iptal edilmiştir.<br />Gönderinizi teslim alırken bu kodu yalnızca {shareWith}"
            : $"Gönderinizi teslim alırken bu kodu yalnızca<br />{shareWith}";

        var logoUrl = $"{baseUrl}/img/velo35-email-mark.png";
        var vanUrl = $"{baseUrl}/img/email-van-banner.jpg";
        var lockUrl = $"{baseUrl}/img/velo35-email-lock.png";

        return $$"""
        <!DOCTYPE html>
        <html lang="tr">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />
          <meta name="color-scheme" content="light only" />
          <meta name="supported-color-schemes" content="light only" />
          <title>Velo35 Teslimat PIN Kodunuz</title>
          <style type="text/css">
            :root { color-scheme: light only; supported-color-schemes: light only; }
            u + .body .gmail-blend-screen { background: #000000; mix-blend-mode: screen; }
            u + .body .gmail-blend-difference { background: #000000; mix-blend-mode: difference; }
            @media only screen and (max-width: 480px) {
              .v-card-pad { padding-left: 14px !important; padding-right: 14px !important; }
              .v-brand-text { font-size: 16px !important; }
              .v-pill { padding: 5px 8px !important; }
              .v-pill-txt { font-size: 10px !important; }
              .v-title { font-size: 24px !important; }
            }
          </style>
        </head>
        <body class="body" bgcolor="#050507" style="margin:0;padding:0;background-color:#050507;background-image:linear-gradient(#050507,#050507);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#FFFFFF;-webkit-font-smoothing:antialiased;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#050507" style="width:100%;table-layout:fixed;background-color:#050507;background-image:linear-gradient(#050507,#050507);padding:20px 10px;">
            <tr>
              <td align="center">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#090A0C" style="max-width:560px;width:100%;table-layout:fixed;background-color:#090A0C;background-image:linear-gradient(#090A0C,#090A0C);border-radius:24px;overflow:hidden;border:1px solid #22262E;">
                  <!-- Top 3-column header: Brand | Tracking Code | Status Pill -->
                  <tr>
                    <td class="v-card-pad" style="padding:22px 22px 8px 22px;">
                      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                        <tr>
                          <td align="left" valign="middle" style="white-space:nowrap;">
                            <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                              <tr>
                                <td valign="middle" style="padding-right:6px;">
                                  <img src="{{logoUrl}}" alt="velo35" width="22" height="22" style="display:block;width:22px;height:22px;border:0;" />
                                </td>
                                <td valign="middle">
                                  <div class="gmail-blend-screen">
                                    <div class="gmail-blend-difference v-brand-text" style="font-size:18px;line-height:1;font-weight:700;letter-spacing:-0.03em;color:#FFFFFF;white-space:nowrap;">velo35</div>
                                  </div>
                                </td>
                              </tr>
                            </table>
                          </td>
                          <td align="center" valign="middle" style="padding:0 4px;">
                            <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" bgcolor="#14161A" style="background-color:#14161A;background-image:linear-gradient(#14161A,#14161A);border:1px solid #2C303A;border-radius:999px;">
                              <tr>
                                <td class="v-pill" style="padding:5px 10px;white-space:nowrap;">
                                  <div class="gmail-blend-screen">
                                    <div class="gmail-blend-difference v-pill-txt" style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-variant-numeric:tabular-nums;font-size:11px;line-height:1.2;font-weight:600;letter-spacing:0.06em;color:#E2E6EE;white-space:nowrap;">{{safeCode}}</div>
                                  </div>
                                </td>
                              </tr>
                            </table>
                          </td>
                          <td align="right" valign="middle" style="white-space:nowrap;">
                            <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="right" bgcolor="#14161A" style="background-color:#14161A;background-image:linear-gradient(#14161A,#14161A);border:1px solid #2C303A;border-radius:999px;">
                              <tr>
                                <td class="v-pill" style="padding:5px 10px;white-space:nowrap;">
                                  <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                                    <tr>
                                      <td valign="middle" style="padding-right:5px;">
                                        <span style="display:block;width:7px;height:7px;border-radius:50%;background-color:#34D399;background-image:linear-gradient(#34D399,#34D399);font-size:0;line-height:0;">&nbsp;</span>
                                      </td>
                                      <td valign="middle">
                                        <div class="gmail-blend-screen">
                                          <div class="gmail-blend-difference v-pill-txt" style="font-size:11px;line-height:1.2;font-weight:500;color:#F3F4F6;white-space:nowrap;">{{safeStatus}}</div>
                                        </div>
                                      </td>
                                    </tr>
                                  </table>
                                </td>
                              </tr>
                            </table>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>

                  <!-- Main Heading & 4-Digit PIN Tiles -->
                  <tr>
                    <td align="center" style="padding:34px 16px 20px 16px;">
                      <div style="margin:0 0 26px 0;">
                        <div class="gmail-blend-screen">
                          <div class="gmail-blend-difference">
                            <h1 class="v-title" style="margin:0;font-size:27px;line-height:1.22;font-weight:700;letter-spacing:-0.025em;color:#FFFFFF;text-align:center;">
                              {{headingText}}
                            </h1>
                          </div>
                        </div>
                      </div>

                      <!-- Fixed-spacing 4 rounded matte digit tiles (never collapse on Gmail Mobile) -->
                      <table role="presentation" width="296" cellspacing="0" cellpadding="0" border="0" align="center" style="width:296px;max-width:100%;margin:0 auto;border-collapse:separate;border-spacing:10px 0;">
                        <tr>
                          <td align="center" valign="middle" width="62" height="72" bgcolor="#181A1F" style="width:62px;min-width:54px;height:72px;padding:0;background-color:#181A1F;background-image:linear-gradient(180deg,#21242C 0%,#14161A 100%);border:1px solid #343944;border-radius:14px;text-align:center;vertical-align:middle;">
                            <div class="gmail-blend-screen">
                              <div class="gmail-blend-difference" style="font-size:34px;line-height:72px;font-weight:700;color:#FFFFFF;text-align:center;">{{d0}}</div>
                            </div>
                          </td>
                          <td align="center" valign="middle" width="62" height="72" bgcolor="#181A1F" style="width:62px;min-width:54px;height:72px;padding:0;background-color:#181A1F;background-image:linear-gradient(180deg,#21242C 0%,#14161A 100%);border:1px solid #343944;border-radius:14px;text-align:center;vertical-align:middle;">
                            <div class="gmail-blend-screen">
                              <div class="gmail-blend-difference" style="font-size:34px;line-height:72px;font-weight:700;color:#FFFFFF;text-align:center;">{{d1}}</div>
                            </div>
                          </td>
                          <td align="center" valign="middle" width="62" height="72" bgcolor="#181A1F" style="width:62px;min-width:54px;height:72px;padding:0;background-color:#181A1F;background-image:linear-gradient(180deg,#21242C 0%,#14161A 100%);border:1px solid #343944;border-radius:14px;text-align:center;vertical-align:middle;">
                            <div class="gmail-blend-screen">
                              <div class="gmail-blend-difference" style="font-size:34px;line-height:72px;font-weight:700;color:#FFFFFF;text-align:center;">{{d2}}</div>
                            </div>
                          </td>
                          <td align="center" valign="middle" width="62" height="72" bgcolor="#181A1F" style="width:62px;min-width:54px;height:72px;padding:0;background-color:#181A1F;background-image:linear-gradient(180deg,#21242C 0%,#14161A 100%);border:1px solid #343944;border-radius:14px;text-align:center;vertical-align:middle;">
                            <div class="gmail-blend-screen">
                              <div class="gmail-blend-difference" style="font-size:34px;line-height:72px;font-weight:700;color:#FFFFFF;text-align:center;">{{d3}}</div>
                            </div>
                          </td>
                        </tr>
                      </table>

                      <div style="margin:24px 0 0 0;">
                        <div class="gmail-blend-screen">
                          <div class="gmail-blend-difference">
                            <p style="margin:0;font-size:13.5px;line-height:1.6;color:#C4C8D2;text-align:center;">
                              {{subNoteHtml}}
                            </p>
                          </div>
                        </div>
                      </div>
                    </td>
                  </tr>

                  <!-- Monochrome Ford Transit Custom + Courier Hero Visual -->
                  <tr>
                    <td align="center" style="padding:8px 0 0 0;background-color:#090A0C;background-image:linear-gradient(#090A0C,#090A0C);">
                      <img src="{{vanUrl}}" alt="Velo35 Dağıtım Aracı — 35 VLO 004" style="display:block;width:100%;max-width:560px;height:auto;border:0;" />
                    </td>
                  </tr>

                  <!-- Security Footer -->
                  <tr>
                    <td align="center" style="padding:18px 20px 26px 20px;background-color:#090A0C;background-image:linear-gradient(#090A0C,#090A0C);">
                      <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">
                        <tr>
                          <td valign="middle" style="padding-right:6px;">
                            <img src="{{lockUrl}}" alt="" width="14" height="14" style="display:block;width:14px;height:14px;border:0;" />
                          </td>
                          <td valign="middle">
                            <div class="gmail-blend-screen">
                              <div class="gmail-blend-difference" style="font-size:12px;line-height:1.4;color:#B4B9C4;">Bu kod yalnızca bu teslimat için geçerlidir.</div>
                            </div>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </body>
        </html>
        """;
    }

    private static string BuildShipmentCreatedHtml(
        string baseUrl,
        string recipientName,
        string senderName,
        string trackingCode,
        string destinationLabel,
        string etaLabel,
        bool isAirCargo = false,
        string? airCityLabel = null)
    {
        var safeRecipient = WebUtility.HtmlEncode(string.IsNullOrWhiteSpace(recipientName) ? "Sayın Alıcı" : recipientName.Trim());
        var safeSender = WebUtility.HtmlEncode(string.IsNullOrWhiteSpace(senderName) ? "Gönderici" : senderName.Trim());
        var safeCode = WebUtility.HtmlEncode(trackingCode);
        var safeDestination = WebUtility.HtmlEncode(destinationLabel);
        var safeEta = WebUtility.HtmlEncode(etaLabel);

        var logoUrl = $"{baseUrl}/img/velo35-email-mark.png";
        var vanUrl = $"{baseUrl}/img/email-van-motion.jpg";
        var lockUrl = $"{baseUrl}/img/velo35-email-lock.png";
        var trackUrl = $"{baseUrl}/#hero";

        return $$"""
        <!DOCTYPE html>
        <html lang="tr">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />
          <meta name="color-scheme" content="light only" />
          <meta name="supported-color-schemes" content="light only" />
          <title>Velo35 Gönderiniz Kargoya Verildi</title>
          <style type="text/css">
            :root { color-scheme: light only; supported-color-schemes: light only; }
            u + .body .gmail-blend-screen { background: #000000; mix-blend-mode: screen; }
            u + .body .gmail-blend-difference { background: #000000; mix-blend-mode: difference; }
            @media only screen and (max-width: 480px) {
              .v-card-pad { padding-left: 14px !important; padding-right: 14px !important; }
              .v-brand-text { font-size: 16px !important; }
              .v-pill { padding: 5px 8px !important; }
              .v-pill-txt { font-size: 10px !important; }
              .v-title { font-size: 24px !important; }
              .v-code { font-size: 22px !important; }
            }
          </style>
        </head>
        <body class="body" bgcolor="#050507" style="margin:0;padding:0;background-color:#050507;background-image:linear-gradient(#050507,#050507);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#FFFFFF;-webkit-font-smoothing:antialiased;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#050507" style="width:100%;table-layout:fixed;background-color:#050507;background-image:linear-gradient(#050507,#050507);padding:20px 10px;">
            <tr>
              <td align="center">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#090A0C" style="max-width:560px;width:100%;table-layout:fixed;background-color:#090A0C;background-image:linear-gradient(#090A0C,#090A0C);border-radius:24px;overflow:hidden;border:1px solid #22262E;">
                  <!-- Top 3-column header: Brand | Tracking Code | Status Pill -->
                  <tr>
                    <td class="v-card-pad" style="padding:22px 22px 8px 22px;">
                      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                        <tr>
                          <td align="left" valign="middle" style="white-space:nowrap;">
                            <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                              <tr>
                                <td valign="middle" style="padding-right:6px;">
                                  <img src="{{logoUrl}}" alt="velo35" width="22" height="22" style="display:block;width:22px;height:22px;border:0;" />
                                </td>
                                <td valign="middle">
                                  <div class="gmail-blend-screen">
                                    <div class="gmail-blend-difference v-brand-text" style="font-size:18px;line-height:1;font-weight:700;letter-spacing:-0.03em;color:#FFFFFF;white-space:nowrap;">velo35</div>
                                  </div>
                                </td>
                              </tr>
                            </table>
                          </td>
                          <td align="center" valign="middle" style="padding:0 4px;">
                            <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" bgcolor="#14161A" style="background-color:#14161A;background-image:linear-gradient(#14161A,#14161A);border:1px solid #2C303A;border-radius:999px;">
                              <tr>
                                <td class="v-pill" style="padding:5px 10px;white-space:nowrap;">
                                  <div class="gmail-blend-screen">
                                    <div class="gmail-blend-difference v-pill-txt" style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-variant-numeric:tabular-nums;font-size:11px;line-height:1.2;font-weight:600;letter-spacing:0.06em;color:#E2E6EE;white-space:nowrap;">{{safeCode}}</div>
                                  </div>
                                </td>
                              </tr>
                            </table>
                          </td>
                          <td align="right" valign="middle" style="white-space:nowrap;">
                            <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="right" bgcolor="#14161A" style="background-color:#14161A;background-image:linear-gradient(#14161A,#14161A);border:1px solid #2C303A;border-radius:999px;">
                              <tr>
                                <td class="v-pill" style="padding:5px 10px;white-space:nowrap;">
                                  <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                                    <tr>
                                      <td valign="middle" style="padding-right:5px;">
                                        <span style="display:block;width:7px;height:7px;border-radius:50%;background-color:#60A5FA;background-image:linear-gradient(#60A5FA,#60A5FA);font-size:0;line-height:0;">&nbsp;</span>
                                      </td>
                                      <td valign="middle">
                                        <div class="gmail-blend-screen">
                                          <div class="gmail-blend-difference v-pill-txt" style="font-size:11px;line-height:1.2;font-weight:500;color:#F3F4F6;white-space:nowrap;">Kargoya Verildi</div>
                                        </div>
                                      </td>
                                    </tr>
                                  </table>
                                </td>
                              </tr>
                            </table>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>

                  <!-- Minimalist Centered Tracking Block (Matches PIN Email Aesthetic) -->
                  <tr>
                    <td align="center" style="padding:34px 20px 20px 20px;">
                      <div style="margin:0 0 24px 0;">
                        <div class="gmail-blend-screen">
                          <div class="gmail-blend-difference">
                            <h1 class="v-title" style="margin:0;font-size:27px;line-height:1.22;font-weight:700;letter-spacing:-0.025em;color:#FFFFFF;text-align:center;">
                              Gönderiniz kargoya verildi
                            </h1>
                          </div>
                        </div>
                      </div>

                      <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" bgcolor="#181A1F" style="background-color:#181A1F;background-image:linear-gradient(180deg,#21242C 0%,#14161A 100%);border:1px solid #343944;border-radius:16px;">
                        <tr>
                          <td align="center" style="padding:18px 32px;">
                            <div style="margin:0 0 8px 0;">
                              <div class="gmail-blend-screen">
                                <div class="gmail-blend-difference" style="font-size:10.5px;font-weight:600;letter-spacing:0.14em;text-transform:uppercase;color:#B8BDC8;text-align:center;">
                                  TAKİP KODUNUZ
                                </div>
                              </div>
                            </div>
                            <div class="gmail-blend-screen">
                              <div class="gmail-blend-difference v-code" style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-variant-numeric:tabular-nums;font-size:27px;line-height:1.2;font-weight:700;letter-spacing:0.12em;color:#FFFFFF;text-align:center;">
                                {{safeCode}}
                              </div>
                            </div>
                          </td>
                        </tr>
                      </table>

                      <div style="margin:22px 0 0 0;">
                        <div class="gmail-blend-screen">
                          <div class="gmail-blend-difference">
                            <p style="margin:0;font-size:13.5px;line-height:1.65;color:#C8CCD6;text-align:center;">
                              <strong style="color:#FFFFFF;">{{safeSender}}</strong> → <strong style="color:#FFFFFF;">{{safeRecipient}}</strong><br />
                              {{safeDestination}} · Tahmini: {{safeEta}}
                            </p>
                          </div>
                        </div>
                      </div>

                      <div style="margin:14px 0 22px 0;">
                        <div class="gmail-blend-screen">
                          <div class="gmail-blend-difference">
                            <p style="margin:0;font-size:13px;line-height:1.6;color:#B4B9C4;text-align:center;">
                              {{(isAirCargo
                                  ? $"Gönderiniz ADB Havalimanı Kargo Terminali'nde hava kargo çözüm ortağımıza devredilecektir.<br />{WebUtility.HtmlEncode(airCityLabel ?? "Varış")} noktasında teslim alındığında tekrar bilgilendirileceksiniz."
                                  : "Gönderiniz dağıtıma çıktığında 4 haneli teslimat PIN kodunuz<br />ayrıca bu e-posta adresine gönderilecektir.")}}
                            </p>
                          </div>
                        </div>
                      </div>

                      <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" bgcolor="#181A1F" style="background-color:#181A1F;background-image:linear-gradient(#181A1F,#181A1F);border:1px solid #383E4A;border-radius:999px;">
                        <tr>
                          <td align="center" style="padding:10px 24px;">
                            <a href="{{trackUrl}}" style="text-decoration:none;color:#FFFFFF;">
                              <span class="gmail-blend-screen" style="display:inline-block;">
                                <span class="gmail-blend-difference" style="display:inline-block;font-size:13px;font-weight:600;color:#FFFFFF;text-decoration:none;">Kargoyu takip et</span>
                              </span>
                            </a>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>

                  <!-- Monochrome Motion-Blur Ford Transit Custom Visual (No Courier) -->
                  <tr>
                    <td align="center" style="padding:6px 0 0 0;background-color:#090A0C;background-image:linear-gradient(#090A0C,#090A0C);">
                      <img src="{{vanUrl}}" alt="Velo35 Dağıtım Aracı — 35 VLO 004" style="display:block;width:100%;max-width:560px;height:auto;border:0;" />
                    </td>
                  </tr>

                  <!-- Security Footer -->
                  <tr>
                    <td align="center" style="padding:18px 20px 26px 20px;background-color:#090A0C;background-image:linear-gradient(#090A0C,#090A0C);">
                      <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">
                        <tr>
                          <td valign="middle" style="padding-right:6px;">
                            <img src="{{lockUrl}}" alt="" width="14" height="14" style="display:block;width:14px;height:14px;border:0;" />
                          </td>
                          <td valign="middle">
                            <div class="gmail-blend-screen">
                              <div class="gmail-blend-difference" style="font-size:12px;line-height:1.4;color:#B4B9C4;">{{(isAirCargo ? "Hava kargo gönderileri çözüm ortağımıza devredilir; teslimat PIN kodu gerekmez." : "Teslimat PIN kodunuz güvenlik gereği yalnızca dağıtım anında iletilir.")}}</div>
                            </div>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </body>
        </html>
        """;
    }

    private static string BuildShipmentCreatedPlainText(
        string recipientName,
        string senderName,
        string trackingCode,
        string destinationLabel,
        string etaLabel,
        bool isAirCargo = false,
        string? airCityLabel = null)
    {
        var name = string.IsNullOrWhiteSpace(recipientName) ? "Sayın Alıcı" : recipientName.Trim();
        var nextStepNote = isAirCargo
            ? $"Gönderiniz ADB Havalimanı Kargo Terminali'nde hava kargo çözüm ortağımıza devredilecektir. {airCityLabel ?? "Varış"} noktasında teslim alındığında tekrar bilgilendirileceksiniz."
            : "Gönderiniz dağıtıma çıktığında 4 haneli teslimat PIN kodunuz güvenlik gereği ayrıca bu e-posta adresine gönderilecektir.";
        return $"""
        Merhaba {name},

        {senderName} tarafından adınıza oluşturulan gönderiniz Velo35 tarafından kargoya verildi.

        Takip Kodu: {trackingCode}
        Gönderici: {senderName}
        Varış Bölgesi: {destinationLabel}
        Tahmini Teslimat: {etaLabel}

        {nextStepNote}

        Velo35 Lojistik
        """;
    }

    private static string BuildDeliveryPinPlainText(
        string recipientName,
        string senderName,
        string trackingCode,
        string pin,
        string destinationLabel,
        string etaLabel,
        bool isRegenerated,
        bool isBranchHold = false,
        bool isOutForDelivery = true)
    {
        var name = string.IsNullOrWhiteSpace(recipientName) ? "Sayın Alıcı" : recipientName.Trim();
        var intro = isRegenerated
            ? $"{trackingCode} takip kodlu gönderiniz için teslimat PIN kodunuz yenilenmiştir (önceki kod artık geçersizdir)."
            : (isBranchHold
                ? $"{trackingCode} takip kodlu gönderiniz Konak Merkez Şubemizden elden teslim alınmaya hazırdır."
                : (isOutForDelivery
                    ? $"{trackingCode} takip kodlu gönderiniz dağıtıma çıktı."
                    : $"{trackingCode} takip kodlu gönderiniz için teslimat PIN kodunuz hazırlandı."));
        var shareText = isBranchHold
            ? "Gönderinizi şubeden teslim alırken bu kodu yalnızca Velo35 şube görevlisiyle paylaşın."
            : "Gönderinizi teslim alırken bu kodu yalnızca velo35 kuryesiyle paylaşın.";

        return $"""
        Merhaba {name},

        {intro}

        TESLİMAT PIN KODUNUZ: {pin}

        Takip Kodu: {trackingCode}
        Gönderici: {senderName}
        Varış Bölgesi: {destinationLabel}
        Tahmini Teslimat: {etaLabel}

        {shareText} Bu kod yalnızca bu teslimat için geçerlidir.

        Velo35 Lojistik
        """;
    }

    private static string MaskEmailForLog(string email)
    {
        var atIndex = email.IndexOf('@');
        if (atIndex <= 1)
            return "***";

        return $"{email[0]}***{email[atIndex..]}";
    }

    private static string Truncate(string? value, int maxLen)
    {
        var text = (value ?? string.Empty).Trim();
        return text.Length <= maxLen ? text : text[..maxLen];
    }
}
