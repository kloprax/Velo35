using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json;
using Velo35.Models;

namespace Velo35.Services;

/// <summary>
/// Sends Velo35 transactional emails via Brevo REST API v3 over HTTPS:
/// 1) Shipment Accepted / Tracking Info email (Option B, no PIN) on creation/approval.
/// 2) Out-for-Delivery PIN email (dark obsidian 4-tile card + Ford Transit Custom banner) on dispatch or Admin resend.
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

        var htmlContent = BuildShipmentCreatedHtml(
            baseUrl,
            shipment.RecipientName,
            shipment.SenderName,
            shipment.TrackingCode,
            destinationLabel,
            etaLabel);

        var textContent = BuildShipmentCreatedPlainText(
            shipment.RecipientName,
            shipment.SenderName,
            shipment.TrackingCode,
            destinationLabel,
            etaLabel);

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

        var subject = isRegenerated
            ? $"Velo35 Yeni Teslimat PIN Kodunuz - {shipment.TrackingCode}"
            : $"Velo35 Teslimat PIN Kodunuz - {shipment.TrackingCode}";

        var destinationLabel = FormatDestination(shipment, districtName);
        var etaLabel = FormatEtaTurkey(shipment.EstimatedDeliveryAt);
        var statusBadgeLabel = shipment.Status == Models.ShipmentStatus.OutForDelivery
            ? "Dağıtımda"
            : (isRegenerated ? "Yeni PIN" : "Teslimata Hazır");

        var baseUrl = GetPublicBaseUrl();

        var htmlContent = BuildDeliveryPinHtml(
            baseUrl,
            shipment.TrackingCode,
            pin,
            statusBadgeLabel,
            isRegenerated);

        var textContent = BuildDeliveryPinPlainText(
            shipment.RecipientName,
            shipment.SenderName,
            shipment.TrackingCode,
            pin,
            destinationLabel,
            etaLabel,
            isRegenerated);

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
        bool isRegenerated)
    {
        var safeCode = WebUtility.HtmlEncode(trackingCode);
        var safeStatus = WebUtility.HtmlEncode(statusBadgeLabel);
        var digits = pin.Trim().PadRight(4, ' ').ToCharArray();
        var d0 = WebUtility.HtmlEncode(digits[0].ToString());
        var d1 = WebUtility.HtmlEncode(digits[1].ToString());
        var d2 = WebUtility.HtmlEncode(digits[2].ToString());
        var d3 = WebUtility.HtmlEncode(digits[3].ToString());

        var headingText = isRegenerated ? "Yeni teslimat PIN kodunuz" : "Teslimat PIN kodunuz";
        var subNoteHtml = isRegenerated
            ? "Önceki PIN kodu iptal edilmiştir.<br />Gönderinizi teslim alırken bu kodu yalnızca velo35 kuryesiyle paylaşın."
            : "Gönderinizi teslim alırken bu kodu yalnızca<br />velo35 kuryesiyle paylaşın.";

        var logoUrl = $"{baseUrl}/img/velo35-email-mark.png";
        var vanUrl = $"{baseUrl}/img/email-van-banner.jpg";
        var lockUrl = $"{baseUrl}/img/velo35-email-lock.png";

        return $$"""
        <!DOCTYPE html>
        <html lang="tr">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />
          <meta name="color-scheme" content="dark" />
          <meta name="supported-color-schemes" content="dark" />
          <title>Velo35 Teslimat PIN Kodunuz</title>
        </head>
        <body style="margin:0;padding:0;background-color:#050507;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#FFFFFF;-webkit-font-smoothing:antialiased;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#050507" style="background-color:#050507;padding:24px 12px;">
            <tr>
              <td align="center">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#090A0C" style="max-width:560px;background-color:#090A0C;border-radius:24px;overflow:hidden;border:1px solid #1C1F26;">
                  <!-- Top 3-column header: Brand | Tracking Code | Status Pill -->
                  <tr>
                    <td style="padding:26px 24px 8px 24px;">
                      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                        <tr>
                          <td align="left" valign="middle" style="white-space:nowrap;">
                            <img src="{{logoUrl}}" alt="velo35" width="28" height="28" style="display:inline-block;vertical-align:middle;border:0;margin-right:8px;" />
                            <span style="display:inline-block;vertical-align:middle;font-size:19px;font-weight:700;letter-spacing:-0.03em;color:#FFFFFF;">velo35</span>
                          </td>
                          <td align="center" valign="middle" style="padding:0 6px;">
                            <span style="display:inline-block;padding:6px 12px;background-color:#14161A;border:1px solid #2A2E36;border-radius:999px;font-family:'SFMono-Regular',Consolas,'Liberation Mono','Courier New',monospace;font-size:11.5px;letter-spacing:0.06em;color:#CDD2DA;white-space:nowrap;">
                              {{safeCode}}
                            </span>
                          </td>
                          <td align="right" valign="middle" style="white-space:nowrap;">
                            <span style="display:inline-block;padding:6px 12px;background-color:#14161A;border:1px solid #2A2E36;border-radius:999px;font-size:12px;font-weight:500;color:#E5E7EB;white-space:nowrap;">
                              <span style="display:inline-block;width:7px;height:7px;border-radius:50%;background-color:#34D399;vertical-align:middle;margin-right:6px;"></span>{{safeStatus}}
                            </span>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>

                  <!-- Main Heading & 4-Digit PIN Tiles -->
                  <tr>
                    <td align="center" style="padding:36px 24px 20px 24px;">
                      <h1 style="margin:0 0 26px 0;font-size:28px;line-height:1.2;font-weight:700;letter-spacing:-0.025em;color:#FFFFFF;">
                        {{headingText}}
                      </h1>

                      <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">
                        <tr>
                          <td align="center" valign="middle" width="66" height="76" bgcolor="#181A1F" style="width:66px;height:76px;background-color:#181A1F;background-image:linear-gradient(180deg,#1F2229 0%,#14161A 100%);border:1px solid #30343E;border-radius:14px;font-size:36px;font-weight:700;color:#FFFFFF;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
                            {{d0}}
                          </td>
                          <td width="12" style="width:12px;font-size:0;line-height:0;">&nbsp;</td>
                          <td align="center" valign="middle" width="66" height="76" bgcolor="#181A1F" style="width:66px;height:76px;background-color:#181A1F;background-image:linear-gradient(180deg,#1F2229 0%,#14161A 100%);border:1px solid #30343E;border-radius:14px;font-size:36px;font-weight:700;color:#FFFFFF;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
                            {{d1}}
                          </td>
                          <td width="12" style="width:12px;font-size:0;line-height:0;">&nbsp;</td>
                          <td align="center" valign="middle" width="66" height="76" bgcolor="#181A1F" style="width:66px;height:76px;background-color:#181A1F;background-image:linear-gradient(180deg,#1F2229 0%,#14161A 100%);border:1px solid #30343E;border-radius:14px;font-size:36px;font-weight:700;color:#FFFFFF;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
                            {{d2}}
                          </td>
                          <td width="12" style="width:12px;font-size:0;line-height:0;">&nbsp;</td>
                          <td align="center" valign="middle" width="66" height="76" bgcolor="#181A1F" style="width:66px;height:76px;background-color:#181A1F;background-image:linear-gradient(180deg,#1F2229 0%,#14161A 100%);border:1px solid #30343E;border-radius:14px;font-size:36px;font-weight:700;color:#FFFFFF;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
                            {{d3}}
                          </td>
                        </tr>
                      </table>

                      <p style="margin:26px 0 0 0;font-size:14px;line-height:1.6;color:#A1A6B2;text-align:center;">
                        {{subNoteHtml}}
                      </p>
                    </td>
                  </tr>

                  <!-- Monochrome Ford Transit Custom + Courier Hero Visual -->
                  <tr>
                    <td align="center" style="padding:8px 0 0 0;background-color:#090A0C;">
                      <img src="{{vanUrl}}" alt="Velo35 Dağıtım Aracı — 35 VLO 004" width="560" style="display:block;width:100%;max-width:560px;height:auto;border:0;" />
                    </td>
                  </tr>

                  <!-- Security Footer -->
                  <tr>
                    <td align="center" style="padding:18px 24px 26px 24px;background-color:#090A0C;">
                      <img src="{{lockUrl}}" alt="" width="14" height="14" style="display:inline-block;vertical-align:middle;border:0;margin-right:6px;" />
                      <span style="display:inline-block;vertical-align:middle;font-size:12.5px;color:#8E94A0;">
                        Bu kod yalnızca bu teslimat için geçerlidir.
                      </span>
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
        string etaLabel)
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
          <meta name="color-scheme" content="dark" />
          <meta name="supported-color-schemes" content="dark" />
          <title>Velo35 Gönderiniz Kargoya Verildi</title>
        </head>
        <body style="margin:0;padding:0;background-color:#050507;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#FFFFFF;-webkit-font-smoothing:antialiased;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#050507" style="background-color:#050507;padding:24px 12px;">
            <tr>
              <td align="center">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#090A0C" style="max-width:560px;background-color:#090A0C;border-radius:24px;overflow:hidden;border:1px solid #1C1F26;">
                  <!-- Top 3-column header: Brand | Tracking Code | Status Pill -->
                  <tr>
                    <td style="padding:26px 24px 8px 24px;">
                      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                        <tr>
                          <td align="left" valign="middle" style="white-space:nowrap;">
                            <img src="{{logoUrl}}" alt="velo35" width="28" height="28" style="display:inline-block;vertical-align:middle;border:0;margin-right:8px;" />
                            <span style="display:inline-block;vertical-align:middle;font-size:19px;font-weight:700;letter-spacing:-0.03em;color:#FFFFFF;">velo35</span>
                          </td>
                          <td align="center" valign="middle" style="padding:0 6px;">
                            <span style="display:inline-block;padding:6px 12px;background-color:#14161A;border:1px solid #2A2E36;border-radius:999px;font-family:'SFMono-Regular',Consolas,'Liberation Mono','Courier New',monospace;font-size:11.5px;letter-spacing:0.06em;color:#CDD2DA;white-space:nowrap;">
                              {{safeCode}}
                            </span>
                          </td>
                          <td align="right" valign="middle" style="white-space:nowrap;">
                            <span style="display:inline-block;padding:6px 12px;background-color:#14161A;border:1px solid #2A2E36;border-radius:999px;font-size:12px;font-weight:500;color:#E5E7EB;white-space:nowrap;">
                              <span style="display:inline-block;width:7px;height:7px;border-radius:50%;background-color:#60A5FA;vertical-align:middle;margin-right:6px;"></span>Kargoya Verildi
                            </span>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>

                  <!-- Minimalist Centered Tracking Block (Matches PIN Email Aesthetic) -->
                  <tr>
                    <td align="center" style="padding:36px 24px 20px 24px;">
                      <h1 style="margin:0 0 24px 0;font-size:28px;line-height:1.2;font-weight:700;letter-spacing:-0.025em;color:#FFFFFF;">
                        Gönderiniz kargoya verildi
                      </h1>

                      <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" bgcolor="#181A1F" style="background-color:#181A1F;background-image:linear-gradient(180deg,#1F2229 0%,#14161A 100%);border:1px solid #30343E;border-radius:16px;">
                        <tr>
                          <td align="center" style="padding:18px 34px;">
                            <div style="font-size:10.5px;font-weight:600;letter-spacing:0.14em;text-transform:uppercase;color:#8E94A0;margin-bottom:8px;">
                              TAKİP KODUNUZ
                            </div>
                            <div style="font-family:'SFMono-Regular',Consolas,'Liberation Mono','Courier New',monospace;font-size:26px;font-weight:700;letter-spacing:0.09em;color:#FFFFFF;">
                              {{safeCode}}
                            </div>
                          </td>
                        </tr>
                      </table>

                      <p style="margin:22px 0 0 0;font-size:13.5px;line-height:1.65;color:#A1A6B2;text-align:center;">
                        <strong style="color:#E5E7EB;">{{safeSender}}</strong> → <strong style="color:#E5E7EB;">{{safeRecipient}}</strong><br />
                        {{safeDestination}} · Tahmini: {{safeEta}}
                      </p>

                      <p style="margin:14px 0 22px 0;font-size:13.5px;line-height:1.6;color:#949AA6;text-align:center;">
                        Gönderiniz dağıtıma çıktığında 4 haneli teslimat PIN kodunuz<br />ayrıca bu e-posta adresine gönderilecektir.
                      </p>

                      <a href="{{trackUrl}}" style="display:inline-block;padding:10px 22px;background-color:#181A1F;border:1px solid #30343E;color:#FFFFFF;text-decoration:none;border-radius:999px;font-size:13px;font-weight:600;">
                        Kargoyu takip et
                      </a>
                    </td>
                  </tr>

                  <!-- Monochrome Motion-Blur Ford Transit Custom Visual (No Courier) -->
                  <tr>
                    <td align="center" style="padding:6px 0 0 0;background-color:#090A0C;">
                      <img src="{{vanUrl}}" alt="Velo35 Dağıtım Aracı — 35 VLO 004" width="560" style="display:block;width:100%;max-width:560px;height:auto;border:0;" />
                    </td>
                  </tr>

                  <!-- Security Footer -->
                  <tr>
                    <td align="center" style="padding:18px 24px 26px 24px;background-color:#090A0C;">
                      <img src="{{lockUrl}}" alt="" width="14" height="14" style="display:inline-block;vertical-align:middle;border:0;margin-right:6px;" />
                      <span style="display:inline-block;vertical-align:middle;font-size:12.5px;color:#8E94A0;">
                        Teslimat PIN kodunuz güvenlik gereği yalnızca dağıtım anında iletilir.
                      </span>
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
        string etaLabel)
    {
        var name = string.IsNullOrWhiteSpace(recipientName) ? "Sayın Alıcı" : recipientName.Trim();
        return $"""
        Merhaba {name},

        {senderName} tarafından adınıza oluşturulan gönderiniz Velo35 tarafından kabul edildi.

        Takip Kodu: {trackingCode}
        Gönderici: {senderName}
        Varış Bölgesi: {destinationLabel}
        Tahmini Teslimat: {etaLabel}

        Gönderiniz dağıtıma çıktığında 4 haneli teslimat PIN kodunuz güvenlik gereği ayrıca bu e-posta adresine gönderilecektir.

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
        bool isRegenerated)
    {
        var name = string.IsNullOrWhiteSpace(recipientName) ? "Sayın Alıcı" : recipientName.Trim();
        var intro = isRegenerated
            ? $"{trackingCode} takip kodlu gönderiniz için teslimat PIN kodunuz yenilenmiştir (önceki kod artık geçersizdir)."
            : $"{trackingCode} takip kodlu gönderiniz dağıtıma çıktı.";

        return $"""
        Merhaba {name},

        {intro}

        TESLİMAT PIN KODUNUZ: {pin}

        Takip Kodu: {trackingCode}
        Gönderici: {senderName}
        Varış Bölgesi: {destinationLabel}
        Tahmini Teslimat: {etaLabel}

        Gönderinizi teslim alırken bu kodu yalnızca velo35 kuryesiyle paylaşın. Bu kod yalnızca bu teslimat için geçerlidir.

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
