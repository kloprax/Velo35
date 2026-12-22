using System.Collections.Concurrent;
using System.Globalization;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using Velo35.Data;
using Velo35.DTOs;
using Velo35.Models;
using Velo35.Services;

namespace Velo35.Controllers;

[ApiController]
[Route("api/[controller]")]
public class ShipmentsController : ControllerBase
{
    private const int MaxImageCount = 3;
    private const long MaxImageBytes = 8 * 1024 * 1024;
    private const long MaxAudioBytes = 15 * 1024 * 1024;
    private const long MaxRequestBytes = 25 * 1024 * 1024;

    // Anti-spam limits for public manual submissions awaiting approval
    private const int MaxPendingPerIp = 10;
    private const int MaxPendingPerPhone = 10;
    private const int MaxTotalPendingQueue = 100;
    private const int MinManualFormFillMs = 2500;
    private const int DuplicateSubmitGuardSeconds = 45;
    private const int PendingExpiryHours = 48;

    // Bulk AI file-import limits (pure extracted text from browser, max 50 shipments)
    private const int MaxBulkAiShipments = 50;
    private const int MaxBulkTextChars = 150_000;

    // 4-digit delivery PIN brute-force protection
    private const int MaxFailedPinAttempts = 5;
    private const int PinLockoutMinutes = 15;
    private static readonly ConcurrentDictionary<int, (int Failures, DateTime LockedUntilUtc)> PinFailureTracker = new();

    // 6-digit tracking OTP protection for high-security shipments (firearms / jewelry / valuables)
    private const int TrackingOtpValidMinutes = 10;
    private const int TrackingOtpCooldownSeconds = 45;
    private const int TrackingOtpMaxFailedAttempts = 5;
    private const int TrackingOtpLockoutMinutes = 15;
    private static readonly ConcurrentDictionary<string, (string Code, DateTime ExpiresAtUtc, DateTime LastSentAtUtc, int FailedAttempts, DateTime LockedUntilUtc)> TrackingOtpStore = new();

    public static void ClearPinLockout(int shipmentId) => PinFailureTracker.TryRemove(shipmentId, out _);

    private static readonly JsonSerializerOptions RequestJsonOptions = new()
    {
        PropertyNameCaseInsensitive = true
    };

    private readonly VeloDbContext _context;
    private readonly GeminiService _geminiService;
    private readonly LogisticsEngine _logisticsEngine;
    private readonly EmailService _emailService;
    private readonly IHostEnvironment _env;

    public ShipmentsController(
        VeloDbContext context,
        GeminiService geminiService,
        LogisticsEngine logisticsEngine,
        EmailService emailService,
        IHostEnvironment env)
    {
        _context = context;
        _geminiService = geminiService;
        _logisticsEngine = logisticsEngine;
        _emailService = emailService;
        _env = env;
    }

    // POST: api/shipments/ai/transcribe
    [HttpPost("ai/transcribe")]
    [EnableRateLimiting("public-ai")]
    [RequestSizeLimit(MaxAudioBytes + 1_048_576)]
    [RequestFormLimits(MultipartBodyLengthLimit = MaxAudioBytes + 1_048_576)]
    public async Task<IActionResult> TranscribeAudio([FromForm] IFormFile? audio, CancellationToken ct)
    {
        if (audio == null || audio.Length == 0)
            return BadRequest(new { message = "Lütfen bir ses kaydı gönderin." });

        var (audioAttachment, error) = await ReadAudioFileAsync(audio, ct);
        if (error != null || audioAttachment == null)
            return BadRequest(new { message = error });

        try
        {
            var text = await _geminiService.TranscribeAudioAsync(audioAttachment, ct);
            if (string.IsNullOrWhiteSpace(text))
                return BadRequest(new { message = "Ses kaydında anlaşılır konuşma tespit edilemedi. Mikrofonun açık olduğundan emin olup tekrar deneyin." });

            return Ok(new { text });
        }
        catch (Exception ex)
        {
            return StatusCode(502, new
            {
                message = "Ses kaydı metne çevrilemedi.",
                detail = _env.IsDevelopment() ? ex.Message : null
            });
        }
    }

    // POST: api/shipments/ai (Public — strict validation & anti-spam)
    [HttpPost("ai")]
    [EnableRateLimiting("public-ai")]
    [RequestSizeLimit(MaxRequestBytes)]
    [RequestFormLimits(MultipartBodyLengthLimit = MaxRequestBytes)]
    public async Task<IActionResult> CreateWithAi(CancellationToken ct)
    {
        var (text, images, audio, _, readError) = await ReadAiSubmissionAsync(ct);
        if (readError != null)
            return BadRequest(new { message = readError });

        // Katman 1 (Gemini öncesi): XSS / HTML / script enjeksiyonunu en baştan yakalayıp kesin engelle
        if (InputSecurityGuard.TryDetectUnsafeInput(text, out _))
        {
            return UnprocessableEntity(new
            {
                code = "SECURITY_VIOLATION",
                message = InputSecurityGuard.DefaultRejectionMessage,
                missingFields = Array.Empty<object>(),
                detected = new { }
            });
        }

        AiShipmentAnalysisResult analysis;
        try
        {
            analysis = await _geminiService.AnalyzeShipmentAsync(text, images, audio, relaxedAdminMode: false, ct);
        }
        catch (Exception ex)
        {
            return StatusCode(502, new
            {
                message = "AI analiz servisine ulaşılamadı.",
                detail = _env.IsDevelopment() ? ex.Message : null
            });
        }

        var turkishCulture = CultureInfo.GetCultureInfo("tr-TR");

        // Yasaklı / mevzuat dışı içerikleri (tam otomatik silah, mühimmat, patlayıcı, uyuşturucu vb.) kayıt açmadan kesin reddet
        if (analysis.IsProhibitedContent == true)
        {
            var prohibitedMessage = SanitizeAssistantReply(analysis.ProhibitedReason);
            if (string.IsNullOrWhiteSpace(prohibitedMessage))
                prohibitedMessage = SanitizeAssistantReply(analysis.AssistantReply);
            if (string.IsNullOrWhiteSpace(prohibitedMessage))
            {
                prohibitedMessage = "Talep edilen içerik, ilgili mevzuat düzenlemeleri kapsamında taşınamadığı için gönderi kaydı oluşturulamamaktadır.";
            }

            return UnprocessableEntity(new
            {
                code = "PROHIBITED_CONTENT",
                message = prohibitedMessage,
                missingFields = new object[]
                {
                    new
                    {
                        key = "contentDescription",
                        label = "Ürün bilgisi",
                        hint = "Mevzuat gereği taşınması yasaklı içerik",
                        snippet = "ürün: "
                    }
                },
                detected = new { }
            });
        }

        var aiInvalidSet = new HashSet<string>(
            (analysis.InvalidFields ?? new List<string>()).Where(k => !string.IsNullOrWhiteSpace(k)).Select(k => k.Trim()),
            StringComparer.OrdinalIgnoreCase);

        var airCargoCode = CleanAirCargoCode(analysis.AirCargoDestinationCode);
        var districts = await _context.Districts.ToListAsync(ct);
        var district = MatchDistrict(districts, CleanExtractedText(analysis.DistrictName), airCargoCode, turkishCulture);

        var rawSenderName = CleanExtractedText(analysis.SenderName);
        var rawRecipientName = CleanExtractedText(analysis.RecipientName);
        var rawRecipientEmail = CleanExtractedText(analysis.RecipientEmail);
        var rawStreetAddress = CleanExtractedText(analysis.StreetAddress);
        var rawContent = CleanExtractedText(analysis.ContentDescription);

        // Katman 2 (Görsel/ses OCR sonrası): AI tarafından çıkarılan alanlarda da XSS / HTML etiketi varsa engelle
        if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(rawSenderName) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(rawRecipientName) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(rawRecipientEmail) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(rawStreetAddress) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(rawContent) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(analysis.SenderPhone) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(analysis.RecipientPhone) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(analysis.OriginDistrictName) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(analysis.PickupAddress) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(analysis.TranscribedSummary))
        {
            return UnprocessableEntity(new
            {
                code = "SECURITY_VIOLATION",
                message = InputSecurityGuard.DefaultRejectionMessage,
                missingFields = Array.Empty<object>(),
                detected = new { }
            });
        }

        var senderNameValid = IsValidPersonOrCompanyName(rawSenderName, out var senderNameReason)
            && !aiInvalidSet.Contains("senderName");
        var senderPhoneValid = TryNormalizeValidTurkishPhone(analysis.SenderPhone, out var senderPhone, out var senderPhoneReason)
            && !aiInvalidSet.Contains("senderPhone");
        var recipientNameValid = IsValidPersonOrCompanyName(rawRecipientName, out var recipientNameReason)
            && !aiInvalidSet.Contains("recipientName");
        var recipientPhoneValid = TryNormalizeValidTurkishPhone(analysis.RecipientPhone, out var recipientPhone, out var recipientPhoneReason)
            && !aiInvalidSet.Contains("recipientPhone");
        var recipientEmailValid = TryNormalizeValidEmail(rawRecipientEmail, out var recipientEmail, out var recipientEmailReason)
            && !aiInvalidSet.Contains("recipientEmail");
        var districtValid = district != null && !aiInvalidSet.Contains("district") && !aiInvalidSet.Contains("districtName");
        var addressValid = IsValidStreetAddress(rawStreetAddress, district, out var addressReason)
            && !aiInvalidSet.Contains("streetAddress");
        var contentValid = IsValidConcreteContent(rawContent, out var contentReason)
            && !aiInvalidSet.Contains("contentDescription");

        var missingFields = new List<object>();
        var missingLabels = new List<string>();

        if (!senderNameValid)
        {
            missingFields.Add(new
            {
                key = "senderName",
                label = "Gönderici ad soyad",
                hint = senderNameReason ?? "Gerçek ad ve soyad (Örn: Mert Aydın)",
                snippet = "gönderici: "
            });
            missingLabels.Add("geçerli gönderici ad soyadını");
        }
        if (!senderPhoneValid)
        {
            missingFields.Add(new
            {
                key = "senderPhone",
                label = "Gönderici telefonu",
                hint = senderPhoneReason ?? "Geçerli TR numarası (Örn: 0532 486 71 29)",
                snippet = "gönderici tel: "
            });
            missingLabels.Add("geçerli gönderici telefon numarasını");
        }
        if (!recipientNameValid)
        {
            missingFields.Add(new
            {
                key = "recipientName",
                label = "Alıcı ad soyad",
                hint = recipientNameReason ?? "Gerçek ad ve soyad (Örn: Ahmet Yılmaz)",
                snippet = "alıcı: "
            });
            missingLabels.Add("geçerli alıcı ad soyadını");
        }
        if (!recipientPhoneValid)
        {
            missingFields.Add(new
            {
                key = "recipientPhone",
                label = "Alıcı telefonu",
                hint = recipientPhoneReason ?? "Geçerli TR numarası (Örn: 0544 619 38 52)",
                snippet = "alıcı tel: "
            });
            missingLabels.Add("geçerli alıcı telefon numarasını");
        }
        if (!recipientEmailValid)
        {
            missingFields.Add(new
            {
                key = "recipientEmail",
                label = "Alıcı e-postası",
                hint = recipientEmailReason ?? "Teslimat PIN kodu yalnızca bu adrese gider (Örn: ad.soyad@gmail.com)",
                snippet = "alıcı mail: "
            });
            missingLabels.Add("teslimat PIN kodunun gönderileceği alıcı e-posta adresini");
        }
        if (!districtValid)
        {
            missingFields.Add(new
            {
                key = "district",
                label = "Varış ilçesi / şehir",
                hint = "Örn: Karşıyaka, Bornova veya İstanbul",
                snippet = "ilçe: "
            });
            missingLabels.Add("varış ilçesini veya şehrini");
        }
        if (!addressValid)
        {
            missingFields.Add(new
            {
                key = "streetAddress",
                label = "Açık adres",
                hint = addressReason ?? "Mahalle, cadde/sokak ve bina no",
                snippet = "adres: "
            });
            missingLabels.Add("açık ve gerçek adresi");
        }
        if (!contentValid)
        {
            missingFields.Add(new
            {
                key = "contentDescription",
                label = "Ürün bilgisi",
                hint = contentReason ?? "Somut ürün adı (yalnızca koli/paket değil)",
                snippet = "ürün: "
            });
            missingLabels.Add("Ürün Bilgisi alanını (paketin içindeki somut ürünü)");
        }

        // If Gemini flagged the submission as fabricated/troll even without specific field keys, still block cleanly
        if (analysis.IsSuspiciousOrFake == true && missingFields.Count == 0)
        {
            return UnprocessableEntity(new
            {
                code = "MISSING_REQUIRED_FIELDS",
                message = SanitizeAssistantReply(analysis.AssistantReply) is { Length: >= 18 } reply
                    ? reply
                    : "Paylaştığın bilgilerde gerçekçi görünmeyen ifadeler tespit ettik. Gönderi kaydı açabilmemiz için lütfen doğrulanabilir ad-soyad, telefon, açık adres ve ürün bilgisi gir.",
                missingFields = new object[]
                {
                    new { key = "senderName", label = "Gönderici ad soyad", hint = "Gerçek ad ve soyad", snippet = "gönderici: " },
                    new { key = "recipientName", label = "Alıcı ad soyad", hint = "Gerçek ad ve soyad", snippet = "alıcı: " },
                    new { key = "streetAddress", label = "Açık adres", hint = "Doğrulanabilir sokak/cadde ve bina no", snippet = "adres: " },
                    new { key = "contentDescription", label = "Ürün bilgisi", hint = "Taşınacak gerçek ürün", snippet = "ürün: " }
                },
                detected = new { }
            });
        }

        if (missingFields.Count > 0)
        {
            var politeFallback = BuildPoliteMissingMessage(
                missingLabels,
                districtValid ? district?.Name : null,
                contentValid ? rawContent : null,
                analysis.IsSuspiciousOrFake == true);

            var aiReply = SanitizeAssistantReply(analysis.AssistantReply);
            var aiReplyLower = aiReply.ToLower(turkishCulture);
            var coversAllMissing = !string.IsNullOrWhiteSpace(aiReply) && aiReply.Length >= 18
                && (senderNameValid || aiReplyLower.Contains("gönderici"))
                && (senderPhoneValid || aiReplyLower.Contains("telefon") || aiReplyLower.Contains("numara"))
                && (recipientNameValid || aiReplyLower.Contains("alıcı"))
                && (recipientPhoneValid || aiReplyLower.Contains("telefon") || aiReplyLower.Contains("numara"))
                && (recipientEmailValid || aiReplyLower.Contains("e-posta") || aiReplyLower.Contains("eposta") || aiReplyLower.Contains("mail"))
                && (districtValid || aiReplyLower.Contains("ilçe") || aiReplyLower.Contains("şehir") || aiReplyLower.Contains("varış"))
                && (addressValid || aiReplyLower.Contains("adres"))
                && (contentValid
                    || aiReplyLower.Contains("ürün")
                    || aiReplyLower.Contains("içeriğ")
                    || aiReplyLower.Contains("içerik")
                    || aiReplyLower.Contains("içinde ne")
                    || aiReplyLower.Contains("içindeki")
                    || aiReplyLower.Contains("ne olduğunu")
                    || aiReplyLower.Contains("ne gönder"));
            var finalMessage = coversAllMissing ? aiReply : politeFallback;

            return UnprocessableEntity(new
            {
                code = "MISSING_REQUIRED_FIELDS",
                message = finalMessage,
                missingFields,
                detected = new
                {
                    senderName = senderNameValid ? rawSenderName : null,
                    senderPhone = senderPhoneValid ? senderPhone : null,
                    recipientName = recipientNameValid ? rawRecipientName : null,
                    recipientPhone = recipientPhoneValid ? recipientPhone : null,
                    recipientEmail = recipientEmailValid ? recipientEmail : null,
                    district = districtValid ? district?.Name : null,
                    corridor = districtValid ? district?.Corridor.ToString() : null,
                    airCargoDestinationCode = districtValid ? airCargoCode : null,
                    streetAddress = addressValid ? rawStreetAddress : null,
                    contentDescription = contentValid ? rawContent : null,
                    packageType = Enum.TryParse<PackageType>(analysis.PackageType, true, out var detectedPkg)
                        ? detectedPkg.ToString()
                        : null,
                    weightKg = analysis.WeightKg is > 0 ? Math.Round(analysis.WeightKg.Value, 2) : (double?)null,
                    volumetricWeight = analysis.VolumetricWeight is > 0 ? Math.Round(analysis.VolumetricWeight.Value, 2) : (double?)null,
                    transcribedSummary = string.IsNullOrWhiteSpace(analysis.TranscribedSummary) ? null : analysis.TranscribedSummary.Trim()
                }
            });
        }

        var detectedPackageType = Enum.TryParse<PackageType>(analysis.PackageType, true, out var parsedAiPkg)
            ? parsedAiPkg
            : PackageType.Box;
        var detectedWeightKg = analysis.WeightKg is > 0 ? Math.Round(analysis.WeightKg.Value, 2) : 1.0;
        var detectedVolumetric = analysis.VolumetricWeight is > 0 ? Math.Round(analysis.VolumetricWeight.Value, 2) : 1.0;

        if (!LogisticsEngine.ValidatePackageSpecs(
                detectedPackageType,
                detectedWeightKg,
                detectedVolumetric,
                out var aiWeightErr,
                out var aiDesiErr,
                out var aiSpecSummary))
        {
            var specMissing = new List<object>();
            if (aiWeightErr != null)
            {
                specMissing.Add(new
                {
                    key = "weightKg",
                    label = "Paket tipi / ağırlık",
                    hint = aiWeightErr,
                    snippet = "paket: "
                });
            }
            if (aiDesiErr != null && aiWeightErr == null)
            {
                specMissing.Add(new
                {
                    key = "volumetricWeight",
                    label = "Paket tipi / desi",
                    hint = aiDesiErr,
                    snippet = "paket: "
                });
            }

            return UnprocessableEntity(new
            {
                code = "INVALID_PACKAGE_SPECS",
                message = aiSpecSummary,
                missingFields = specMissing,
                detected = new
                {
                    senderName = rawSenderName,
                    senderPhone,
                    recipientName = rawRecipientName,
                    recipientPhone,
                    recipientEmail,
                    district = district!.Name,
                    corridor = district.Corridor.ToString(),
                    airCargoDestinationCode = airCargoCode,
                    streetAddress = rawStreetAddress,
                    contentDescription = rawContent,
                    packageType = detectedPackageType.ToString(),
                    weightKg = detectedWeightKg,
                    volumetricWeight = detectedVolumetric
                }
            });
        }

        var responsePayload = await BuildAndOptionallySaveShipmentAsync(
            analysis,
            district!,
            rawSenderName,
            senderPhone,
            rawRecipientName,
            recipientPhone,
            recipientEmail,
            rawStreetAddress,
            rawContent,
            airCargoCode,
            text,
            images.Count,
            audio != null,
            isAdminTest: false,
            saveToDatabase: true,
            ct);

        return Ok(responsePayload);
    }

    // POST: api/shipments/ai/admin-test (Admin only — relaxed prompt, no validation blockers)
    [Authorize(Roles = "Admin")]
    [HttpPost("ai/admin-test")]
    [RequestSizeLimit(MaxRequestBytes)]
    [RequestFormLimits(MultipartBodyLengthLimit = MaxRequestBytes)]
    public async Task<IActionResult> CreateWithAiAdminTest(CancellationToken ct)
    {
        var (text, images, audio, saveToDatabase, readError) = await ReadAiSubmissionAsync(ct);
        if (readError != null)
            return BadRequest(new { message = readError });

        AiShipmentAnalysisResult analysis;
        try
        {
            analysis = await _geminiService.AnalyzeShipmentAsync(text, images, audio, relaxedAdminMode: true, ct);
        }
        catch (Exception ex)
        {
            return StatusCode(502, new
            {
                message = "AI analiz servisine ulaşılamadı.",
                detail = _env.IsDevelopment() ? ex.Message : null
            });
        }

        var turkishCulture = CultureInfo.GetCultureInfo("tr-TR");
        var airCargoCode = CleanAirCargoCode(analysis.AirCargoDestinationCode);
        var districts = await _context.Districts.ToListAsync(ct);
        var district = MatchDistrict(districts, (analysis.DistrictName ?? string.Empty).Trim(), airCargoCode, turkishCulture)
            ?? districts.First(d => d.Id == 1);

        var senderName = string.IsNullOrWhiteSpace(analysis.SenderName) ? "Admin Test Gönderici" : analysis.SenderName.Trim();
        var recipientName = string.IsNullOrWhiteSpace(analysis.RecipientName) ? "Test Alıcı" : analysis.RecipientName.Trim();
        var senderPhone = string.IsNullOrWhiteSpace(analysis.SenderPhone) ? null : analysis.SenderPhone.Trim();
        var recipientPhone = string.IsNullOrWhiteSpace(analysis.RecipientPhone) ? null : analysis.RecipientPhone.Trim();
        var recipientEmail = TryNormalizeValidEmail(analysis.RecipientEmail, out var normAdminEmail, out _) ? normAdminEmail : null;
        var streetAddress = string.IsNullOrWhiteSpace(analysis.StreetAddress) ? $"{district.Name} Merkez Test Adresi" : analysis.StreetAddress.Trim();
        var contentDescription = string.IsNullOrWhiteSpace(analysis.ContentDescription) ? "Test Gönderisi" : analysis.ContentDescription.Trim();

        var shipmentPayload = await BuildAndOptionallySaveShipmentAsync(
            analysis,
            district,
            senderName,
            senderPhone,
            recipientName,
            recipientPhone,
            recipientEmail,
            streetAddress,
            contentDescription,
            airCargoCode,
            text,
            images.Count,
            audio != null,
            isAdminTest: true,
            saveToDatabase,
            ct);

        return Ok(new
        {
            saved = saveToDatabase,
            shipment = shipmentPayload,
            rawAnalysis = analysis
        });
    }

    // POST: api/shipments/ai/bulk-parse (Public — parses browser-extracted .xlsx/.csv/.docx plain text via Gemini upward-only chain, max 50 items)
    [HttpPost("ai/bulk-parse")]
    [EnableRateLimiting("public-ai-bulk")]
    [RequestSizeLimit(2 * 1024 * 1024)]
    public async Task<IActionResult> ParseBulkWithAi([FromBody] BulkAiParseRequest? request, CancellationToken ct)
    {
        var rawText = request?.Text?.Trim();
        if (string.IsNullOrWhiteSpace(rawText))
            return BadRequest(new { message = "Dosyadan çıkarılan metin boş. Lütfen geçerli bir .xlsx, .csv veya .docx dosyası seçin." });

        if (rawText.Length > MaxBulkTextChars)
            return BadRequest(new { message = $"Dosyadan çıkarılan içerik çok uzun (maks. {MaxBulkTextChars:N0} karakter). Lütfen en fazla {MaxBulkAiShipments} gönderilik daha küçük bir dosya yükleyin." });

        // Katman 1: XSS / HTML / script enjeksiyonunu Gemini öncesinde engelle
        if (InputSecurityGuard.TryDetectUnsafeInput(rawText, out _))
        {
            return UnprocessableEntity(new
            {
                code = "SECURITY_VIOLATION",
                message = InputSecurityGuard.DefaultRejectionMessage
            });
        }

        var safeFileName = string.IsNullOrWhiteSpace(request?.FileName)
            ? "dosya"
            : InputSecurityGuard.ContainsUnsafeMarkupOrScript(request!.FileName)
                ? "dosya"
                : request.FileName!.Trim();
        if (safeFileName.Length > 120)
            safeFileName = safeFileName[..120];

        BulkAiParseResult parsed;
        try
        {
            parsed = await _geminiService.AnalyzeBulkShipmentsTextAsync(rawText, safeFileName, ct);
        }
        catch (Exception ex)
        {
            return StatusCode(502, new
            {
                message = "Velo AI toplu dosya ayrıştırma servisine şu an ulaşılamadı.",
                detail = _env.IsDevelopment() ? ex.Message : null
            });
        }

        var rawItems = (parsed.Shipments ?? new List<AiShipmentAnalysisResult>())
            .Take(MaxBulkAiShipments)
            .ToList();

        if (rawItems.Count == 0)
        {
            return UnprocessableEntity(new
            {
                code = "NO_SHIPMENTS_FOUND",
                message = "Yüklenen dosyada ayrıştırılabilir gönderi satırı bulunamadı. Tabloda gönderici, alıcı, telefon, e-posta, ilçe, adres ve ürün sütunlarının yer aldığından emin olun."
            });
        }

        var turkishCulture = CultureInfo.GetCultureInfo("tr-TR");
        var districts = await _context.Districts.AsNoTracking().ToListAsync(ct);

        var previewItems = new List<object>(rawItems.Count);
        int readyCount = 0;
        int invalidCount = 0;
        int prohibitedCount = 0;
        decimal totalEstimatedFee = 0m;

        for (int idx = 0; idx < rawItems.Count; idx++)
        {
            var item = rawItems[idx];
            var issues = new List<string>();

            var rawSenderName = CleanExtractedText(item.SenderName);
            var rawRecipientName = CleanExtractedText(item.RecipientName);
            var rawStreetAddress = CleanExtractedText(item.StreetAddress);
            var rawContent = CleanExtractedText(item.ContentDescription);
            var rawRecipientEmail = CleanExtractedText(item.RecipientEmail);
            var rawPickupAddress = CleanExtractedText(item.PickupAddress);
            var airCargoCode = CleanAirCargoCode(item.AirCargoDestinationCode);
            var district = MatchDistrict(districts, CleanExtractedText(item.DistrictName), airCargoCode, turkishCulture);

            var hasUnsafeMarkup =
                InputSecurityGuard.ContainsUnsafeMarkupOrScript(rawSenderName) ||
                InputSecurityGuard.ContainsUnsafeMarkupOrScript(rawRecipientName) ||
                InputSecurityGuard.ContainsUnsafeMarkupOrScript(rawStreetAddress) ||
                InputSecurityGuard.ContainsUnsafeMarkupOrScript(rawContent) ||
                InputSecurityGuard.ContainsUnsafeMarkupOrScript(item.SenderPhone) ||
                InputSecurityGuard.ContainsUnsafeMarkupOrScript(item.RecipientPhone) ||
                InputSecurityGuard.ContainsUnsafeMarkupOrScript(rawRecipientEmail) ||
                InputSecurityGuard.ContainsUnsafeMarkupOrScript(rawPickupAddress);

            var (manualProhibited, manualFirearm, manualComplianceMsg) = EvaluateManualContentCompliance(rawContent, item.AiOperationNote);
            var isProhibited = hasUnsafeMarkup || item.IsProhibitedContent == true || manualProhibited;
            var requiresBranchApproval = !isProhibited && (item.RequiresBranchApproval == true || manualFirearm);

            if (hasUnsafeMarkup)
            {
                issues.Add("Güvenlik filtresi: HTML/script ifadesi içeriyor.");
            }
            else if (item.IsProhibitedContent == true || manualProhibited)
            {
                var reason = SanitizeAssistantReply(item.ProhibitedReason);
                issues.Add(!string.IsNullOrWhiteSpace(reason)
                    ? reason
                    : (manualComplianceMsg ?? "Mevzuat gereği taşınması yasaklı içerik."));
            }

            if (!IsValidPersonOrCompanyName(rawSenderName, out var sNameErr))
                issues.Add($"Gönderici: {sNameErr ?? "Eksik veya geçersiz"}");
            if (!TryNormalizeValidTurkishPhone(item.SenderPhone, out var normSenderPhone, out var sPhoneErr))
                issues.Add($"Gönderici tel: {sPhoneErr ?? "Geçersiz TR numarası"}");
            if (!IsValidPersonOrCompanyName(rawRecipientName, out var rNameErr))
                issues.Add($"Alıcı: {rNameErr ?? "Eksik veya geçersiz"}");
            if (!TryNormalizeValidTurkishPhone(item.RecipientPhone, out var normRecipientPhone, out var rPhoneErr))
                issues.Add($"Alıcı tel: {rPhoneErr ?? "Geçersiz TR numarası"}");
            if (!TryNormalizeValidEmail(rawRecipientEmail, out var normRecipientEmail, out var rEmailErr))
                issues.Add($"Alıcı e-posta: {rEmailErr ?? "Geçerli e-posta gerekli (PIN için)"}");
            if (district == null)
                issues.Add("Varış ilçesi / şehir tanınamadı.");
            if (!IsValidStreetAddress(rawStreetAddress, district, out var addrErr))
                issues.Add($"Adres: {addrErr ?? "Açık adres eksik"}");
            if (!IsValidConcreteContent(rawContent, out var contErr))
                issues.Add($"Ürün: {contErr ?? "Somut ürün adı gerekli"}");

            var pkgType = Enum.TryParse<PackageType>(item.PackageType, true, out var parsedPkg) &&
                          Enum.IsDefined(typeof(PackageType), parsedPkg)
                ? parsedPkg
                : PackageType.Box;

            var weightKg = item.WeightKg is > 0 ? Math.Round(item.WeightKg.Value, 2) : 1.0;
            var volumetricWeight = item.VolumetricWeight is > 0 ? Math.Round(item.VolumetricWeight.Value, 2) : Math.Max(0.5, weightKg);

            if (!LogisticsEngine.ValidatePackageSpecs(pkgType, weightKg, volumetricWeight, out var weightErr, out var desiErr, out var specSummary))
            {
                issues.Add(specSummary ?? weightErr ?? desiErr ?? "Paket tipi ve ağırlık/desi limitleri uyumsuz.");
            }

            bool isDoorPickup = !requiresBranchApproval && item.IsDoorPickup == true;
            District? originDistrict = null;
            if (isDoorPickup)
            {
                var rawOriginName = CleanExtractedText(item.OriginDistrictName);
                originDistrict = MatchDistrict(districts, rawOriginName, null, turkishCulture);
                if (originDistrict == null || originDistrict.Id == 19)
                    originDistrict = districts.FirstOrDefault(d => d.Id == 1);
                if (string.IsNullOrWhiteSpace(rawPickupAddress) || rawPickupAddress.Length < 5)
                {
                    // Alım adresi dosyada yoksa güvenli şekilde şube teslimine düşür
                    isDoorPickup = false;
                    originDistrict = null;
                    rawPickupAddress = string.Empty;
                }
            }

            var isValid = !isProhibited && issues.Count == 0 && district != null;
            decimal estimatedFee = 0m;
            if (district != null && !isProhibited &&
                LogisticsEngine.ValidatePackageSpecs(pkgType, weightKg, volumetricWeight, out _, out _, out _))
            {
                estimatedFee = _logisticsEngine.CalculateFee(
                    district,
                    weightKg,
                    volumetricWeight,
                    item.IsFragile ?? false,
                    item.IsExpress ?? false,
                    item.IsColdChain ?? false,
                    airCargoCode,
                    pkgType,
                    isDoorPickup,
                    originDistrict,
                    IsHighSecurityContent(rawContent, item.AiOperationNote, requiresBranchApproval));
            }

            if (isProhibited) prohibitedCount++;
            else if (isValid)
            {
                readyCount++;
                totalEstimatedFee += estimatedFee;
            }
            else invalidCount++;

            previewItems.Add(new
            {
                rowIndex = idx + 1,
                senderName = rawSenderName,
                senderPhone = !string.IsNullOrWhiteSpace(normSenderPhone) ? normSenderPhone : (item.SenderPhone?.Trim() ?? string.Empty),
                recipientName = rawRecipientName,
                recipientPhone = !string.IsNullOrWhiteSpace(normRecipientPhone) ? normRecipientPhone : (item.RecipientPhone?.Trim() ?? string.Empty),
                recipientEmail = !string.IsNullOrWhiteSpace(normRecipientEmail) ? normRecipientEmail : rawRecipientEmail,
                districtId = district?.Id,
                districtName = district?.Name ?? CleanExtractedText(item.DistrictName),
                corridor = district?.Corridor.ToString(),
                airCargoDestinationCode = airCargoCode,
                streetAddress = rawStreetAddress,
                contentDescription = rawContent,
                packageType = pkgType.ToString(),
                weightKg,
                volumetricWeight,
                isFragile = item.IsFragile ?? false,
                isExpress = item.IsExpress ?? false,
                isColdChain = item.IsColdChain ?? false,
                isDoorPickup,
                originDistrictId = originDistrict?.Id,
                originDistrictName = originDistrict?.Name,
                pickupAddress = isDoorPickup ? rawPickupAddress : null,
                aiCustomerWarning = string.IsNullOrWhiteSpace(item.AiCustomerWarning) ? null : item.AiCustomerWarning.Trim(),
                aiOperationNote = string.IsNullOrWhiteSpace(item.AiOperationNote) ? null : item.AiOperationNote.Trim(),
                requiresBranchApproval,
                estimatedFee,
                isValid,
                isProhibited,
                issues
            });
        }

        return Ok(new
        {
            fileName = safeFileName,
            summary = string.IsNullOrWhiteSpace(parsed.Summary)
                ? $"{rawItems.Count} gönderi satırı ayrıştırıldı ({readyCount} hazır)."
                : parsed.Summary.Trim(),
            totalDetectedCount = parsed.TotalDetectedCount ?? rawItems.Count,
            truncatedToLimit = parsed.TruncatedToLimit,
            maxLimit = MaxBulkAiShipments,
            readyCount,
            invalidCount,
            prohibitedCount,
            totalEstimatedFee = Math.Round(totalEstimatedFee, 2),
            items = previewItems
        });
    }

    // POST: api/shipments/ai/bulk-confirm (Public — creates confirmed preview items from VeloAI file upload, max 50 items)
    [HttpPost("ai/bulk-confirm")]
    [EnableRateLimiting("public-ai-bulk")]
    [RequestSizeLimit(2 * 1024 * 1024)]
    public async Task<IActionResult> ConfirmBulkWithAi([FromBody] BulkAiConfirmRequest? request, CancellationToken ct)
    {
        if (request?.Items == null || request.Items.Count == 0)
            return BadRequest(new { message = "Oluşturulacak en az bir gönderi seçilmelidir." });

        if (request.Items.Count > MaxBulkAiShipments)
            return BadRequest(new { message = $"Tek seferde en fazla {MaxBulkAiShipments} adet toplu gönderi oluşturulabilir." });

        var turkishCulture = CultureInfo.GetCultureInfo("tr-TR");
        var districts = await _context.Districts.AsNoTracking().ToListAsync(ct);
        var clientIp = GetClientIpAddress();
        var safeFileName = string.IsNullOrWhiteSpace(request.FileName) || InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.FileName)
            ? "belge"
            : request.FileName.Trim();
        if (safeFileName.Length > 120)
            safeFileName = safeFileName[..120];

        var batchCodes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var createdOrders = new List<(ShipmentOrder Order, District District)>();
        var failedItems = new List<object>();

        for (int idx = 0; idx < request.Items.Count; idx++)
        {
            var item = request.Items[idx];
            var rowNumber = idx + 1;

            if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(item.SenderName) ||
                InputSecurityGuard.ContainsUnsafeMarkupOrScript(item.SenderPhone) ||
                InputSecurityGuard.ContainsUnsafeMarkupOrScript(item.RecipientName) ||
                InputSecurityGuard.ContainsUnsafeMarkupOrScript(item.RecipientPhone) ||
                InputSecurityGuard.ContainsUnsafeMarkupOrScript(item.RecipientEmail) ||
                InputSecurityGuard.ContainsUnsafeMarkupOrScript(item.StreetAddress) ||
                InputSecurityGuard.ContainsUnsafeMarkupOrScript(item.ContentDescription) ||
                InputSecurityGuard.ContainsUnsafeMarkupOrScript(item.PickupAddress) ||
                InputSecurityGuard.ContainsUnsafeMarkupOrScript(item.CustomerNote))
            {
                failedItems.Add(new { rowIndex = rowNumber, recipientName = item.RecipientName, reason = InputSecurityGuard.DefaultRejectionMessage });
                continue;
            }

            var trimmedContent = (item.ContentDescription ?? string.Empty).Trim();
            var (isProhibited, isRegulatedFirearm, complianceMessage) = EvaluateManualContentCompliance(trimmedContent, item.CustomerNote ?? item.AiOperationNote);
            if (isProhibited)
            {
                failedItems.Add(new { rowIndex = rowNumber, recipientName = item.RecipientName, reason = complianceMessage ?? "Mevzuat gereği taşınması yasaklı içerik." });
                continue;
            }

            var airCargoCode = CleanAirCargoCode(item.AirCargoDestinationCode);
            District? district = null;
            if (airCargoCode != null)
                district = districts.FirstOrDefault(d => d.Id == 19);
            else if (item.DistrictId is > 0)
                district = districts.FirstOrDefault(d => d.Id == item.DistrictId.Value);
            district ??= MatchDistrict(districts, CleanExtractedText(item.DistrictName), airCargoCode, turkishCulture);

            if (district == null)
            {
                failedItems.Add(new { rowIndex = rowNumber, recipientName = item.RecipientName, reason = "Geçerli İzmir ilçesi veya hava kargo varışı bulunamadı." });
                continue;
            }

            if (!IsValidPersonOrCompanyName(item.SenderName ?? string.Empty, out var sNameErr))
            {
                failedItems.Add(new { rowIndex = rowNumber, recipientName = item.RecipientName, reason = $"Gönderici: {sNameErr ?? "Geçersiz"}" });
                continue;
            }
            if (!TryNormalizeValidTurkishPhone(item.SenderPhone, out var senderPhone, out var sPhoneErr))
            {
                failedItems.Add(new { rowIndex = rowNumber, recipientName = item.RecipientName, reason = $"Gönderici tel: {sPhoneErr ?? "Geçersiz"}" });
                continue;
            }
            if (!IsValidPersonOrCompanyName(item.RecipientName ?? string.Empty, out var rNameErr))
            {
                failedItems.Add(new { rowIndex = rowNumber, recipientName = item.RecipientName, reason = $"Alıcı: {rNameErr ?? "Geçersiz"}" });
                continue;
            }
            if (!TryNormalizeValidTurkishPhone(item.RecipientPhone, out var recipientPhone, out var rPhoneErr))
            {
                failedItems.Add(new { rowIndex = rowNumber, recipientName = item.RecipientName, reason = $"Alıcı tel: {rPhoneErr ?? "Geçersiz"}" });
                continue;
            }
            if (!TryNormalizeValidEmail(item.RecipientEmail, out var recipientEmail, out var rEmailErr))
            {
                failedItems.Add(new { rowIndex = rowNumber, recipientName = item.RecipientName, reason = $"Alıcı e-posta: {rEmailErr ?? "Geçersiz"}" });
                continue;
            }
            if (!IsValidStreetAddress(item.StreetAddress ?? string.Empty, district, out var addrErr))
            {
                failedItems.Add(new { rowIndex = rowNumber, recipientName = item.RecipientName, reason = $"Adres: {addrErr ?? "Geçersiz"}" });
                continue;
            }
            if (!IsValidConcreteContent(trimmedContent, out var contErr))
            {
                failedItems.Add(new { rowIndex = rowNumber, recipientName = item.RecipientName, reason = $"Ürün: {contErr ?? "Geçersiz"}" });
                continue;
            }

            var pkgType = Enum.TryParse<PackageType>(item.PackageType, true, out var parsedPkg) &&
                          Enum.IsDefined(typeof(PackageType), parsedPkg)
                ? parsedPkg
                : PackageType.Box;
            var weightKg = Math.Round(item.WeightKg, 2);
            var volumetricWeight = Math.Round(item.VolumetricWeight > 0 ? item.VolumetricWeight : Math.Max(0.5, weightKg), 2);
            if (!LogisticsEngine.ValidatePackageSpecs(pkgType, weightKg, volumetricWeight, out var weightErr, out var desiErr, out var specSummary))
            {
                failedItems.Add(new { rowIndex = rowNumber, recipientName = item.RecipientName, reason = specSummary ?? weightErr ?? desiErr ?? "Paket ölçü/ağırlık limiti aşıldı." });
                continue;
            }

            var requiresBranchApproval = item.RequiresBranchApproval || isRegulatedFirearm;
            bool isDoorPickup = !requiresBranchApproval && item.IsDoorPickup;
            District? originDistrict = null;
            string? pickupAddress = null;
            if (isDoorPickup)
            {
                if (item.OriginDistrictId is > 0 and not 19)
                    originDistrict = districts.FirstOrDefault(d => d.Id == item.OriginDistrictId.Value);
                originDistrict ??= MatchDistrict(districts, CleanExtractedText(item.OriginDistrictName), null, turkishCulture);
                if (originDistrict == null || originDistrict.Id == 19)
                    originDistrict = districts.FirstOrDefault(d => d.Id == 1);
                pickupAddress = string.IsNullOrWhiteSpace(item.PickupAddress) ? null : item.PickupAddress.Trim();
                if (string.IsNullOrWhiteSpace(pickupAddress) || pickupAddress.Length < 5)
                {
                    isDoorPickup = false;
                    originDistrict = null;
                    pickupAddress = null;
                }
            }

            string trackingCode;
            do
            {
                trackingCode = _logisticsEngine.GenerateTrackingCode();
            } while (!batchCodes.Add(trackingCode) || await _context.Shipments.AnyAsync(s => s.TrackingCode == trackingCode, ct));

            var fee = _logisticsEngine.CalculateFee(
                district,
                weightKg,
                volumetricWeight,
                item.IsFragile,
                item.IsExpress,
                item.IsColdChain,
                airCargoCode,
                pkgType,
                isDoorPickup,
                originDistrict,
                IsHighSecurityContent(trimmedContent, item.AiOperationNote, requiresBranchApproval));

            var estimatedDelivery = _logisticsEngine.CalculateEstimatedDelivery(
                district,
                item.IsExpress,
                pkgType,
                weightKg,
                volumetricWeight,
                item.IsColdChain,
                airCargoCode,
                isDoorPickup,
                originDistrict);

            var initialStatus = requiresBranchApproval ? ShipmentStatus.PendingApproval : ShipmentStatus.Received;
            var customerWarning = requiresBranchApproval
                ? "6136 / 2521 sayılı Kanun kapsamındaki ruhsatlı ateşli silahlar yalnızca fiziki ruhsat ve şube ön kontrolü sonrasında kabul edilir. Teslimat PIN kodu gönderiniz dağıtıma çıktığında yalnızca alıcının e-posta adresine gönderilir (hava kargo gönderilerinde PIN kullanılmaz)."
                : (!string.IsNullOrWhiteSpace(item.AiCustomerWarning)
                    ? item.AiCustomerWarning.Trim()
                    : BuildCustomerWarningForManual(item.IsFragile, item.IsColdChain, trimmedContent));

            var opNote = !string.IsNullOrWhiteSpace(item.AiOperationNote)
                ? item.AiOperationNote.Trim()
                : BuildManualOperationNote(item.CustomerNote, item.IsFragile, item.IsExpress, item.IsColdChain, airCargoCode);
            if (requiresBranchApproval)
            {
                opNote = $"Şube Ön Kontrolü (6136/2521): Fiziki inceleme ve ruhsat teyidi sonrası onaylanır. {opNote}".Trim();
            }
            if (isDoorPickup && originDistrict != null && !string.IsNullOrWhiteSpace(pickupAddress))
            {
                var pickupPrefix = $"ADRESTEN ALIM ({originDistrict.Name}): {pickupAddress}";
                opNote = string.IsNullOrWhiteSpace(opNote) ? pickupPrefix : $"{pickupPrefix} · {opNote}";
            }

            var pickupEventNote = isDoorPickup && originDistrict != null
                ? $" Adresten alım ({originDistrict.Name}) için kurye planlandı."
                : " Paketinizi takip kodu veya barkod ile Konak Merkez Şubesine teslim ettiğinizde dağıtım havuzuna alınır.";

            var order = new ShipmentOrder
            {
                TrackingCode = trackingCode,
                DeliveryPin = "----",
                SenderName = NormalizeWhitespace(item.SenderName!),
                SenderPhone = senderPhone,
                RecipientName = NormalizeWhitespace(item.RecipientName!),
                RecipientPhone = recipientPhone,
                RecipientEmail = recipientEmail,
                StreetAddress = item.StreetAddress!.Trim(),
                ContentDescription = trimmedContent,
                PackageType = pkgType,
                WeightKg = weightKg,
                VolumetricWeight = volumetricWeight,
                IsFragile = item.IsFragile,
                IsExpress = item.IsExpress,
                IsColdChain = item.IsColdChain,
                AirCargoDestinationCode = airCargoCode,
                IsDoorPickup = isDoorPickup,
                OriginDistrictId = originDistrict?.Id,
                PickupAddress = pickupAddress,
                IsPickedUp = false,
                Fee = fee,
                Status = initialStatus,
                EstimatedDeliveryAt = estimatedDelivery,
                RawAiInput = $"[Velo AI Toplu Dosya: {safeFileName}]",
                AiCustomerWarning = customerWarning,
                AiOperationNote = opNote,
                SubmissionSource = requiresBranchApproval ? "AiBranchApproval" : "AI",
                RequesterIp = clientIp,
                DistrictId = district.Id,
                Events = new List<ShipmentEvent>
                {
                    new()
                    {
                        Status = initialStatus,
                        Description = requiresBranchApproval
                            ? $"Toplu dosya ({safeFileName}) ile 6136/2521 şube ön kontrol kaydı oluşturuldu ({district.Name})."
                            : (airCargoCode == null
                                ? $"Toplu dosya ({safeFileName}) ile ön kayıt oluşturuldu ({district.Name} / {LogisticsEngine.GetCorridorLabel(district.Corridor)} Koridoru).{pickupEventNote}"
                                : $"Toplu dosya ({safeFileName}) ile şehir dışı hava kargo ön kaydı oluşturuldu (İzmir → {GetAirCargoCityLabel(airCargoCode)}).{pickupEventNote}")
                    }
                }
            };

            _context.Shipments.Add(order);
            createdOrders.Add((order, district));
        }

        if (createdOrders.Count > 0)
        {
            await _context.SaveChangesAsync(ct);

            // "Kargoya Verildi" e-postası online toplu ön kayıt anında gönderilmez;
            // yalnızca paket şube bankosunda teslim alındığında (branch-intake) veya kapıdan alındığında (confirm-pickup) iletilir.
        }

        var createdPayload = createdOrders.Select(x => new
        {
            x.Order.Id,
            x.Order.TrackingCode,
            x.Order.SenderName,
            x.Order.SenderPhone,
            x.Order.RecipientName,
            x.Order.RecipientPhone,
            x.Order.RecipientEmail,
            DistrictId = x.District.Id,
            District = x.District.Name,
            Corridor = x.District.Corridor.ToString(),
            x.Order.StreetAddress,
            x.Order.ContentDescription,
            PackageType = x.Order.PackageType.ToString(),
            x.Order.WeightKg,
            x.Order.VolumetricWeight,
            x.Order.IsFragile,
            x.Order.IsExpress,
            x.Order.IsColdChain,
            x.Order.AirCargoDestinationCode,
            x.Order.IsDoorPickup,
            x.Order.OriginDistrictId,
            x.Order.PickupAddress,
            x.Order.Fee,
            Status = x.Order.Status.ToString(),
            x.Order.SubmissionSource,
            RequiresBranchApproval = x.Order.SubmissionSource == "AiBranchApproval",
            RequiresAdminApproval = x.Order.Status == ShipmentStatus.PendingApproval,
            x.Order.EstimatedDeliveryAt,
            x.Order.AiCustomerWarning
        }).ToList();

        return Ok(new
        {
            totalRequested = request.Items.Count,
            createdCount = createdPayload.Count,
            failedCount = failedItems.Count,
            totalFee = Math.Round(createdOrders.Sum(x => x.Order.Fee), 2),
            created = createdPayload,
            failed = failedItems
        });
    }

    private async Task<(string? Text, List<MediaAttachment> Images, MediaAttachment? Audio, bool SaveToDatabase, string? Error)> ReadAiSubmissionAsync(CancellationToken ct)
    {
        string? text = null;
        var images = new List<MediaAttachment>();
        MediaAttachment? audio = null;
        var saveToDatabase = true;

        if (Request.Query.TryGetValue("save", out var saveQuery) && bool.TryParse(saveQuery.ToString(), out var parsedQuerySave))
            saveToDatabase = parsedQuerySave;

        if (Request.HasFormContentType)
        {
            var form = await Request.ReadFormAsync(ct);
            text = form["text"].ToString().Trim();

            if (form.TryGetValue("saveToDatabase", out var saveVal) && bool.TryParse(saveVal.ToString(), out var parsedFormSave))
                saveToDatabase = parsedFormSave;

            var imageFiles = form.Files
                .Where(f => string.Equals(f.Name, "images", StringComparison.OrdinalIgnoreCase) ||
                            string.Equals(f.Name, "image", StringComparison.OrdinalIgnoreCase))
                .ToList();

            if (imageFiles.Count > MaxImageCount)
                return (null, images, null, saveToDatabase, $"Tek gönderide en fazla {MaxImageCount} görsel yükleyebilirsiniz.");

            foreach (var file in imageFiles)
            {
                if (file.Length == 0)
                    return (null, images, null, saveToDatabase, "Boş görsel dosyası yüklenemez.");

                if (file.Length > MaxImageBytes)
                    return (null, images, null, saveToDatabase, $"'{file.FileName}' dosyası çok büyük. Görsel başına sınır 8 MB.");

                var mime = GeminiService.NormalizeImageMimeType(file.ContentType, file.FileName);
                if (mime == null)
                    return (null, images, null, saveToDatabase, $"Desteklenmeyen görsel biçimi: '{file.FileName}'. JPG, PNG, WEBP, GIF veya HEIC yükleyin.");

                images.Add(new MediaAttachment(await ReadFileBytesAsync(file, ct), mime, file.FileName));
            }

            var audioFile = form.Files.GetFile("audio");
            if (audioFile != null)
            {
                var (audioAttachment, audioError) = await ReadAudioFileAsync(audioFile, ct);
                if (audioError != null)
                    return (null, images, null, saveToDatabase, audioError);

                audio = audioAttachment;
            }
        }
        else
        {
            try
            {
                var request = await JsonSerializer.DeserializeAsync<AiShipmentRequest>(Request.Body, RequestJsonOptions, ct);
                text = request?.Text?.Trim();
            }
            catch (JsonException)
            {
                return (null, images, null, saveToDatabase, "Geçersiz JSON istek gövdesi.");
            }
        }

        if (string.IsNullOrWhiteSpace(text) && images.Count == 0 && audio == null)
            return (null, images, null, saveToDatabase, "Lütfen gönderi bilgilerini yazın, görsel ekleyin veya ses kaydı gönderin.");

        return (text, images, audio, saveToDatabase, null);
    }

    private async Task<object> BuildAndOptionallySaveShipmentAsync(
        AiShipmentAnalysisResult analysis,
        District district,
        string senderName,
        string? senderPhone,
        string recipientName,
        string? recipientPhone,
        string? recipientEmail,
        string streetAddress,
        string contentDescription,
        string? airCargoCode,
        string? rawText,
        int imageCount,
        bool hasAudio,
        bool isAdminTest,
        bool saveToDatabase,
        CancellationToken ct)
    {
        var packageType = Enum.TryParse<PackageType>(analysis.PackageType, true, out var parsedType)
            ? parsedType
            : PackageType.Box;

        var weightKg = analysis.WeightKg is > 0 ? Math.Round(Math.Clamp(analysis.WeightKg.Value, 0.1, 3500.0), 2) : 1.0;
        var volumetricWeight = analysis.VolumetricWeight is > 0 ? Math.Round(Math.Clamp(analysis.VolumetricWeight.Value, 0.1, 5000.0), 2) : 1.0;

        if (!LogisticsEngine.ValidatePackageSpecs(packageType, weightKg, volumetricWeight, out _, out _, out _))
        {
            if (packageType == PackageType.Envelope && weightKg <= 100.0 && volumetricWeight <= 300.0)
                packageType = PackageType.Box;
            else
                packageType = PackageType.Pallet;
        }
        var isFragile = analysis.IsFragile ?? false;
        var isExpress = analysis.IsExpress ?? false;
        var isColdChain = analysis.IsColdChain ?? false;

        string trackingCode;
        if (saveToDatabase)
        {
            do
            {
                trackingCode = _logisticsEngine.GenerateTrackingCode();
            } while (await _context.Shipments.AnyAsync(s => s.TrackingCode == trackingCode, ct));
        }
        else
        {
            trackingCode = "VL-ONIZL";
        }

        var requiresBranchApproval = !isAdminTest && analysis.RequiresBranchApproval == true;
        bool isDoorPickup = !requiresBranchApproval && analysis.IsDoorPickup == true;
        District? originDistrict = null;
        string? pickupAddress = null;
        if (isDoorPickup)
        {
            var allDistricts = await _context.Districts.ToListAsync(ct);
            var rawOriginName = CleanExtractedText(analysis.OriginDistrictName);
            originDistrict = MatchDistrict(allDistricts, rawOriginName, null, CultureInfo.GetCultureInfo("tr-TR"));
            if (originDistrict == null || originDistrict.Id == 19)
            {
                originDistrict = allDistricts.FirstOrDefault(d => d.Id == 1);
            }
            var rawPickupAddr = CleanExtractedText(analysis.PickupAddress);
            pickupAddress = string.IsNullOrWhiteSpace(rawPickupAddr) ? null : rawPickupAddr;
            isDoorPickup = originDistrict != null;
        }

        var fee = _logisticsEngine.CalculateFee(
            district,
            weightKg,
            volumetricWeight,
            isFragile,
            isExpress,
            isColdChain,
            airCargoCode,
            packageType,
            isDoorPickup,
            originDistrict,
            IsHighSecurityContent(contentDescription, analysis.AiOperationNote, requiresBranchApproval));

        var sourceParts = new List<string>();
        if (isAdminTest) sourceParts.Add("[Admin Test]");
        if (requiresBranchApproval) sourceParts.Add("[Şube / Mevzuat Ön Kontrolü]");
        if (imageCount > 0) sourceParts.Add($"[{imageCount} görsel]");
        if (hasAudio) sourceParts.Add("[Ses kaydı]");
        if (!string.IsNullOrWhiteSpace(rawText)) sourceParts.Add(rawText);
        if (!string.IsNullOrWhiteSpace(analysis.TranscribedSummary)) sourceParts.Add($"AI Özeti: {analysis.TranscribedSummary.Trim()}");

        string? customerWarning = string.IsNullOrWhiteSpace(analysis.AiCustomerWarning)
            ? null
            : analysis.AiCustomerWarning.Trim();

        if (requiresBranchApproval)
        {
            const string defaultBranchWarning =
                "6136 / 2521 sayılı mevzuat gereği ruhsata tabi silah gönderileri kapıdan kurye ile alınamamaktadır. Kimlik aslınız, geçerli taşıma/bulundurma ruhsatınız (veya yivsiz tüfek ruhsatnamesi / fatura / nakil belgesi aslı) ile birlikte silahı boş ve mühimmatsız olarak yalnızca Velo35 şubesine fiziki kontrol için teslim etmenizi rica ederiz. Ön kayıt takip kodunuz oluşturulmuştur; teslimat PIN kodu gönderiniz dağıtıma çıktığında yalnızca alıcının e-posta adresine gönderilecektir (hava kargo gönderilerinde PIN kullanılmaz).";

            if (string.IsNullOrWhiteSpace(customerWarning))
            {
                customerWarning = defaultBranchWarning;
            }
            else if (!customerWarning.Contains("PIN", StringComparison.OrdinalIgnoreCase))
            {
                customerWarning = $"{customerWarning} Teslimat PIN kodu gönderiniz dağıtıma çıktığında yalnızca alıcının e-posta adresine gönderilecektir.";
            }
        }

        var operationNote = string.IsNullOrWhiteSpace(analysis.AiOperationNote)
            ? (isAdminTest ? "Admin test modu ile oluşturuldu." : null)
            : analysis.AiOperationNote.Trim();

        if (requiresBranchApproval)
        {
            const string defaultBranchOpNote =
                "Şube Ön Kontrolü (6136/2521): Bu gönderi yalnızca şubeden kabul edilir. Kimlik, ruhsat/nakil belgesi aslı ve fiziki kontrol tamamlandıktan sonra onaylanmalıdır.";
            if (string.IsNullOrWhiteSpace(operationNote))
                operationNote = defaultBranchOpNote;
            else if (!operationNote.Contains("6136", StringComparison.OrdinalIgnoreCase) && !operationNote.Contains("ŞUBE", StringComparison.OrdinalIgnoreCase))
                operationNote = $"{defaultBranchOpNote} Not: {operationNote}";
        }

        var initialStatus = requiresBranchApproval ? ShipmentStatus.PendingApproval : ShipmentStatus.Received;
        // Seçenek B: Teslimat PIN kodu güvenlik gereği kargo dağıtıma çıktığı anda üretilir; kabul aşamasında yalnızca takip bilgisi gönderilir
        var deliveryPin = (isAdminTest && !saveToDatabase) ? "0000" : "----";

        var pickupEventNote = isDoorPickup && originDistrict != null
            ? $" Adresten alım ({originDistrict.Name}) için kurye planlandı."
            : " Paketinizi takip kodu veya barkod ile Konak Merkez Şubesine teslim ettiğinizde dağıtım havuzuna alınır.";
        var initialEventDescription = requiresBranchApproval
            ? "Mevzuat ve ruhsat ön kontrolü için ön kayıt oluşturuldu. Gönderi yalnızca kimlik ve ruhsat belgeleri ile Velo35 şubesinden fiziki kontrol sonrası kabul edilir; teslimat PIN kodu dağıtıma çıkıldığında oluşturulacaktır."
            : (airCargoCode == null
                ? $"Ön kayıt oluşturuldu ({district.Name} / {LogisticsEngine.GetCorridorLabel(district.Corridor)} Koridoru).{pickupEventNote}"
                : $"Şehir dışı hava kargo ön kaydı oluşturuldu (İzmir → {GetAirCargoCityLabel(airCargoCode)}).{pickupEventNote}");

        var shipment = new ShipmentOrder
        {
            TrackingCode = trackingCode,
            DeliveryPin = deliveryPin,
            SenderName = senderName,
            SenderPhone = senderPhone,
            RecipientName = recipientName,
            RecipientPhone = recipientPhone,
            RecipientEmail = recipientEmail,
            StreetAddress = streetAddress,
            ContentDescription = contentDescription,
            PackageType = packageType,
            WeightKg = weightKg,
            VolumetricWeight = volumetricWeight,
            IsFragile = isFragile,
            IsExpress = isExpress,
            IsColdChain = isColdChain,
            AirCargoDestinationCode = airCargoCode,
            IsDoorPickup = isDoorPickup,
            OriginDistrictId = originDistrict?.Id,
            PickupAddress = pickupAddress,
            // Online müşteri kayıtları fiziksel kabul (kapıdan alım veya şube barkod okutma) tamamlanana kadar havuza girmez
            IsPickedUp = false,
            Fee = fee,
            Status = initialStatus,
            EstimatedDeliveryAt = _logisticsEngine.CalculateEstimatedDelivery(
                district,
                isExpress,
                packageType,
                weightKg,
                volumetricWeight,
                isColdChain,
                airCargoCode,
                isDoorPickup,
                originDistrict),
            RawAiInput = string.Join(" ", sourceParts),
            AiCustomerWarning = customerWarning,
            AiOperationNote = operationNote,
            SubmissionSource = isAdminTest ? "AdminTest" : (requiresBranchApproval ? "AiBranchApproval" : "AI"),
            DistrictId = district.Id,
            Events = new List<ShipmentEvent>
            {
                new()
                {
                    Status = initialStatus,
                    Description = initialEventDescription
                }
            }
        };

        var createdEmailSent = false;
        string? createdEmailError = null;
        if (saveToDatabase)
        {
            _context.Shipments.Add(shipment);
            await _context.SaveChangesAsync(ct);

            // "Kargoya Verildi" e-postası online ön kayıt anında gönderilmez;
            // yalnızca paket şube bankosunda teslim alındığında (branch-intake) veya kapıdan alındığında (confirm-pickup) iletilir.
        }

        return new
        {
            shipment.Id,
            shipment.TrackingCode,
            // Güvenlik: Teslimat PIN kodu yalnızca kargo dağıtıma çıktığında alıcıya e-posta ile iletilir
            DeliveryPin = isAdminTest ? shipment.DeliveryPin : (string?)null,
            CreatedEmailSent = createdEmailSent,
            PinEmailSent = false,
            PinEmailError = isAdminTest ? createdEmailError : null,
            shipment.PinEmailSentAt,
            RequiresBranchApproval = requiresBranchApproval,
            RequiresAdminApproval = requiresBranchApproval,
            shipment.SenderName,
            shipment.SenderPhone,
            shipment.RecipientName,
            shipment.RecipientPhone,
            shipment.RecipientEmail,
            DistrictId = district.Id,
            District = district.Name,
            Corridor = district.Corridor.ToString(),
            shipment.StreetAddress,
            shipment.ContentDescription,
            PackageType = shipment.PackageType.ToString(),
            shipment.WeightKg,
            shipment.VolumetricWeight,
            shipment.IsFragile,
            shipment.IsExpress,
            shipment.IsColdChain,
            shipment.AirCargoDestinationCode,
            shipment.IsDoorPickup,
            shipment.OriginDistrictId,
            OriginDistrict = originDistrict?.Name,
            shipment.PickupAddress,
            shipment.Fee,
            Status = shipment.Status.ToString(),
            shipment.SubmissionSource,
            shipment.EstimatedDeliveryAt,
            shipment.AiCustomerWarning,
            shipment.AiOperationNote,
            TranscribedSummary = string.IsNullOrWhiteSpace(analysis.TranscribedSummary) ? null : analysis.TranscribedSummary.Trim()
        };
    }

    // POST: api/shipments/quote (Public — instant price quote, zero DB writes)
    [HttpPost("quote")]
    [EnableRateLimiting("public-quote")]
    public async Task<IActionResult> CalculateQuote([FromBody] PriceQuoteRequest request, CancellationToken ct)
    {
        var airCargoCode = CleanAirCargoCode(request.AirCargoDestinationCode);
        District? district = null;

        if (airCargoCode != null)
        {
            district = await _context.Districts.FirstOrDefaultAsync(d => d.Id == 19, ct);
        }
        else if (request.DistrictId.HasValue)
        {
            district = await _context.Districts.FirstOrDefaultAsync(d => d.Id == request.DistrictId.Value, ct);
        }

        if (district == null)
            return BadRequest(new { message = "Lütfen geçerli bir İzmir ilçesi veya şehir dışı hava kargo hedefi seçin." });

        var packageType = Enum.TryParse<PackageType>(request.PackageType, true, out var parsedPkg)
            ? parsedPkg
            : PackageType.Box;

        var pkgLimits = LogisticsEngine.GetPackageLimits(packageType);

        if (double.IsNaN(request.WeightKg) || double.IsInfinity(request.WeightKg) || request.WeightKg < pkgLimits.MinWeightKg)
            return BadRequest(new { message = $"Ağırlık en az {pkgLimits.MinWeightKg:0.#} kg olmalıdır." });

        var weightKg = Math.Round(request.WeightKg, 2);

        double volumetricWeight;
        bool calculatedFromDimensions = false;
        if (request.LengthCm is > 0 && request.WidthCm is > 0 && request.HeightCm is > 0)
        {
            var dimError = LogisticsEngine.ValidatePackageDimensions(packageType, request.LengthCm.Value, request.WidthCm.Value, request.HeightCm.Value);
            if (dimError != null)
                return BadRequest(new { message = dimError });

            volumetricWeight = Math.Max(0.5, Math.Round((request.LengthCm.Value * request.WidthCm.Value * request.HeightCm.Value) / 3000.0, 2));
            calculatedFromDimensions = true;
        }
        else if (request.VolumetricWeight is > 0)
        {
            if (double.IsNaN(request.VolumetricWeight.Value) || double.IsInfinity(request.VolumetricWeight.Value))
                return BadRequest(new { message = $"Desi en az {pkgLimits.MinDesi:0.#} olmalıdır." });

            volumetricWeight = Math.Round(request.VolumetricWeight.Value, 2);
        }
        else
        {
            volumetricWeight = Math.Max(0.5, weightKg);
        }

        if (!LogisticsEngine.ValidatePackageSpecs(packageType, weightKg, volumetricWeight, out _, out _, out var specError))
            return BadRequest(new { message = specError });

        District? originDistrict = null;
        bool isDoorPickup = request.IsDoorPickup;
        if (isDoorPickup)
        {
            var originId = request.OriginDistrictId is > 0 and not 19 ? request.OriginDistrictId.Value : 1;
            originDistrict = await _context.Districts.FirstOrDefaultAsync(d => d.Id == originId && d.Id != 19, ct)
                ?? await _context.Districts.FirstOrDefaultAsync(d => d.Id == 1, ct);
            isDoorPickup = originDistrict != null;
        }

        var breakdown = _logisticsEngine.CalculateFeeBreakdown(
            district,
            weightKg,
            volumetricWeight,
            request.IsFragile,
            request.IsExpress,
            request.IsColdChain,
            airCargoCode,
            packageType,
            isDoorPickup,
            originDistrict);

        var deliveryEstimate = _logisticsEngine.CalculateDeliveryEstimate(
            district,
            request.IsExpress,
            packageType,
            weightKg,
            volumetricWeight,
            request.IsColdChain,
            airCargoCode,
            isDoorPickup,
            originDistrict);
        var recommendedVehicle = breakdown.VehicleType;
        var isAirCargo = airCargoCode != null;
        var vehicleLabel = LogisticsEngine.GetVehicleTypeLabel(recommendedVehicle);
        var recommendedVehicleLabel = isAirCargo
            ? $"Hava Kargo + {vehicleLabel}"
            : vehicleLabel;

        return Ok(new
        {
            DistrictId = district.Id,
            District = district.Name,
            Corridor = district.Corridor.ToString(),
            CorridorLabel = LogisticsEngine.GetCorridorLabel(district.Corridor),
            district.DistanceFromKonakKm,
            EffectiveDistanceKm = breakdown.EffectiveDistanceKm,
            IsDoorPickup = breakdown.IsDoorPickup,
            OriginDistrictId = originDistrict?.Id,
            OriginDistrict = originDistrict?.Name,
            AirCargoDestinationCode = airCargoCode,
            IsAirCargo = isAirCargo,
            PackageType = packageType.ToString(),
            WeightKg = weightKg,
            VolumetricWeight = volumetricWeight,
            CalculatedFromDimensions = calculatedFromDimensions,
            BillableWeight = breakdown.BillableWeight,
            request.IsFragile,
            request.IsExpress,
            request.IsColdChain,
            RecommendedVehicleType = recommendedVehicle.ToString(),
            RecommendedVehicleLabel = recommendedVehicleLabel,
            EstimatedDeliveryAt = deliveryEstimate.EstimatedDeliveryUtc,
            EstimatedDurationHours = deliveryEstimate.EstimatedDurationHours,
            EstimatedDurationLabel = deliveryEstimate.EstimatedDurationLabel,
            DispatchNote = deliveryEstimate.DispatchNote,
            TotalFee = breakdown.TotalFee,
            Breakdown = new
            {
                VehicleType = recommendedVehicle.ToString(),
                VehicleLabel = vehicleLabel,
                breakdown.IsEnvelopeTariff,
                breakdown.IsTieredDistance,
                breakdown.BaseFee,
                breakdown.EffectiveDistanceKm,
                breakdown.DistanceRatePerKm,
                breakdown.DistanceFee,
                breakdown.IsDoorPickup,
                breakdown.OriginDistrictName,
                breakdown.PickupFee,
                breakdown.VolumeFee,
                breakdown.BillableWeight,
                breakdown.FragileFee,
                breakdown.ColdChainFee,
                breakdown.AirCargoZoneLabel,
                breakdown.AirCargoFee,
                breakdown.ExpressExtraFee,
                breakdown.DieselReferencePrice,
                breakdown.FuelSurchargeRate,
                breakdown.FuelSurchargeFee,
                breakdown.TotalFee
            }
        });
    }

    // POST: api/shipments/manual (Public — anti-spam guarded, awaits Admin approval before dispatch)
    [HttpPost("manual")]
    [EnableRateLimiting("public-manual")]
    public async Task<IActionResult> CreateManualPublic([FromBody] ManualShipmentRequest request, CancellationToken ct)
    {
        // Layer 1: Honeypot trap — silent bots fill hidden "website" field
        if (!string.IsNullOrWhiteSpace(request.Website))
            return BadRequest(new { message = "Geçersiz form gönderimi tespit edildi." });

        // Layer 1B: XSS / HTML / script enjeksiyonu denetimi (hiçbir alan veritabanına yazılmadan önce)
        var manualSecurityErrors = CollectManualXssErrors(request);
        if (manualSecurityErrors.Count > 0)
        {
            return UnprocessableEntity(new
            {
                code = "SECURITY_VIOLATION",
                message = InputSecurityGuard.DefaultRejectionMessage,
                fieldErrors = manualSecurityErrors
            });
        }

        // Layer 2: Minimum human fill duration check (client elapsed ms — immune to clock skew)
        if (request.FillDurationMs.HasValue && request.FillDurationMs.Value < MinManualFormFillMs)
            return StatusCode(StatusCodes.Status429TooManyRequests, new
            {
                message = "Form çok hızlı gönderildi. Lütfen bilgilerinizi kontrol edip tekrar deneyin."
            });

        // Layer 3: Auto-purge expired (>48h) unapproved requests so SQLite never bloats
        await PurgeExpiredPendingAsync(ct);

        var (validationErrors, district, senderPhone, recipientPhone, recipientEmail, airCargoCode, packageType, weightKg, volumetricWeight) =
            await ValidateManualShipmentAsync(request, strictAntiSpam: true, ct);

        if (validationErrors.Count > 0)
        {
            return UnprocessableEntity(new
            {
                code = "VALIDATION_FAILED",
                message = "Bazı alanlar eksik veya gerçekçi görünmüyor. Lütfen işaretli alanları kontrol edin.",
                fieldErrors = validationErrors
            });
        }

        // Layer 4: Pending approval queue anti-spam caps (IP + phone + global + duplicate guard)
        var clientIp = GetClientIpAddress();

        var ipPendingCount = await _context.Shipments
            .CountAsync(s => s.Status == ShipmentStatus.PendingApproval && s.RequesterIp == clientIp, ct);
        if (ipPendingCount >= MaxPendingPerIp)
        {
            return StatusCode(StatusCodes.Status429TooManyRequests, new
            {
                message = $"Onay bekleyen en fazla {MaxPendingPerIp} manuel gönderi talebiniz olabilir. Mevcut talepleriniz onaylandıktan sonra yenisini oluşturabilirsiniz."
            });
        }

        var phonePendingCount = await _context.Shipments
            .CountAsync(s => s.Status == ShipmentStatus.PendingApproval && s.SenderPhone == senderPhone, ct);
        if (phonePendingCount >= MaxPendingPerPhone)
        {
            return StatusCode(StatusCodes.Status429TooManyRequests, new
            {
                message = $"Bu telefon numarasıyla onay bekleyen en fazla {MaxPendingPerPhone} manuel talebiniz bulunabilir."
            });
        }

        var totalPendingQueue = await _context.Shipments
            .CountAsync(s => s.Status == ShipmentStatus.PendingApproval, ct);
        if (totalPendingQueue >= MaxTotalPendingQueue)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new
            {
                message = "Onay kuyruğu şu an yoğun. Lütfen kısa bir süre sonra tekrar deneyin veya Velo AI asistanını kullanın."
            });
        }

        var trimmedAddress = request.StreetAddress.Trim();
        var trimmedContent = request.ContentDescription.Trim();

        var (isProhibited, isRegulatedFirearm, complianceMessage) = EvaluateManualContentCompliance(trimmedContent, request.CustomerNote);
        if (isProhibited)
        {
            return UnprocessableEntity(new
            {
                code = "PROHIBITED_CONTENT",
                message = complianceMessage,
                fieldErrors = new Dictionary<string, string>
                {
                    ["contentDescription"] = complianceMessage!
                }
            });
        }

        var dupCutoff = DateTime.UtcNow.AddSeconds(-DuplicateSubmitGuardSeconds);
        var isDuplicate = await _context.Shipments.AnyAsync(s =>
            s.CreatedAt >= dupCutoff &&
            s.SenderPhone == senderPhone &&
            s.RecipientPhone == recipientPhone &&
            s.StreetAddress == trimmedAddress &&
            s.ContentDescription == trimmedContent, ct);

        if (isDuplicate)
        {
            return Conflict(new
            {
                message = "Aynı bilgilerle birkaç saniye önce zaten bir gönderi talebi oluşturdunuz. Çift kayıt oluşmaması için kısa bir süre bekleyin veya takip kodunuzu 'Son Oluşturduğun Gönderiler' bölümünden görüntüleyin."
            });
        }

        bool isDoorPickup = request.IsDoorPickup && !isRegulatedFirearm;
        District? originDistrict = null;
        string? pickupAddress = null;
        if (isDoorPickup)
        {
            var originId = request.OriginDistrictId is > 0 and not 19 ? request.OriginDistrictId.Value : 1;
            originDistrict = await _context.Districts.FirstOrDefaultAsync(d => d.Id == originId && d.Id != 19, ct)
                ?? await _context.Districts.FirstOrDefaultAsync(d => d.Id == 1, ct);
            pickupAddress = string.IsNullOrWhiteSpace(request.PickupAddress) ? null : request.PickupAddress.Trim();
            if (string.IsNullOrWhiteSpace(pickupAddress) || pickupAddress.Length < 5)
            {
                return UnprocessableEntity(new
                {
                    code = "VALIDATION_FAILED",
                    message = "Adresten alım için gönderici alım adresini (mahalle, cadde/sokak, bina no) girin.",
                    fieldErrors = new Dictionary<string, string>
                    {
                        ["pickupAddress"] = "Adresten alım için açık alım adresi en az 5 karakter olmalıdır."
                    }
                });
            }
            isDoorPickup = originDistrict != null;
        }

        var trackingCode = await GenerateUniqueTrackingCodeAsync(ct);
        var fee = _logisticsEngine.CalculateFee(
            district!,
            weightKg,
            volumetricWeight,
            request.IsFragile,
            request.IsExpress,
            request.IsColdChain,
            airCargoCode,
            packageType,
            isDoorPickup,
            originDistrict,
            IsHighSecurityContent(trimmedContent, request.CustomerNote, isRegulatedFirearm));

        var customerWarning = isRegulatedFirearm
            ? "6136 / 2521 sayılı Kanun kapsamındaki ruhsatlı ateşli silahlar yalnızca fiziki ruhsat ve şube ön kontrolü sonrasında kabul edilir. Teslimat PIN kodu gönderiniz dağıtıma çıktığında yalnızca alıcının e-posta adresine gönderilir (hava kargo gönderilerinde PIN kullanılmaz)."
            : BuildCustomerWarningForManual(request.IsFragile, request.IsColdChain, trimmedContent);

        var operationNote = isRegulatedFirearm
            ? $"Şube Ön Kontrolü (6136/2521): Fiziki inceleme ve taşıma/bulundurma ruhsatı teyidi sonrası onaylanır. {BuildManualOperationNote(request.CustomerNote, request.IsFragile, request.IsExpress, request.IsColdChain, airCargoCode)}"
            : BuildManualOperationNote(request.CustomerNote, request.IsFragile, request.IsExpress, request.IsColdChain, airCargoCode);
        if (isDoorPickup && originDistrict != null)
        {
            var pickupOpPrefix = $"ADRESTEN ALIM ({originDistrict.Name}): {pickupAddress}";
            operationNote = string.IsNullOrWhiteSpace(operationNote) ? pickupOpPrefix : $"{pickupOpPrefix} · {operationNote}";
        }

        var submissionSource = isRegulatedFirearm ? "AiBranchApproval" : "ManualPublic";

        var shipment = new ShipmentOrder
        {
            TrackingCode = trackingCode,
            // Onay bekleyen manuel ve ruhsatlı gönderilerde teslimat PIN'i yalnızca Admin onayıyla üretilir ve sadece alıcıya e-posta ile iletilir
            DeliveryPin = "----",
            SenderName = NormalizeWhitespace(request.SenderName),
            SenderPhone = senderPhone,
            RecipientName = NormalizeWhitespace(request.RecipientName),
            RecipientPhone = recipientPhone,
            RecipientEmail = recipientEmail,
            StreetAddress = trimmedAddress,
            ContentDescription = trimmedContent,
            PackageType = packageType,
            WeightKg = weightKg,
            VolumetricWeight = volumetricWeight,
            IsFragile = request.IsFragile,
            IsExpress = request.IsExpress,
            IsColdChain = request.IsColdChain,
            AirCargoDestinationCode = airCargoCode,
            IsDoorPickup = isDoorPickup,
            OriginDistrictId = originDistrict?.Id,
            PickupAddress = pickupAddress,
            // Halka açık manuel talepler onay sonrası fiziksel teslim (kapıdan alım veya şube banko okutma) ile havuza girer
            IsPickedUp = false,
            Fee = fee,
            Status = ShipmentStatus.PendingApproval,
            EstimatedDeliveryAt = _logisticsEngine.CalculateEstimatedDelivery(
                district!,
                request.IsExpress,
                packageType,
                weightKg,
                volumetricWeight,
                request.IsColdChain,
                airCargoCode,
                isDoorPickup,
                originDistrict),
            RawAiInput = string.IsNullOrWhiteSpace(request.CustomerNote)
                ? (isRegulatedFirearm ? "[Manuel Form — 6136/2521 Şube Onayı Bekliyor]" : "[Manuel Form — Onay Bekliyor]")
                : $"[Manuel Form — Onay Bekliyor] Müşteri Notu: {request.CustomerNote.Trim()}",
            AiCustomerWarning = customerWarning,
            AiOperationNote = operationNote,
            SubmissionSource = submissionSource,
            RequesterIp = clientIp,
            DistrictId = district!.Id,
            Events = new List<ShipmentEvent>
            {
                new()
                {
                    Status = ShipmentStatus.PendingApproval,
                    Description = isRegulatedFirearm
                        ? $"6136/2521 kapsamı şube ön kontrol talebi oluşturuldu ({district.Name}). Şube fiziki kontrolü ve onay ardından teslimat PIN kodu dağıtıma çıkıldığında alıcının e-posta adresine gönderilecektir."
                        : (airCargoCode == null
                            ? $"Ön gönderi talebi oluşturuldu ({district.Name} / {LogisticsEngine.GetCorridorLabel(district.Corridor)} Koridoru). Operasyon ekibimizin adres teyidi bekleniyor; teslimat PIN kodu dağıtıma çıkıldığında alıcının e-posta adresine gönderilecektir."
                            : $"Şehir dışı hava kargo ön talebi oluşturuldu (İzmir → {GetAirCargoCityLabel(airCargoCode)}). Operasyon ekibimizin teyidi sonrası ADB Havalimanı'nda çözüm ortağımıza devredilecektir.")
                }
            }
        };

        _context.Shipments.Add(shipment);
        await _context.SaveChangesAsync(ct);

        return Ok(new
        {
            shipment.Id,
            shipment.TrackingCode,
            DeliveryPin = (string?)null,
            PinEmailSent = false,
            shipment.SenderName,
            shipment.SenderPhone,
            shipment.RecipientName,
            shipment.RecipientPhone,
            shipment.RecipientEmail,
            DistrictId = district.Id,
            District = district.Name,
            Corridor = district.Corridor.ToString(),
            shipment.StreetAddress,
            shipment.ContentDescription,
            PackageType = shipment.PackageType.ToString(),
            shipment.WeightKg,
            shipment.VolumetricWeight,
            shipment.IsFragile,
            shipment.IsExpress,
            shipment.IsColdChain,
            shipment.AirCargoDestinationCode,
            shipment.IsDoorPickup,
            shipment.OriginDistrictId,
            OriginDistrict = originDistrict?.Name,
            shipment.PickupAddress,
            shipment.Fee,
            Status = shipment.Status.ToString(),
            shipment.SubmissionSource,
            RequiresAdminApproval = true,
            RequiresBranchApproval = isRegulatedFirearm,
            shipment.EstimatedDeliveryAt,
            shipment.AiCustomerWarning,
            shipment.AiOperationNote
        });
    }

    // POST: api/shipments/manual/staff (Authorized Staff/Admin — directly Received, no approval wait)
    [Authorize(Roles = "Admin,Staff")]
    [HttpPost("manual/staff")]
    public async Task<IActionResult> CreateManualStaff([FromBody] ManualShipmentRequest request, CancellationToken ct)
    {
        var (validationErrors, district, senderPhone, recipientPhone, recipientEmail, airCargoCode, packageType, weightKg, volumetricWeight) =
            await ValidateManualShipmentAsync(request, strictAntiSpam: false, ct);

        if (validationErrors.Count > 0)
        {
            var firstMessage = validationErrors.TryGetValue("weightKg", out var wMsg) ? wMsg
                : validationErrors.TryGetValue("volumetricWeight", out var dMsg) ? dMsg
                : validationErrors.Values.First();

            return UnprocessableEntity(new
            {
                code = "VALIDATION_FAILED",
                message = firstMessage,
                fieldErrors = validationErrors
            });
        }

        var trimmedAddress = request.StreetAddress.Trim();
        var trimmedContent = request.ContentDescription.Trim();
        var (isProhibited, isRegulatedFirearm, complianceMessage) = EvaluateManualContentCompliance(trimmedContent, request.CustomerNote);
        if (isProhibited)
        {
            return UnprocessableEntity(new
            {
                code = "PROHIBITED_CONTENT",
                message = complianceMessage,
                fieldErrors = new Dictionary<string, string>
                {
                    ["contentDescription"] = complianceMessage!
                }
            });
        }

        bool staffDoorPickup = request.IsDoorPickup && !isRegulatedFirearm;
        District? staffOriginDistrict = null;
        string? staffPickupAddress = null;
        if (staffDoorPickup)
        {
            var originId = request.OriginDistrictId is > 0 and not 19 ? request.OriginDistrictId.Value : 1;
            staffOriginDistrict = await _context.Districts.FirstOrDefaultAsync(d => d.Id == originId && d.Id != 19, ct)
                ?? await _context.Districts.FirstOrDefaultAsync(d => d.Id == 1, ct);
            staffPickupAddress = string.IsNullOrWhiteSpace(request.PickupAddress) ? null : request.PickupAddress.Trim();
            staffDoorPickup = staffOriginDistrict != null;
        }

        var userId = ParseCurrentUserId();
        var isAdmin = User.IsInRole("Admin");
        var trackingCode = await GenerateUniqueTrackingCodeAsync(ct);
        var fee = _logisticsEngine.CalculateFee(
            district!,
            weightKg,
            volumetricWeight,
            request.IsFragile,
            request.IsExpress,
            request.IsColdChain,
            airCargoCode,
            packageType,
            staffDoorPickup,
            staffOriginDistrict,
            IsHighSecurityContent(trimmedContent, request.CustomerNote, isRegulatedFirearm));

        // Ruhsatlı silah girişini personel doğrudan dağıtıma sokamaz; yönetici şube onayına düşer
        var requiresAdminBranchApproval = isRegulatedFirearm && !isAdmin;
        var initialStatus = requiresAdminBranchApproval ? ShipmentStatus.PendingApproval : ShipmentStatus.Received;
        // Seçenek B: PIN dağıtıma çıkınca üretilir
        var deliveryPin = "----";

        var shipment = new ShipmentOrder
        {
            TrackingCode = trackingCode,
            DeliveryPin = deliveryPin,
            SenderName = NormalizeWhitespace(request.SenderName),
            SenderPhone = string.IsNullOrWhiteSpace(senderPhone) ? CleanOptionalPhone(request.SenderPhone) : senderPhone,
            RecipientName = NormalizeWhitespace(request.RecipientName),
            RecipientPhone = string.IsNullOrWhiteSpace(recipientPhone) ? CleanOptionalPhone(request.RecipientPhone) : recipientPhone,
            RecipientEmail = recipientEmail,
            StreetAddress = trimmedAddress,
            ContentDescription = trimmedContent,
            PackageType = packageType,
            WeightKg = weightKg,
            VolumetricWeight = volumetricWeight,
            IsFragile = request.IsFragile,
            IsExpress = request.IsExpress,
            IsColdChain = request.IsColdChain,
            AirCargoDestinationCode = airCargoCode,
            IsDoorPickup = staffDoorPickup,
            OriginDistrictId = staffOriginDistrict?.Id,
            PickupAddress = staffPickupAddress,
            IsPickedUp = !staffDoorPickup,
            Fee = fee,
            Status = initialStatus,
            EstimatedDeliveryAt = _logisticsEngine.CalculateEstimatedDelivery(
                district!,
                request.IsExpress,
                packageType,
                weightKg,
                volumetricWeight,
                request.IsColdChain,
                airCargoCode,
                staffDoorPickup,
                staffOriginDistrict),
            RawAiInput = requiresAdminBranchApproval ? "[Panel Manuel Kayıt — 6136/2521 Yönetici Onayı Bekliyor]" : "[Panel Manuel Kayıt]",
            AiCustomerWarning = isRegulatedFirearm
                ? "6136 / 2521 sayılı Kanun kapsamında ruhsatlı ateşli silah prosedürü uygulanır; kimlik ve ruhsat ibrazı zorunludur."
                : BuildCustomerWarningForManual(request.IsFragile, request.IsColdChain, trimmedContent),
            AiOperationNote = isRegulatedFirearm
                ? $"Şube Ön Kontrolü (6136/2521): Fiziki ruhsat kontrolü sonrası onaylanır. {(string.IsNullOrWhiteSpace(request.CustomerNote) ? string.Empty : request.CustomerNote.Trim())}".Trim()
                : (string.IsNullOrWhiteSpace(request.CustomerNote) ? null : request.CustomerNote.Trim()),
            SubmissionSource = requiresAdminBranchApproval ? "AiBranchApproval" : "ManualAdmin",
            ApprovedAt = requiresAdminBranchApproval ? null : DateTime.UtcNow,
            ApprovedByUserId = requiresAdminBranchApproval ? null : userId,
            DistrictId = district!.Id,
            Events = new List<ShipmentEvent>
            {
                new()
                {
                    Status = initialStatus,
                    Description = requiresAdminBranchApproval
                        ? $"6136/2521 kapsamı gönderi personel tarafından kaydedildi ve yönetici şube onayına alındı ({district.Name})."
                        : (airCargoCode == null
                            ? $"Panelden manuel kargo kaydı oluşturuldu ve Konak aktarma merkezi kabulüne alındı ({district.Name} / {LogisticsEngine.GetCorridorLabel(district.Corridor)} Koridoru)."
                            : $"Panelden şehir dışı hava kargo kaydı oluşturuldu (İzmir → {GetAirCargoCityLabel(airCargoCode)})."),
                    PerformedByUserId = userId
                }
            }
        };

        _context.Shipments.Add(shipment);
        await _context.SaveChangesAsync(ct);

        var createdEmailSent = false;
        if (!requiresAdminBranchApproval && shipment.IsPickedUp && !string.IsNullOrWhiteSpace(shipment.RecipientEmail))
        {
            var (sent, _) = await _emailService.SendShipmentCreatedEmailAsync(shipment, district.Name, ct);
            createdEmailSent = sent;
        }

        return Ok(new
        {
            message = requiresAdminBranchApproval
                ? $"{shipment.TrackingCode} 6136/2521 mevzuat kontrolü nedeniyle yönetici onay kuyruğuna alındı."
                : (!shipment.IsPickedUp
                    ? $"{shipment.TrackingCode} adresten alım kaydı oluşturuldu. Alıcı bilgilendirme e-postası kurye paketi kapıdan aldığında gönderilecektir."
                    : (createdEmailSent
                        ? (!string.IsNullOrWhiteSpace(shipment.AirCargoDestinationCode)
                            ? $"{shipment.TrackingCode} hava kargo kaydı oluşturuldu. Alıcıya ({shipment.RecipientEmail}) takip bilgilendirme e-postası gönderildi."
                            : $"{shipment.TrackingCode} manuel kargo kaydı oluşturuldu. Alıcıya ({shipment.RecipientEmail}) takip bilgilendirme e-postası gönderildi; PIN dağıtıma çıkınca iletilecek.")
                        : $"{shipment.TrackingCode} manuel kargo kaydı oluşturuldu.")),
            shipment.Id,
            shipment.TrackingCode,
            // Güvenlik: Staff rolüne PIN dönülmez; yalnızca Admin görebilir
            DeliveryPin = isAdmin ? shipment.DeliveryPin : (string?)null,
            shipment.RecipientEmail,
            CreatedEmailSent = createdEmailSent,
            PinEmailSent = false,
            shipment.PinEmailSentAt,
            District = district.Name,
            Corridor = district.Corridor.ToString(),
            shipment.Fee,
            Status = shipment.Status.ToString()
        });
    }

    // PUT: api/shipments/5 (Admin — edit address, district, weight, phones, notes & recalculate fee)
    [Authorize(Roles = "Admin")]
    [HttpPut("{id}")]
    public async Task<IActionResult> UpdateShipment(int id, [FromBody] UpdateShipmentRequest request, CancellationToken ct)
    {
        var shipment = await _context.Shipments
            .Include(s => s.District)
            .Include(s => s.DeliveryRoute)
            .FirstOrDefaultAsync(s => s.Id == id, ct);

        if (shipment == null)
            return NotFound(new { message = "Kargo bulunamadı." });

        if (shipment.Status == ShipmentStatus.Delivered || shipment.Status == ShipmentStatus.Cancelled)
            return BadRequest(new { message = "Teslim edilmiş veya iptal edilmiş kargolar düzenlenemez." });

        if (shipment.IsAirportHandedOver)
            return BadRequest(new { message = "ADB Havalimanı çözüm ortağına devredilmiş gönderi düzenlenemez." });

        if (shipment.Status == ShipmentStatus.OutForDelivery ||
            (shipment.DeliveryRouteId != null && shipment.DeliveryRoute is { IsCompleted: false }))
        {
            return BadRequest(new { message = "Aktif seferdeki (Dağıtımda) bir kargo düzenlenemez. Önce kargoyu şubeye iade edin veya aktif seferi sonlandırın." });
        }

        var (isProhibited, _, complianceMessage) = EvaluateManualContentCompliance(request.ContentDescription, request.AiOperationNote);
        if (isProhibited)
            return UnprocessableEntity(new { code = "PROHIBITED_CONTENT", message = complianceMessage });

        var (ok, errorMessage, updatedDistrict) = await ApplyAdminEditsAsync(shipment, request, ct);
        if (!ok)
            return BadRequest(new { message = errorMessage });

        var userId = ParseCurrentUserId();
        _context.ShipmentEvents.Add(new ShipmentEvent
        {
            ShipmentOrderId = shipment.Id,
            Status = shipment.Status,
            Description = string.IsNullOrWhiteSpace(request.ApprovalNote)
                ? $"Gönderi bilgileri yönetici tarafından güncellendi ({updatedDistrict!.Name}, {shipment.WeightKg} kg, {shipment.Fee:F2} ₺)."
                : $"Yönetici düzenlemesi: {request.ApprovalNote.Trim()}",
            PerformedByUserId = userId
        });

        await _context.SaveChangesAsync(ct);

        return Ok(new
        {
            message = $"{shipment.TrackingCode} bilgileri güncellendi.",
            shipment.Id,
            shipment.TrackingCode,
            District = updatedDistrict!.Name,
            Corridor = updatedDistrict.Corridor.ToString(),
            shipment.Fee,
            Status = shipment.Status.ToString()
        });
    }

    // POST: api/shipments/5/approve (Admin & Staff — optionally fix address/fields and approve PendingApproval -> Received)
    [Authorize(Roles = "Admin,Staff")]
    [HttpPost("{id}/approve")]
    public async Task<IActionResult> ApproveShipment(int id, [FromBody] UpdateShipmentRequest? request, CancellationToken ct)
    {
        var shipment = await _context.Shipments
            .Include(s => s.District)
            .Include(s => s.OriginDistrict)
            .Include(s => s.DeliveryRoute)
            .FirstOrDefaultAsync(s => s.Id == id, ct);

        if (shipment == null)
            return NotFound(new { message = "Kargo bulunamadı." });

        if (shipment.Status != ShipmentStatus.PendingApproval)
            return BadRequest(new { message = "Yalnızca 'Onay Bekliyor' durumundaki gönderiler onaylanabilir." });

        District targetDistrict = shipment.District;
        var originalCustomerWarning = shipment.AiCustomerWarning;
        var originalOperationNote = shipment.AiOperationNote;
        if (request != null)
        {
            var (isProhibited, _, complianceMessage) = EvaluateManualContentCompliance(request.ContentDescription, request.AiOperationNote);
            if (isProhibited)
                return UnprocessableEntity(new { code = "PROHIBITED_CONTENT", message = complianceMessage });

            var (ok, errorMessage, updatedDistrict) = await ApplyAdminEditsAsync(shipment, request, ct);
            if (!ok)
                return BadRequest(new { message = errorMessage });

            targetDistrict = updatedDistrict!;
        }
        else
        {
            shipment.Fee = _logisticsEngine.CalculateFee(
                targetDistrict,
                shipment.WeightKg,
                shipment.VolumetricWeight,
                shipment.IsFragile,
                shipment.IsExpress,
                shipment.IsColdChain,
                shipment.AirCargoDestinationCode,
                shipment.PackageType,
                shipment.IsDoorPickup,
                shipment.OriginDistrict,
                IsHighSecurityShipment(shipment));
            shipment.EstimatedDeliveryAt = _logisticsEngine.CalculateEstimatedDelivery(
                targetDistrict,
                shipment.IsExpress,
                shipment.PackageType,
                shipment.WeightKg,
                shipment.VolumetricWeight,
                shipment.IsColdChain,
                shipment.AirCargoDestinationCode,
                shipment.IsDoorPickup,
                shipment.OriginDistrict);
        }

        var userId = ParseCurrentUserId();
        var isAdmin = User.IsInRole("Admin");
        var isBranchApprovalItem = string.Equals(shipment.SubmissionSource, "AiBranchApproval", StringComparison.OrdinalIgnoreCase);

        if (IsPreApprovalCustomerWarning(shipment.AiCustomerWarning) ||
            (isBranchApprovalItem && string.Equals(shipment.AiCustomerWarning, originalCustomerWarning, StringComparison.Ordinal)))
        {
            shipment.AiCustomerWarning = null;
        }

        if (IsPreApprovalOperationNote(shipment.AiOperationNote) ||
            (isBranchApprovalItem && string.Equals(shipment.AiOperationNote, originalOperationNote, StringComparison.Ordinal)))
        {
            shipment.AiOperationNote = "6136/2521 şube fiziki ve ruhsat kontrolü tamamlandı; teslimatta alıcı kimlik ve PIN teyidi yapılır.";
        }

        // Seçenek B: Onay anında gönderi kabul edilir ve alıcıya takip bilgisi gönderilir; teslimat PIN kodu kargo dağıtıma çıktığında üretilip iletilir
        shipment.Status = ShipmentStatus.Received;
        shipment.ApprovedAt = DateTime.UtcNow;
        shipment.ApprovedByUserId = userId;
        if (isBranchApprovalItem)
        {
            shipment.IsPickedUp = true;
        }

        var approvalDescription = string.IsNullOrWhiteSpace(request?.ApprovalNote)
            ? (isBranchApprovalItem
                ? $"Şube fiziki ve mevzuat kontrolü tamamlandı, gönderi kabul edildi ({targetDistrict.Name} / {LogisticsEngine.GetCorridorLabel(targetDistrict.Corridor)} Koridoru). Teslimat PIN kodu dağıtıma çıkıldığında alıcıya e-posta ile iletilecektir."
                : (shipment.IsPickedUp
                    ? $"Operasyon ekibi tarafından doğrulandı ve onaylandı. Konak aktarma merkezine alındı ({targetDistrict.Name} / {LogisticsEngine.GetCorridorLabel(targetDistrict.Corridor)} Koridoru)."
                    : $"Operasyon ekibi tarafından onaylandı ({targetDistrict.Name} / {LogisticsEngine.GetCorridorLabel(targetDistrict.Corridor)} Koridoru). Paket fiziksel olarak teslim alındığında dağıtım havuzuna eklenecektir."))
            : $"Operasyon ekibi tarafından onaylandı: {request!.ApprovalNote!.Trim()}";

        _context.ShipmentEvents.Add(new ShipmentEvent
        {
            ShipmentOrderId = shipment.Id,
            Status = ShipmentStatus.Received,
            Description = approvalDescription,
            PerformedByUserId = userId
        });

        await _context.SaveChangesAsync(ct);

        var createdEmailSent = false;
        string? createdEmailError = null;
        if (shipment.IsPickedUp && !string.IsNullOrWhiteSpace(shipment.RecipientEmail))
        {
            var (sent, sendErr) = await _emailService.SendShipmentCreatedEmailAsync(shipment, targetDistrict.Name, ct);
            createdEmailSent = sent;
            createdEmailError = sendErr;
        }

        var approvalMessage = !shipment.IsPickedUp
            ? $"{shipment.TrackingCode} onaylandı. Paket şube bankosunda veya kapıdan fiziksel olarak teslim alındığında alıcıya kargoya verildi e-postası gönderilecektir."
            : (createdEmailSent
                ? $"{shipment.TrackingCode} onaylandı ve kabul edildi. Alıcıya ({shipment.RecipientEmail}) takip bilgilendirme e-postası gönderildi; teslimat PIN kodu dağıtıma çıktığında iletilecektir."
                : (string.IsNullOrWhiteSpace(shipment.RecipientEmail)
                    ? $"{shipment.TrackingCode} onaylandı ve kabul edildi. (Alıcı e-postası tanımlı olmadığı için bilgilendirme gönderilemedi.)"
                    : $"{shipment.TrackingCode} onaylandı ve kabul edildi, ancak bilgilendirme e-postası gönderilemedi ({createdEmailError ?? "servis hatası"})."));

        return Ok(new
        {
            message = approvalMessage,
            shipment.Id,
            shipment.TrackingCode,
            DeliveryPin = isAdmin ? shipment.DeliveryPin : (string?)null,
            shipment.RecipientEmail,
            CreatedEmailSent = createdEmailSent,
            PinEmailSent = false,
            PinEmailError = createdEmailError,
            shipment.PinEmailSentAt,
            District = targetDistrict.Name,
            Corridor = targetDistrict.Corridor.ToString(),
            shipment.Fee,
            Status = shipment.Status.ToString()
        });
    }

    // POST: api/shipments/5/resend-pin (Admin only — resend or regenerate delivery PIN and email exclusively to recipient)
    [Authorize(Roles = "Admin")]
    [HttpPost("{id}/resend-pin")]
    public async Task<IActionResult> ResendDeliveryPin(int id, [FromBody] ResendPinRequest? request, CancellationToken ct)
    {
        var shipment = await _context.Shipments
            .Include(s => s.District)
            .Include(s => s.OriginDistrict)
            .Include(s => s.DeliveryRoute)
            .FirstOrDefaultAsync(s => s.Id == id, ct);

        if (shipment == null)
            return NotFound(new { message = "Kargo bulunamadı." });

        if (shipment.Status == ShipmentStatus.PendingApproval)
            return BadRequest(new { message = "Onayınızı bekleyen bir gönderi için önce gönderi onayını tamamlayın." });

        if (shipment.Status == ShipmentStatus.Delivered || shipment.Status == ShipmentStatus.Cancelled)
            return BadRequest(new { message = "Teslim edilmiş veya iptal edilmiş gönderiler için teslimat PIN kodu gönderilemez." });

        if (!string.IsNullOrWhiteSpace(shipment.AirCargoDestinationCode))
            return BadRequest(new { message = "Hava kargo gönderileri ADB Havalimanı Kargo Terminaline aktarma ile devredilir; teslimat PIN kodu kullanılmaz." });

        if (!string.IsNullOrWhiteSpace(request?.RecipientEmail))
        {
            if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.RecipientEmail))
                return BadRequest(new { message = InputSecurityGuard.DefaultRejectionMessage });

            if (!TryNormalizeValidEmail(request.RecipientEmail, out var normalizedEmail, out var emailError))
                return BadRequest(new { message = emailError ?? "Geçerli bir alıcı e-posta adresi girin." });

            shipment.RecipientEmail = normalizedEmail;
        }

        if (string.IsNullOrWhiteSpace(shipment.RecipientEmail))
            return BadRequest(new { message = "PIN göndermek için önce kargoya geçerli bir alıcı e-posta adresi tanımlayın." });

        var regenerated = request?.Regenerate == true ||
                          string.IsNullOrWhiteSpace(shipment.DeliveryPin) ||
                          shipment.DeliveryPin == "----";

        if (regenerated)
        {
            shipment.DeliveryPin = _logisticsEngine.GenerateDeliveryPin();
            PinFailureTracker.TryRemove(shipment.Id, out _);
        }

        var (sent, sendError) = await _emailService.SendDeliveryPinEmailAsync(
            shipment,
            shipment.District.Name,
            isRegenerated: regenerated,
            ct);

        var userId = ParseCurrentUserId();
        if (sent)
        {
            shipment.PinEmailSentAt = DateTime.UtcNow;
            _context.ShipmentEvents.Add(new ShipmentEvent
            {
                ShipmentOrderId = shipment.Id,
                Status = shipment.Status,
                Description = regenerated
                    ? "Yönetici tarafından teslimat PIN kodu yenilendi ve alıcının e-posta adresine gönderildi."
                    : "Yönetici tarafından teslimat PIN kodu alıcının e-posta adresine tekrar gönderildi.",
                PerformedByUserId = userId
            });
            await _context.SaveChangesAsync(ct);

            return Ok(new
            {
                message = regenerated
                    ? $"{shipment.TrackingCode} için yeni teslimat PIN kodu üretildi ve {shipment.RecipientEmail} adresine gönderildi."
                    : $"{shipment.TrackingCode} teslimat PIN kodu {shipment.RecipientEmail} adresine tekrar gönderildi.",
                shipment.Id,
                shipment.TrackingCode,
                shipment.DeliveryPin,
                shipment.RecipientEmail,
                PinEmailSent = true,
                Regenerated = regenerated,
                shipment.PinEmailSentAt
            });
        }

        // Yeni PIN üretildiyse veya alıcı e-postası güncellendiyse kaydı koru
        await _context.SaveChangesAsync(ct);

        return StatusCode(StatusCodes.Status502BadGateway, new
        {
            message = $"PIN e-postası gönderilemedi: {sendError ?? "E-posta servisi yanıt vermedi."}",
            shipment.Id,
            shipment.TrackingCode,
            shipment.DeliveryPin,
            shipment.RecipientEmail,
            PinEmailSent = false,
            Regenerated = regenerated,
            shipment.PinEmailSentAt
        });
    }

    // POST: api/shipments/5/reject (Admin & Staff — mark rejected, revoke PIN, retain tracking notice for 48h before auto-purge)
    [Authorize(Roles = "Admin,Staff")]
    [HttpPost("{id}/reject")]
    public async Task<IActionResult> RejectPendingShipment(int id, [FromBody] RejectShipmentRequest? request, CancellationToken ct)
    {
        var shipment = await _context.Shipments
            .Include(s => s.Events)
            .FirstOrDefaultAsync(s => s.Id == id, ct);

        if (shipment == null)
            return NotFound(new { message = "Kargo bulunamadı." });

        if (shipment.Status != ShipmentStatus.PendingApproval)
            return BadRequest(new { message = "Yalnızca 'Onay Bekliyor' durumundaki talepler reddedilebilir." });

        var userId = ParseCurrentUserId();
        var trackingCode = shipment.TrackingCode;
        var rawReason = request?.Reason?.Trim();
        if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(rawReason))
            return BadRequest(new { message = InputSecurityGuard.DefaultRejectionMessage });
        var hasCustomReason = !string.IsNullOrWhiteSpace(rawReason) &&
                              !string.Equals(rawReason, "Admin tarafından reddedildi", StringComparison.OrdinalIgnoreCase);

        shipment.Status = ShipmentStatus.Cancelled;
        shipment.SubmissionSource = "ManualRejected";
        shipment.DeliveryPin = "----";
        shipment.ApprovedAt = DateTime.UtcNow;
        shipment.ApprovedByUserId = userId;

        var description = hasCustomReason
            ? $"Ön gönderi talebiniz onaylanmadı. Gerekçe: {rawReason}. Bu bilgilendirme kaydı 48 saat süreyle görüntülenebilir."
            : "Ön gönderi talebiniz adres veya içerik teyidi sağlanamadığı için onaylanmadı. Bilgilerinizi güncelleyip yeni bir gönderi talebi oluşturabilirsiniz.";

        _context.ShipmentEvents.Add(new ShipmentEvent
        {
            ShipmentOrderId = shipment.Id,
            Status = ShipmentStatus.Cancelled,
            Description = description,
            PerformedByUserId = userId
        });

        await _context.SaveChangesAsync(ct);

        return Ok(new
        {
            message = $"{trackingCode} talebi reddedildi. Müşteri 48 saat boyunca reddedildiğini takip kodundan görebilir; sonrasında kayıt otomatik temizlenir.",
            trackingCode,
            retentionHours = PendingExpiryHours
        });
    }

    // DELETE: api/shipments/pending/expired (Admin — purge expired >48h pending & rejected requests)
    [Authorize(Roles = "Admin")]
    [HttpDelete("pending/expired")]
    public async Task<IActionResult> PurgeExpiredPending(CancellationToken ct)
    {
        var deletedCount = await PurgeExpiredPendingAsync(ct);
        return Ok(new
        {
            message = deletedCount > 0
                ? $"Süresi dolmuş ({PendingExpiryHours} saat+) {deletedCount} onaysız/reddedilmiş talep temizlendi."
                : "Süresi dolmuş onaysız veya reddedilmiş talep bulunmuyor.",
            deletedCount
        });
    }

    private async Task<int> PurgeExpiredPendingAsync(CancellationToken ct)
    {
        var cutoff = DateTime.UtcNow.AddHours(-PendingExpiryHours);
        var expired = await _context.Shipments
            .Include(s => s.Events)
            .Where(s =>
                (s.Status == ShipmentStatus.PendingApproval && s.CreatedAt < cutoff) ||
                (s.Status == ShipmentStatus.Cancelled &&
                 s.SubmissionSource == "ManualRejected" &&
                 (s.ApprovedAt ?? s.CreatedAt) < cutoff))
            .ToListAsync(ct);

        if (expired.Count == 0)
            return 0;

        foreach (var item in expired)
        {
            if (item.Events.Count > 0)
                _context.ShipmentEvents.RemoveRange(item.Events);
        }

        _context.Shipments.RemoveRange(expired);
        await _context.SaveChangesAsync(ct);
        return expired.Count;
    }

    private async Task<(bool Ok, string? Error, District? District)> ApplyAdminEditsAsync(
        ShipmentOrder shipment,
        UpdateShipmentRequest request,
        CancellationToken ct)
    {
        if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.SenderName) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.SenderPhone) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.RecipientName) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.RecipientPhone) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.RecipientEmail) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.StreetAddress) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.ContentDescription) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.AiOperationNote) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.AiCustomerWarning) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.ApprovalNote) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.PickupAddress))
        {
            return (false, InputSecurityGuard.DefaultRejectionMessage, null);
        }

        string? normalizedRecipientEmail = shipment.RecipientEmail;
        if (request.RecipientEmail != null)
        {
            if (string.IsNullOrWhiteSpace(request.RecipientEmail))
            {
                normalizedRecipientEmail = null;
            }
            else if (TryNormalizeValidEmail(request.RecipientEmail, out var validEmail, out var emailErr))
            {
                normalizedRecipientEmail = validEmail;
            }
            else
            {
                return (false, emailErr ?? "Geçerli bir alıcı e-posta adresi girin.", null);
            }
        }

        if (string.IsNullOrWhiteSpace(request.SenderName) || string.IsNullOrWhiteSpace(request.RecipientName))
            return (false, "Gönderici ve alıcı ad soyad alanları zorunludur.", null);

        if (string.IsNullOrWhiteSpace(request.StreetAddress) || request.StreetAddress.Trim().Length < 5)
            return (false, "Açık adres en az 5 karakter olmalıdır.", null);

        if (string.IsNullOrWhiteSpace(request.ContentDescription) || request.ContentDescription.Trim().Length < 2)
            return (false, "Ürün içeriği zorunludur.", null);

        var packageType = Enum.TryParse<PackageType>(request.PackageType, true, out var parsedPkg)
            ? parsedPkg
            : shipment.PackageType;

        if (!LogisticsEngine.ValidatePackageSpecs(packageType, request.WeightKg, request.VolumetricWeight, out _, out _, out var specError))
            return (false, specError, null);

        var airCargoCode = CleanAirCargoCode(request.AirCargoDestinationCode);
        var targetDistrictId = airCargoCode != null ? 19 : request.DistrictId;
        var district = await _context.Districts.FirstOrDefaultAsync(d => d.Id == targetDistrictId, ct);
        if (district == null)
            return (false, "Geçerli bir varış ilçesi seçin.", null);

        var newAddress = request.StreetAddress.Trim();
        var addressOrDistrictChanged = shipment.DistrictId != district.Id ||
                                       !string.Equals(shipment.StreetAddress, newAddress, StringComparison.OrdinalIgnoreCase);

        shipment.SenderName = NormalizeWhitespace(request.SenderName);
        shipment.SenderPhone = CleanOptionalPhone(request.SenderPhone);
        shipment.RecipientName = NormalizeWhitespace(request.RecipientName);
        shipment.RecipientPhone = CleanOptionalPhone(request.RecipientPhone);
        shipment.RecipientEmail = normalizedRecipientEmail;
        shipment.DistrictId = district.Id;
        shipment.District = district;
        shipment.AirCargoDestinationCode = airCargoCode;
        if (airCargoCode != null)
        {
            shipment.DeliveryPin = "----";
            shipment.DeliveryAttemptCount = 0;
        }
        shipment.StreetAddress = newAddress;
        shipment.ContentDescription = request.ContentDescription.Trim();
        shipment.PackageType = packageType;
        shipment.WeightKg = Math.Round(request.WeightKg, 2);
        shipment.VolumetricWeight = Math.Round(request.VolumetricWeight, 2);
        shipment.IsFragile = request.IsFragile;
        shipment.IsExpress = request.IsExpress;
        shipment.IsColdChain = request.IsColdChain;
        shipment.AiOperationNote = string.IsNullOrWhiteSpace(request.AiOperationNote) ? null : request.AiOperationNote.Trim();
        shipment.AiCustomerWarning = string.IsNullOrWhiteSpace(request.AiCustomerWarning) ? null : request.AiCustomerWarning.Trim();

        if (request.IsDoorPickup.HasValue)
            shipment.IsDoorPickup = request.IsDoorPickup.Value;

        District? editOriginDistrict = null;
        if (shipment.IsDoorPickup)
        {
            var originId = request.OriginDistrictId ?? shipment.OriginDistrictId ?? 1;
            if (originId == 19) originId = 1;
            editOriginDistrict = await _context.Districts.FirstOrDefaultAsync(d => d.Id == originId && d.Id != 19, ct)
                ?? await _context.Districts.FirstOrDefaultAsync(d => d.Id == 1, ct);
            shipment.OriginDistrictId = editOriginDistrict?.Id;
            shipment.OriginDistrict = editOriginDistrict;
            if (request.PickupAddress != null)
                shipment.PickupAddress = string.IsNullOrWhiteSpace(request.PickupAddress) ? null : request.PickupAddress.Trim();
            shipment.IsDoorPickup = editOriginDistrict != null;
        }
        else
        {
            shipment.OriginDistrictId = null;
            shipment.OriginDistrict = null;
            shipment.PickupAddress = null;
        }

        shipment.Fee = _logisticsEngine.CalculateFee(
            district,
            shipment.WeightKg,
            shipment.VolumetricWeight,
            shipment.IsFragile,
            shipment.IsExpress,
            shipment.IsColdChain,
            airCargoCode,
            shipment.PackageType,
            shipment.IsDoorPickup,
            editOriginDistrict,
            IsHighSecurityShipment(shipment));

        shipment.EstimatedDeliveryAt = _logisticsEngine.CalculateEstimatedDelivery(
            district,
            shipment.IsExpress,
            shipment.PackageType,
            shipment.WeightKg,
            shipment.VolumetricWeight,
            shipment.IsColdChain,
            airCargoCode,
            shipment.IsDoorPickup,
            editOriginDistrict);

        // Clear cached geocode when address or district is corrected so ORS re-geocodes cleanly
        if (addressOrDistrictChanged)
        {
            shipment.GeocodedLatitude = null;
            shipment.GeocodedLongitude = null;
            shipment.GeocodeSource = null;
        }

        return (true, null, district);
    }

    private async Task<(
        Dictionary<string, string> Errors,
        District? District,
        string SenderPhone,
        string RecipientPhone,
        string? RecipientEmail,
        string? AirCargoCode,
        PackageType PackageType,
        double WeightKg,
        double VolumetricWeight)> ValidateManualShipmentAsync(
        ManualShipmentRequest request,
        bool strictAntiSpam,
        CancellationToken ct)
    {
        var errors = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        foreach (var (fieldKey, fieldError) in CollectManualXssErrors(request))
            errors[fieldKey] = fieldError;

        var airCargoCode = CleanAirCargoCode(request.AirCargoDestinationCode);

        District? district = null;
        if (airCargoCode != null)
        {
            district = await _context.Districts.FirstOrDefaultAsync(d => d.Id == 19, ct);
        }
        else if (request.DistrictId.HasValue)
        {
            district = await _context.Districts.FirstOrDefaultAsync(d => d.Id == request.DistrictId.Value, ct);
        }

        if (district == null)
            errors["districtId"] = "Lütfen geçerli bir İzmir ilçesi veya hava kargo hedefi seçin.";

        string senderPhone = string.Empty;
        string recipientPhone = string.Empty;
        string? recipientEmail = null;

        if (strictAntiSpam)
        {
            if (!IsValidPersonOrCompanyName(request.SenderName ?? string.Empty, out var senderReason))
                errors["senderName"] = senderReason ?? "Gerçek ad ve soyad girin.";

            if (!TryNormalizeValidTurkishPhone(request.SenderPhone, out senderPhone, out var senderPhoneReason))
                errors["senderPhone"] = senderPhoneReason ?? "Geçerli 11 haneli TR telefon numarası girin.";

            if (!IsValidPersonOrCompanyName(request.RecipientName ?? string.Empty, out var recipientReason))
                errors["recipientName"] = recipientReason ?? "Gerçek alıcı ad ve soyadı girin.";

            if (!TryNormalizeValidTurkishPhone(request.RecipientPhone, out recipientPhone, out var recipientPhoneReason))
                errors["recipientPhone"] = recipientPhoneReason ?? "Geçerli 11 haneli TR telefon numarası girin.";

            if (!TryNormalizeValidEmail(request.RecipientEmail, out var normRecEmail, out var recipientEmailReason))
                errors["recipientEmail"] = recipientEmailReason ?? "Teslimat PIN kodunun gönderileceği geçerli alıcı e-postasını girin.";
            else
                recipientEmail = normRecEmail;

            if (!IsValidStreetAddress(request.StreetAddress ?? string.Empty, district, out var addressReason))
                errors["streetAddress"] = addressReason ?? "Mahalle, cadde/sokak ve bina numarasını yazın.";

            if (!IsValidConcreteContent(request.ContentDescription ?? string.Empty, out var contentReason))
                errors["contentDescription"] = contentReason ?? "Paketin içindeki somut ürünü belirtin.";
        }
        else
        {
            if (string.IsNullOrWhiteSpace(request.SenderName) || request.SenderName.Trim().Length < 2)
                errors["senderName"] = "Gönderici adı zorunludur.";
            if (string.IsNullOrWhiteSpace(request.RecipientName) || request.RecipientName.Trim().Length < 2)
                errors["recipientName"] = "Alıcı adı zorunludur.";
            if (string.IsNullOrWhiteSpace(request.StreetAddress) || request.StreetAddress.Trim().Length < 5)
                errors["streetAddress"] = "Açık adres en az 5 karakter olmalıdır.";
            if (string.IsNullOrWhiteSpace(request.ContentDescription) || request.ContentDescription.Trim().Length < 2)
                errors["contentDescription"] = "Ürün bilgisi zorunludur.";

            if (!string.IsNullOrWhiteSpace(request.SenderPhone) && TryNormalizeValidTurkishPhone(request.SenderPhone, out var normSender, out _))
                senderPhone = normSender;
            if (!string.IsNullOrWhiteSpace(request.RecipientPhone) && TryNormalizeValidTurkishPhone(request.RecipientPhone, out var normRec, out _))
                recipientPhone = normRec;
            if (!string.IsNullOrWhiteSpace(request.RecipientEmail))
            {
                if (TryNormalizeValidEmail(request.RecipientEmail, out var normStaffRecEmail, out var staffEmailErr))
                    recipientEmail = normStaffRecEmail;
                else
                    errors["recipientEmail"] = staffEmailErr ?? "Geçerli bir alıcı e-posta adresi girin.";
            }
        }

        var packageType = Enum.TryParse<PackageType>(request.PackageType, true, out var parsedPkg)
            ? parsedPkg
            : PackageType.Box;

        var pkgLimits = LogisticsEngine.GetPackageLimits(packageType);

        if (!LogisticsEngine.ValidatePackageSpecs(packageType, request.WeightKg, request.VolumetricWeight, out var weightErr, out var desiErr, out _))
        {
            if (weightErr != null)
                errors["weightKg"] = weightErr;
            if (desiErr != null)
                errors["volumetricWeight"] = desiErr;
        }

        return (
            errors,
            district,
            senderPhone,
            recipientPhone,
            recipientEmail,
            airCargoCode,
            packageType,
            Math.Round(Math.Clamp(request.WeightKg, pkgLimits.MinWeightKg, pkgLimits.MaxWeightKg), 2),
            Math.Round(Math.Clamp(request.VolumetricWeight, pkgLimits.MinDesi, pkgLimits.MaxDesi), 2));
    }

    private async Task<string> GenerateUniqueTrackingCodeAsync(CancellationToken ct)
    {
        string code;
        do
        {
            code = _logisticsEngine.GenerateTrackingCode();
        } while (await _context.Shipments.AnyAsync(s => s.TrackingCode == code, ct));
        return code;
    }

    private string GetClientIpAddress() =>
        HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";

    private int? ParseCurrentUserId() =>
        int.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var parsedUserId) ? parsedUserId : null;

    private static Dictionary<string, string> CollectManualXssErrors(ManualShipmentRequest request)
    {
        var xssErrors = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.SenderName))
            xssErrors["senderName"] = InputSecurityGuard.FieldRejectionHint;
        if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.SenderPhone))
            xssErrors["senderPhone"] = InputSecurityGuard.FieldRejectionHint;
        if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.RecipientName))
            xssErrors["recipientName"] = InputSecurityGuard.FieldRejectionHint;
        if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.RecipientPhone))
            xssErrors["recipientPhone"] = InputSecurityGuard.FieldRejectionHint;
        if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.RecipientEmail))
            xssErrors["recipientEmail"] = InputSecurityGuard.FieldRejectionHint;
        if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.StreetAddress))
            xssErrors["streetAddress"] = InputSecurityGuard.FieldRejectionHint;
        if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.ContentDescription))
            xssErrors["contentDescription"] = InputSecurityGuard.FieldRejectionHint;
        if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.CustomerNote))
            xssErrors["customerNote"] = InputSecurityGuard.FieldRejectionHint;
        if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.PickupAddress))
            xssErrors["pickupAddress"] = InputSecurityGuard.FieldRejectionHint;
        return xssErrors;
    }

    private static string MaskPersonOrCompanyName(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return "—";

        var words = Regex.Split(value.Trim(), @"\s+").Where(w => w.Length > 0);
        return string.Join(" ", words.Select(word =>
        {
            if (word.Length <= 1) return "*";
            if (word.Length == 2) return $"{word[0]}*";
            var maskLen = Math.Min(word.Length - 1, 5);
            return $"{word[0]}{new string('*', maskLen)}";
        }));
    }

    private static string NormalizeWhitespace(string value) =>
        Regex.Replace((value ?? string.Empty).Trim(), @"\s+", " ");

    private static string? CleanOptionalPhone(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
            return null;
        return TryNormalizeValidTurkishPhone(raw, out var formatted, out _) ? formatted : raw.Trim();
    }

    private static string? BuildCustomerWarningForManual(bool isFragile, bool isColdChain, string content)
    {
        var lower = content.ToLower(CultureInfo.GetCultureInfo("tr-TR"));
        if (Regex.IsMatch(lower, @"\b(laptop|bilgisayar|telefon|monitör|tablet|kamera|ekran|televizyon)\b"))
            return "Elektronik cihazlar sigortasız taşınmaktadır. Darbe emici orijinal veya korunaklı paketleme sorumluluğu göndericiye aittir.";

        if (isColdChain)
            return "Soğuk zincir gerektiren ürününüzün kuryeye teslim edilene kadar uygun ısı yalıtımlı ambalajda muhafaza edilmesini rica ederiz.";

        if (isFragile)
            return "Kırılgan ürününüzün darbe emici koruyucu ambalajla teslimata hazır hâle getirilmesini rica ederiz.";

        return null;
    }

    private static string BuildManualOperationNote(string? customerNote, bool isFragile, bool isExpress, bool isColdChain, string? airCargoCode)
    {
        var parts = new List<string> { "Manuel form talebi (adres ve ağırlık teyidi önerilir)." };
        if (isFragile) parts.Add("Kabulde kırılır etiketi yapıştırıp üstüne yük koymayın.");
        if (isColdChain) parts.Add("Frigorifik araç ısı kontrolü yapın.");
        if (isExpress) parts.Add("Ekspres öncelikli çıkış.");
        if (!string.IsNullOrWhiteSpace(airCargoCode)) parts.Add($"ADB → {airCargoCode} hava kargo aktarma etiketi hazırlayın.");
        if (!string.IsNullOrWhiteSpace(customerNote)) parts.Add($"Müşteri notu: {customerNote.Trim()}");
        return string.Join(" ", parts);
    }

    private static string? CleanAirCargoCode(string? raw)
    {
        var trimmed = (raw ?? string.Empty).Trim().ToUpperInvariant();
        return Regex.IsMatch(trimmed, "^[A-Z]{3}$") ? trimmed : null;
    }

    private static string GetAirCargoCityLabel(string? code) => (code ?? string.Empty).Trim().ToUpperInvariant() switch
    {
        "IST" => "İstanbul",
        "ESB" => "Ankara",
        "AYT" => "Antalya",
        "COV" => "Adana / Mersin",
        "TZX" => "Trabzon",
        "GZT" => "Gaziantep",
        "DIY" => "Diyarbakır",
        "ASR" => "Kayseri",
        "SZF" => "Samsun",
        "BJV" => "Muğla / Bodrum",
        "DLM" => "Muğla / Dalaman",
        "VAN" => "Van",
        "ERZ" => "Erzurum",
        _ => (code ?? string.Empty).Trim().ToUpperInvariant()
    };

    private static string FoldTurkishToAscii(string value, CultureInfo culture)
    {
        return value.ToLower(culture)
            .Replace('ç', 'c')
            .Replace('ğ', 'g')
            .Replace('ı', 'i')
            .Replace('ö', 'o')
            .Replace('ş', 's')
            .Replace('ü', 'u');
    }

    private static District? MatchDistrict(List<District> districts, string requestedDistrict, string? airCargoCode, CultureInfo culture)
    {
        District? district = null;
        if (!string.IsNullOrWhiteSpace(requestedDistrict))
        {
            var reqLower = requestedDistrict.ToLower(culture);
            var reqAscii = FoldTurkishToAscii(requestedDistrict, culture);

            district = districts.FirstOrDefault(d =>
                string.Equals(d.Name, requestedDistrict, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(FoldTurkishToAscii(d.Name, culture), reqAscii, StringComparison.Ordinal));

            district ??= districts.FirstOrDefault(d =>
                d.Name.ToLower(culture).Contains(reqLower) ||
                FoldTurkishToAscii(d.Name, culture).Contains(reqAscii));
        }
        if (district == null && airCargoCode != null)
        {
            district = districts.FirstOrDefault(d => d.Id == 19);
        }
        return district;
    }

    private static async Task<(MediaAttachment? Data, string? Error)> ReadAudioFileAsync(IFormFile file, CancellationToken ct)
    {
        if (file.Length == 0)
            return (null, "Boş ses dosyası yüklenemez.");

        if (file.Length > MaxAudioBytes)
            return (null, "Ses dosyası çok büyük. Maksimum sınır 15 MB.");

        var mime = GeminiService.NormalizeAudioMimeType(file.ContentType, file.FileName);
        if (mime == null)
            return (null, $"Desteklenmeyen ses biçimi: '{file.FileName}'. WEBM, OGG, MP3, WAV, M4A, AAC veya FLAC gönderin.");

        return (new MediaAttachment(await ReadFileBytesAsync(file, ct), mime, file.FileName), null);
    }

    private static async Task<byte[]> ReadFileBytesAsync(IFormFile file, CancellationToken ct)
    {
        using var stream = new MemoryStream((int)file.Length);
        await file.CopyToAsync(stream, ct);
        return stream.ToArray();
    }

    // GET: api/shipments/track/VL-7K9M2P4X
    [HttpGet("track/{trackingCode}")]
    [EnableRateLimiting("public-track")]
    public async Task<IActionResult> TrackShipment(string trackingCode, CancellationToken ct)
    {
        var normalizedCode = trackingCode.Trim().ToUpper();
        var shipment = await _context.Shipments
            .Include(s => s.District)
            .Include(s => s.OriginDistrict)
            .Include(s => s.DeliveryRoute).ThenInclude(r => r!.Vehicle)
            .Include(s => s.Events.OrderBy(e => e.Timestamp))
            .FirstOrDefaultAsync(s => s.TrackingCode == normalizedCode, ct);

        if (shipment == null)
            return NotFound(new { message = "Bu takip koduna ait gönderi bulunamadı." });

        var isRejected = shipment.Status == ShipmentStatus.Cancelled &&
                         string.Equals(shipment.SubmissionSource, "ManualRejected", StringComparison.OrdinalIgnoreCase);

        if (isRejected)
        {
            var rejectedAt = shipment.ApprovedAt ?? shipment.CreatedAt;
            if (rejectedAt < DateTime.UtcNow.AddHours(-PendingExpiryHours))
            {
                if (shipment.Events.Count > 0)
                    _context.ShipmentEvents.RemoveRange(shipment.Events);
                _context.Shipments.Remove(shipment);
                await _context.SaveChangesAsync(ct);
                return NotFound(new { message = "Bu takip koduna ait gönderi bulunamadı." });
            }
        }

        var rejectionNote = isRejected
            ? shipment.Events.LastOrDefault(e => e.Status == ShipmentStatus.Cancelled)?.Description
            : null;
        DateTime? retentionUntil = isRejected
            ? (shipment.ApprovedAt ?? shipment.CreatedAt).AddHours(PendingExpiryHours)
            : null;

        var isAirCargo = !string.IsNullOrWhiteSpace(shipment.AirCargoDestinationCode);
        var isHighSecurity = IsHighSecurityShipment(shipment);
        var effectiveStatus = (isAirCargo && shipment.Status == ShipmentStatus.OutForDelivery)
            ? ShipmentStatus.InTransit
            : shipment.Status;

        string? effectiveCustomerWarning = shipment.AiCustomerWarning;
        if (effectiveStatus == ShipmentStatus.Delivered || effectiveStatus == ShipmentStatus.Cancelled)
        {
            effectiveCustomerWarning = null;
        }
        else if (effectiveStatus != ShipmentStatus.PendingApproval && IsPreApprovalCustomerWarning(effectiveCustomerWarning))
        {
            effectiveCustomerWarning = null;
        }

        if (isHighSecurity)
        {
            return Ok(new
            {
                shipment.TrackingCode,
                SenderName = "Koruma Altında",
                RecipientName = "Koruma Altında",
                DistrictId = (int?)null,
                District = "Gizli",
                Corridor = "Gizli",
                Latitude = (double?)null,
                Longitude = (double?)null,
                ContentDescription = (string?)null,
                PackageType = shipment.PackageType.ToString(),
                shipment.WeightKg,
                shipment.VolumetricWeight,
                shipment.IsFragile,
                shipment.IsExpress,
                shipment.IsColdChain,
                shipment.AirCargoDestinationCode,
                IsAirCargo = isAirCargo,
                shipment.IsDoorPickup,
                OriginDistrict = (string?)null,
                shipment.IsPickedUp,
                shipment.DeliveryAttemptCount,
                shipment.IsAirportHandedOver,
                Fee = (decimal?)null,
                Status = effectiveStatus.ToString(),
                StatusCode = effectiveStatus == ShipmentStatus.PendingApproval ? 0 : (int)effectiveStatus,
                shipment.SubmissionSource,
                IsRejected = isRejected,
                RejectionNote = rejectionNote,
                RetentionUntil = retentionUntil,
                shipment.CreatedAt,
                EstimatedDeliveryAt = (DateTime?)null,
                AiCustomerWarning = effectiveCustomerWarning,
                AssignedVehicle = (string?)null,
                VehicleStatusLabel = "Velo35 Özel Sevk",
                IsHighSecurity = true,
                RequiresOtpVerification = true,
                HasRecipientEmail = !string.IsNullOrWhiteSpace(shipment.RecipientEmail),
                MaskedRecipientEmail = MaskEmailForPublic(shipment.RecipientEmail),
                Events = Array.Empty<object>()
            });
        }

        // Normal gönderilerde plaka/araç bilgisi YALNIZCA Dağıtımda (OutForDelivery) gösterilir
        var showPublicPlate = effectiveStatus == ShipmentStatus.OutForDelivery && !isAirCargo && shipment.DeliveryRoute?.Vehicle != null;
        var assignedVehicle = showPublicPlate
            ? $"{shipment.DeliveryRoute!.Vehicle.LicensePlate} ({shipment.DeliveryRoute.Vehicle.MakeModel})"
            : null;
        var vehicleStatusLabel = effectiveStatus == ShipmentStatus.Cancelled
            ? "—"
            : (effectiveStatus == ShipmentStatus.Delivered
                ? "Teslimat tamamlandı"
                : (isAirCargo && shipment.IsAirportHandedOver
                    ? "Hava Kargo Çözüm Ortağı"
                    : (isAirCargo && shipment.DeliveryRouteId != null
                        ? "Velo35 Havalimanı Transfer Aracı"
                        : (showPublicPlate
                            ? assignedVehicle!
                            : (effectiveStatus == ShipmentStatus.InTransit && shipment.DeliveryAttemptCount >= 2
                                ? "Konak Merkez Şube"
                                : "Atama bekleniyor")))));

        return Ok(new
        {
            shipment.TrackingCode,
            SenderName = MaskPersonOrCompanyName(shipment.SenderName),
            RecipientName = MaskPersonOrCompanyName(shipment.RecipientName),
            DistrictId = shipment.DistrictId,
            District = shipment.District.Name,
            Corridor = shipment.District.Corridor.ToString(),
            shipment.District.Latitude,
            shipment.District.Longitude,
            ContentDescription = (string?)null, // KVKK & güvenlik: hassas paket içeriği halka açık takip ucunda ifşa edilmez
            PackageType = shipment.PackageType.ToString(),
            shipment.WeightKg,
            shipment.VolumetricWeight,
            shipment.IsFragile,
            shipment.IsExpress,
            shipment.IsColdChain,
            shipment.AirCargoDestinationCode,
            IsAirCargo = isAirCargo,
            shipment.IsDoorPickup,
            shipment.OriginDistrictId,
            OriginDistrict = shipment.OriginDistrict?.Name,
            shipment.IsPickedUp,
            shipment.DeliveryAttemptCount,
            shipment.IsAirportHandedOver,
            shipment.Fee,
            Status = effectiveStatus.ToString(),
            StatusCode = effectiveStatus == ShipmentStatus.PendingApproval ? 0 : (int)effectiveStatus,
            shipment.SubmissionSource,
            IsRejected = isRejected,
            RejectionNote = rejectionNote,
            RetentionUntil = retentionUntil,
            shipment.CreatedAt,
            EstimatedDeliveryAt = effectiveStatus == ShipmentStatus.Cancelled ? (DateTime?)null : shipment.EstimatedDeliveryAt,
            AiCustomerWarning = effectiveCustomerWarning,
            AssignedVehicle = assignedVehicle,
            VehicleStatusLabel = vehicleStatusLabel,
            IsHighSecurity = false,
            RequiresOtpVerification = false,
            HasRecipientEmail = false,
            MaskedRecipientEmail = (string?)null,
            Events = shipment.Events.Select(e => new
            {
                Status = e.Status.ToString(),
                e.Description,
                e.Timestamp
            })
        });
    }

    // POST: api/shipments/track/VL-7K9M2P4X/request-otp (High-security tracking OTP via Brevo)
    [HttpPost("track/{trackingCode}/request-otp")]
    [EnableRateLimiting("public-track")]
    public async Task<IActionResult> RequestTrackingOtp(string trackingCode, CancellationToken ct)
    {
        var normalizedCode = trackingCode.Trim().ToUpperInvariant();
        var shipment = await _context.Shipments
            .FirstOrDefaultAsync(s => s.TrackingCode == normalizedCode, ct);

        if (shipment == null)
            return NotFound(new { message = "Bu takip koduna ait gönderi bulunamadı." });

        if (!IsHighSecurityShipment(shipment))
            return BadRequest(new { message = "Bu gönderi için ek doğrulama kodu gerekmemektedir." });

        if (string.IsNullOrWhiteSpace(shipment.RecipientEmail))
            return BadRequest(new { message = "Bu gönderide doğrulama kodu gönderilebilecek alıcı e-posta adresi tanımlı değil." });

        var now = DateTime.UtcNow;
        if (TrackingOtpStore.TryGetValue(normalizedCode, out var existing))
        {
            if (existing.LockedUntilUtc > now)
            {
                var remMin = Math.Max(1, (int)Math.Ceiling((existing.LockedUntilUtc - now).TotalMinutes));
                return StatusCode(StatusCodes.Status429TooManyRequests, new
                {
                    message = $"Çok fazla hatalı doğrulama denemesi yapıldı. Lütfen {remMin} dakika sonra tekrar deneyin."
                });
            }

            var elapsedSec = (now - existing.LastSentAtUtc).TotalSeconds;
            if (elapsedSec < TrackingOtpCooldownSeconds)
            {
                var waitSec = Math.Max(1, (int)Math.Ceiling(TrackingOtpCooldownSeconds - elapsedSec));
                return StatusCode(StatusCodes.Status429TooManyRequests, new
                {
                    message = $"Yeni kod istemek için lütfen {waitSec} saniye bekleyin.",
                    cooldownRemaining = waitSec
                });
            }
        }

        var otpCode = RandomNumberGenerator.GetInt32(100000, 1000000).ToString("D6");
        var (sent, sendError) = await _emailService.SendTrackingOtpEmailAsync(shipment, otpCode, TrackingOtpValidMinutes, ct);
        if (!sent)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new
            {
                message = $"Doğrulama e-postası şu an gönderilemedi ({sendError ?? "servis geçici olarak ulaşılamaz"}). Lütfen biraz sonra tekrar deneyin."
            });
        }

        TrackingOtpStore[normalizedCode] = (otpCode, now.AddMinutes(TrackingOtpValidMinutes), now, 0, DateTime.MinValue);

        var masked = MaskEmailForPublic(shipment.RecipientEmail);
        return Ok(new
        {
            message = $"6 haneli doğrulama kodu {masked} adresine gönderildi.",
            maskedEmail = masked,
            expiresInSeconds = TrackingOtpValidMinutes * 60,
            cooldownSeconds = TrackingOtpCooldownSeconds
        });
    }

    // POST: api/shipments/track/VL-7K9M2P4X/verify-otp (Verify single-use OTP and return sanitized tracking details)
    [HttpPost("track/{trackingCode}/verify-otp")]
    [EnableRateLimiting("public-track")]
    public async Task<IActionResult> VerifyTrackingOtp(string trackingCode, [FromBody] VerifyTrackingOtpRequest? request, CancellationToken ct)
    {
        var normalizedCode = trackingCode.Trim().ToUpperInvariant();
        var enteredOtp = (request?.Otp ?? string.Empty).Trim();
        if (!Regex.IsMatch(enteredOtp, @"^\d{6}$"))
            return BadRequest(new { message = "Lütfen e-postanıza gelen 6 haneli doğrulama kodunu girin." });

        var now = DateTime.UtcNow;
        if (!TrackingOtpStore.TryGetValue(normalizedCode, out var entry))
            return BadRequest(new { message = "Aktif bir doğrulama kodu bulunamadı. Önce yeni kod isteyin." });

        if (entry.LockedUntilUtc > now)
        {
            var remMin = Math.Max(1, (int)Math.Ceiling((entry.LockedUntilUtc - now).TotalMinutes));
            return StatusCode(StatusCodes.Status429TooManyRequests, new
            {
                message = $"Çok fazla hatalı deneme yapıldı. Lütfen {remMin} dakika sonra tekrar deneyin."
            });
        }

        if (entry.ExpiresAtUtc <= now)
        {
            TrackingOtpStore.TryRemove(normalizedCode, out _);
            return BadRequest(new { message = "Doğrulama kodunun süresi doldu. Lütfen yeni kod isteyin." });
        }

        var expectedBytes = System.Text.Encoding.UTF8.GetBytes(entry.Code);
        var enteredBytes = System.Text.Encoding.UTF8.GetBytes(enteredOtp);
        var matched = CryptographicOperations.FixedTimeEquals(expectedBytes, enteredBytes);
        if (!matched)
        {
            var nextFailures = entry.FailedAttempts + 1;
            var lockUntil = nextFailures >= TrackingOtpMaxFailedAttempts
                ? now.AddMinutes(TrackingOtpLockoutMinutes)
                : DateTime.MinValue;
            TrackingOtpStore[normalizedCode] = (entry.Code, entry.ExpiresAtUtc, entry.LastSentAtUtc, nextFailures, lockUntil);

            if (nextFailures >= TrackingOtpMaxFailedAttempts)
            {
                return StatusCode(StatusCodes.Status429TooManyRequests, new
                {
                    message = $"Art arda {TrackingOtpMaxFailedAttempts} kez hatalı kod girildi. Güvenlik nedeniyle {TrackingOtpLockoutMinutes} dakika kilitlendi."
                });
            }

            return BadRequest(new { message = $"Doğrulama kodu hatalı. (Kalan deneme: {TrackingOtpMaxFailedAttempts - nextFailures})" });
        }

        TrackingOtpStore.TryRemove(normalizedCode, out _);

        var shipment = await _context.Shipments
            .Include(s => s.District)
            .Include(s => s.OriginDistrict)
            .Include(s => s.Events.OrderBy(e => e.Timestamp))
            .FirstOrDefaultAsync(s => s.TrackingCode == normalizedCode, ct);

        if (shipment == null)
            return NotFound(new { message = "Bu takip koduna ait gönderi bulunamadı." });

        var isAirCargo = !string.IsNullOrWhiteSpace(shipment.AirCargoDestinationCode);
        var effectiveStatus = (isAirCargo && shipment.Status == ShipmentStatus.OutForDelivery)
            ? ShipmentStatus.InTransit
            : shipment.Status;
        var isRejected = shipment.Status == ShipmentStatus.Cancelled &&
                         string.Equals(shipment.SubmissionSource, "ManualRejected", StringComparison.OrdinalIgnoreCase);
        var rejectionNote = isRejected
            ? shipment.Events.LastOrDefault(e => e.Status == ShipmentStatus.Cancelled)?.Description
            : null;
        string? effectiveCustomerWarning = (effectiveStatus == ShipmentStatus.Delivered || effectiveStatus == ShipmentStatus.Cancelled ||
            (effectiveStatus != ShipmentStatus.PendingApproval && IsPreApprovalCustomerWarning(shipment.AiCustomerWarning)))
            ? null
            : shipment.AiCustomerWarning;

        return Ok(new
        {
            shipment.TrackingCode,
            SenderName = MaskPersonOrCompanyName(shipment.SenderName),
            RecipientName = MaskPersonOrCompanyName(shipment.RecipientName),
            DistrictId = shipment.DistrictId,
            District = shipment.District.Name,
            Corridor = shipment.District.Corridor.ToString(),
            Latitude = (double?)null,
            Longitude = (double?)null,
            ContentDescription = (string?)null,
            PackageType = shipment.PackageType.ToString(),
            shipment.WeightKg,
            shipment.VolumetricWeight,
            shipment.IsFragile,
            shipment.IsExpress,
            shipment.IsColdChain,
            shipment.AirCargoDestinationCode,
            IsAirCargo = isAirCargo,
            shipment.IsDoorPickup,
            OriginDistrict = shipment.OriginDistrict?.Name,
            shipment.IsPickedUp,
            shipment.DeliveryAttemptCount,
            shipment.IsAirportHandedOver,
            shipment.Fee,
            Status = effectiveStatus.ToString(),
            StatusCode = effectiveStatus == ShipmentStatus.PendingApproval ? 0 : (int)effectiveStatus,
            shipment.SubmissionSource,
            IsRejected = isRejected,
            RejectionNote = rejectionNote,
            shipment.CreatedAt,
            EstimatedDeliveryAt = effectiveStatus == ShipmentStatus.Cancelled ? (DateTime?)null : shipment.EstimatedDeliveryAt,
            AiCustomerWarning = effectiveCustomerWarning,
            AssignedVehicle = (string?)null,
            VehicleStatusLabel = "Velo35 Özel Sevk",
            IsHighSecurity = true,
            RequiresOtpVerification = false,
            HasRecipientEmail = true,
            MaskedRecipientEmail = MaskEmailForPublic(shipment.RecipientEmail),
            Events = shipment.Events.Select(e => new
            {
                Status = e.Status.ToString(),
                Description = SanitizeHighSecurityEventDescription(e.Description),
                e.Timestamp
            })
        });
    }

    // GET: api/shipments
    [Authorize(Roles = "Admin,Staff")]
    [HttpGet]
    public async Task<IActionResult> GetShipments(
        [FromQuery] string? status,
        [FromQuery] string? corridor,
        [FromQuery] string? search)
    {
        var query = _context.Shipments
            .Include(s => s.District)
            .Include(s => s.OriginDistrict)
            .Include(s => s.DeliveryRoute).ThenInclude(r => r!.Vehicle)
            .AsQueryable();

        if (!string.IsNullOrWhiteSpace(status) &&
            Enum.TryParse<ShipmentStatus>(status, true, out var parsedStatus) &&
            Enum.IsDefined(typeof(ShipmentStatus), parsedStatus))
            query = query.Where(s => s.Status == parsedStatus);

        if (!string.IsNullOrWhiteSpace(corridor) &&
            Enum.TryParse<CorridorType>(corridor, true, out var parsedCorridor) &&
            Enum.IsDefined(typeof(CorridorType), parsedCorridor))
            query = query.Where(s => s.District.Corridor == parsedCorridor);

        var isAdmin = User.IsInRole("Admin");

        var shipments = await query
            .OrderByDescending(s => s.Status == ShipmentStatus.PendingApproval)
            .ThenByDescending(s => s.CreatedAt)
            .Select(s => new
            {
                s.Id,
                s.TrackingCode,
                // Güvenlik: Teslimat PIN kodu yalnızca alıcıya e-posta ile iletilir; panel API'sinde yalnızca Admin override için erişilebilir
                DeliveryPin = isAdmin ? s.DeliveryPin : null,
                HasDeliveryPin = !string.IsNullOrWhiteSpace(s.DeliveryPin) && s.DeliveryPin != "----",
                s.SenderName,
                s.SenderPhone,
                s.RecipientName,
                s.RecipientPhone,
                s.RecipientEmail,
                s.PinEmailSentAt,
                s.DistrictId,
                District = s.District.Name,
                Corridor = s.District.Corridor.ToString(),
                s.StreetAddress,
                s.ContentDescription,
                PackageType = s.PackageType.ToString(),
                s.WeightKg,
                s.VolumetricWeight,
                s.IsFragile,
                s.IsExpress,
                s.IsColdChain,
                s.AirCargoDestinationCode,
                s.IsDoorPickup,
                s.OriginDistrictId,
                OriginDistrict = s.OriginDistrict != null ? s.OriginDistrict.Name : null,
                s.PickupAddress,
                s.IsPickedUp,
                s.DeliveryAttemptCount,
                s.IsAirportHandedOver,
                s.Fee,
                Status = s.Status.ToString(),
                s.SubmissionSource,
                s.RequesterIp,
                s.ApprovedAt,
                s.AiCustomerWarning,
                s.AiOperationNote,
                DispatchCode = s.DeliveryRoute != null ? s.DeliveryRoute.DispatchCode : null,
                VehiclePlate = s.DeliveryRoute != null ? s.DeliveryRoute.Vehicle.LicensePlate : null,
                s.CreatedAt,
                s.EstimatedDeliveryAt
            })
            .ToListAsync();

        // SQLite yerleşik lower() yalnızca ASCII harfleri küçülttüğü için Türkçe (Ç, Ğ, İ, Ö, Ş, Ü) aramayı bellek içi tr-TR + ASCII katlama ile uygula
        if (!string.IsNullOrWhiteSpace(search))
        {
            var trCulture = CultureInfo.GetCultureInfo("tr-TR");
            var trimmedSearch = search.Trim();
            var trTerm = trimmedSearch.ToLower(trCulture);
            var asciiTerm = FoldTurkishToAscii(trimmedSearch, trCulture);

            bool Matches(string? value)
            {
                if (string.IsNullOrWhiteSpace(value)) return false;
                return value.ToLower(trCulture).Contains(trTerm, StringComparison.Ordinal) ||
                       FoldTurkishToAscii(value, trCulture).Contains(asciiTerm, StringComparison.Ordinal);
            }

            shipments = shipments.Where(s =>
                Matches(s.TrackingCode) ||
                Matches(s.SenderName) ||
                Matches(s.RecipientName) ||
                Matches(s.RecipientEmail) ||
                Matches(s.StreetAddress) ||
                Matches(s.ContentDescription) ||
                Matches(s.District) ||
                Matches(s.RecipientPhone) ||
                Matches(s.SenderPhone)).ToList();
        }

        return Ok(shipments);
    }

    // GET: api/shipments/lookup/VL-7K9M2P4X (Admin & Staff — şube bankosu hızlı barkod / VL kodu sorgusu)
    [Authorize(Roles = "Admin,Staff")]
    [HttpGet("lookup/{code}")]
    public async Task<IActionResult> LookupShipmentForCounter(string code, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(code) || InputSecurityGuard.ContainsUnsafeMarkupOrScript(code))
            return BadRequest(new { message = "Geçerli bir takip kodu veya barkod okutun." });

        var cleaned = Regex.Replace(code.Trim().ToUpperInvariant(), @"\s+", "");
        var normalized = cleaned.StartsWith("VL-", StringComparison.Ordinal)
            ? cleaned
            : (cleaned.StartsWith("VL", StringComparison.Ordinal) && cleaned.Length > 4
                ? $"VL-{cleaned[2..]}"
                : $"VL-{cleaned}");

        var baseQuery = _context.Shipments
            .Include(s => s.District)
            .Include(s => s.OriginDistrict)
            .Include(s => s.DeliveryRoute).ThenInclude(r => r!.Vehicle)
            .Include(s => s.Events.OrderByDescending(e => e.Timestamp))
            .AsQueryable();

        var shipment = await baseQuery.FirstOrDefaultAsync(
            s => s.TrackingCode == cleaned || s.TrackingCode == normalized,
            ct);

        if (shipment == null && cleaned.Length >= 4)
        {
            var suffixMatches = await baseQuery
                .Where(s => s.TrackingCode.EndsWith(cleaned))
                .Take(2)
                .ToListAsync(ct);

            if (suffixMatches.Count == 1)
                shipment = suffixMatches[0];
        }

        if (shipment == null)
            return NotFound(new { message = $"'{cleaned}' koduna ait gönderi bulunamadı." });

        var isAdmin = User.IsInRole("Admin");

        return Ok(new
        {
            shipment.Id,
            shipment.TrackingCode,
            DeliveryPin = isAdmin ? shipment.DeliveryPin : null,
            HasDeliveryPin = !string.IsNullOrWhiteSpace(shipment.DeliveryPin) && shipment.DeliveryPin != "----",
            shipment.SenderName,
            shipment.SenderPhone,
            shipment.RecipientName,
            shipment.RecipientPhone,
            shipment.RecipientEmail,
            shipment.PinEmailSentAt,
            shipment.DistrictId,
            District = shipment.District.Name,
            Corridor = shipment.District.Corridor.ToString(),
            shipment.StreetAddress,
            shipment.ContentDescription,
            PackageType = shipment.PackageType.ToString(),
            shipment.WeightKg,
            shipment.VolumetricWeight,
            shipment.IsFragile,
            shipment.IsExpress,
            shipment.IsColdChain,
            shipment.AirCargoDestinationCode,
            shipment.IsDoorPickup,
            shipment.OriginDistrictId,
            OriginDistrict = shipment.OriginDistrict?.Name,
            shipment.PickupAddress,
            shipment.IsPickedUp,
            shipment.DeliveryAttemptCount,
            shipment.IsAirportHandedOver,
            shipment.Fee,
            Status = shipment.Status.ToString(),
            shipment.SubmissionSource,
            shipment.RequesterIp,
            shipment.ApprovedAt,
            shipment.AiCustomerWarning,
            shipment.AiOperationNote,
            DispatchCode = shipment.DeliveryRoute?.DispatchCode,
            VehiclePlate = shipment.DeliveryRoute?.Vehicle?.LicensePlate,
            shipment.CreatedAt,
            shipment.EstimatedDeliveryAt,
            Events = shipment.Events.Take(8).Select(e => new
            {
                Status = e.Status.ToString(),
                e.Description,
                e.Timestamp
            }).ToList()
        });
    }

    // PATCH: api/shipments/5/branch-intake (Admin & Staff — şube bankosunda fiziksel kabul + opsiyonel tartım)
    [Authorize(Roles = "Admin,Staff")]
    [HttpPatch("{id}/branch-intake")]
    public async Task<IActionResult> ConfirmBranchIntake(int id, [FromBody] BranchIntakeRequest? request, CancellationToken ct)
    {
        if (request != null && InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.Note))
            return BadRequest(new { message = InputSecurityGuard.DefaultRejectionMessage });

        var shipment = await _context.Shipments
            .Include(s => s.District)
            .Include(s => s.OriginDistrict)
            .Include(s => s.DeliveryRoute)
            .FirstOrDefaultAsync(s => s.Id == id, ct);

        if (shipment == null)
            return NotFound(new { message = "Kargo bulunamadı." });

        if (shipment.Status == ShipmentStatus.PendingApproval)
            return BadRequest(new { message = "Bu gönderi onayınızı bekliyor. Önce 'İncele & Onayla' işlemiyle onaylayın." });

        if (shipment.Status != ShipmentStatus.Received)
            return BadRequest(new { message = "Şube fiziksel kabulü yalnızca 'Alındı / Ön Kayıt' aşamasındaki gönderilerde yapılabilir." });

        var oldWeight = shipment.WeightKg;
        var oldDesi = shipment.VolumetricWeight;
        var oldPkg = shipment.PackageType;
        var oldFee = shipment.Fee;
        var specChanged = false;

        if (request != null && (request.WeightKg.HasValue || request.VolumetricWeight.HasValue || !string.IsNullOrWhiteSpace(request.PackageType)))
        {
            var nextPkg = !string.IsNullOrWhiteSpace(request.PackageType) &&
                          Enum.TryParse<PackageType>(request.PackageType, true, out var parsedPkg) &&
                          Enum.IsDefined(typeof(PackageType), parsedPkg)
                ? parsedPkg
                : shipment.PackageType;

            var newWeight = Math.Round(request.WeightKg ?? shipment.WeightKg, 2);
            var newDesi = Math.Round(request.VolumetricWeight ?? shipment.VolumetricWeight, 2);

            if (!LogisticsEngine.ValidatePackageSpecs(nextPkg, newWeight, newDesi, out _, out _, out var specError))
                return BadRequest(new { message = specError });

            if (nextPkg != oldPkg || Math.Abs(newWeight - oldWeight) >= 0.01 || Math.Abs(newDesi - oldDesi) >= 0.01)
            {
                specChanged = true;
                shipment.PackageType = nextPkg;
                shipment.WeightKg = newWeight;
                shipment.VolumetricWeight = newDesi;
            }
        }

        var wasAlreadyReceivedPhysically = shipment.IsPickedUp;
        shipment.IsPickedUp = true;

        var convertedFromDoorPickup = false;
        if (shipment.IsDoorPickup && !wasAlreadyReceivedPhysically)
        {
            convertedFromDoorPickup = true;
            shipment.IsDoorPickup = false;
            shipment.OriginDistrictId = null;
            shipment.OriginDistrict = null;
            shipment.PickupAddress = null;
            specChanged = true;
        }

        if (IsPreApprovalCustomerWarning(shipment.AiCustomerWarning))
            shipment.AiCustomerWarning = null;
        if (IsPreApprovalOperationNote(shipment.AiOperationNote))
            shipment.AiOperationNote = "6136/2521 şube fiziki ve ruhsat kontrolü tamamlandı; teslimatta alıcı kimlik ve PIN teyidi yapılır.";

        if (specChanged)
        {
            shipment.Fee = _logisticsEngine.CalculateFee(
                shipment.District,
                shipment.WeightKg,
                shipment.VolumetricWeight,
                shipment.IsFragile,
                shipment.IsExpress,
                shipment.IsColdChain,
                shipment.AirCargoDestinationCode,
                shipment.PackageType,
                shipment.IsDoorPickup,
                shipment.OriginDistrict,
                IsHighSecurityShipment(shipment));
        }

        // Fiziksel kabul anında tahmini teslimat süresini güncel zamana göre tazele
        shipment.EstimatedDeliveryAt = _logisticsEngine.CalculateEstimatedDelivery(
            shipment.District,
            shipment.IsExpress,
            shipment.PackageType,
            shipment.WeightKg,
            shipment.VolumetricWeight,
            shipment.IsColdChain,
            shipment.AirCargoDestinationCode,
            shipment.IsDoorPickup,
            shipment.OriginDistrict);

        var noteSuffix = string.IsNullOrWhiteSpace(request?.Note) ? "" : $" Not: {request!.Note!.Trim()}";
        string eventDesc;
        if (!wasAlreadyReceivedPhysically && convertedFromDoorPickup)
        {
            eventDesc = $"Kapıdan alım kaydı şube bankosunda fiziksel olarak teslim alındı (alım ücreti düşüldü; Ücret: {oldFee:F2} ₺ → {shipment.Fee:F2} ₺). Dağıtım havuzuna dahil edildi.{noteSuffix}";
        }
        else if (!wasAlreadyReceivedPhysically && specChanged)
        {
            eventDesc = $"Gönderi şube bankosunda fiziksel olarak teslim alındı ve kabul tartımı güncellendi: {oldWeight:0.##} kg / {oldDesi:0.##} desi → {shipment.WeightKg:0.##} kg / {shipment.VolumetricWeight:0.##} desi (Ücret: {oldFee:F2} ₺ → {shipment.Fee:F2} ₺). Dağıtım havuzuna dahil edildi.{noteSuffix}";
        }
        else if (!wasAlreadyReceivedPhysically)
        {
            eventDesc = $"Gönderi şube bankosunda barkod/kod ile fiziksel olarak teslim alındı ve dağıtım havuzuna dahil edildi.{noteSuffix}";
        }
        else if (specChanged)
        {
            eventDesc = $"Şube kabul tartımı güncellendi: {oldWeight:0.##} kg / {oldDesi:0.##} desi → {shipment.WeightKg:0.##} kg / {shipment.VolumetricWeight:0.##} desi (Ücret: {oldFee:F2} ₺ → {shipment.Fee:F2} ₺).{noteSuffix}";
        }
        else
        {
            eventDesc = $"Şube bankosunda paket kontrol edildi (zaten dağıtım havuzunda).{noteSuffix}";
        }

        _context.ShipmentEvents.Add(new ShipmentEvent
        {
            ShipmentOrderId = shipment.Id,
            Status = shipment.Status,
            Description = eventDesc,
            PerformedByUserId = ParseCurrentUserId()
        });

        await _context.SaveChangesAsync(ct);

        var createdEmailSent = false;
        if (!wasAlreadyReceivedPhysically && !string.IsNullOrWhiteSpace(shipment.RecipientEmail))
        {
            var (sent, _) = await _emailService.SendShipmentCreatedEmailAsync(shipment, shipment.District.Name, ct);
            createdEmailSent = sent;
        }

        var intakeEmailSuffix = !wasAlreadyReceivedPhysically && createdEmailSent
            ? $" Alıcıya ({shipment.RecipientEmail}) kargoya verildi e-postası gönderildi."
            : string.Empty;

        return Ok(new
        {
            message = !wasAlreadyReceivedPhysically
                ? $"{shipment.TrackingCode} şubede fiziksel olarak teslim alındı ve dağıtım havuzuna eklendi (Ücret: {shipment.Fee:F2} ₺).{intakeEmailSuffix}"
                : $"{shipment.TrackingCode} tartım/kabul bilgileri güncellendi (Ücret: {shipment.Fee:F2} ₺).",
            shipment.Id,
            shipment.TrackingCode,
            IsPickedUp = shipment.IsPickedUp,
            CreatedEmailSent = createdEmailSent,
            PackageType = shipment.PackageType.ToString(),
            shipment.WeightKg,
            shipment.VolumetricWeight,
            OldFee = oldFee,
            shipment.Fee,
            shipment.EstimatedDeliveryAt
        });
    }

    // PATCH: api/shipments/5/branch-deliver (Admin & Staff — 2/2 şube rafından PIN doğrulamalı elden teslim)
    [Authorize(Roles = "Admin,Staff")]
    [HttpPatch("{id}/branch-deliver")]
    public async Task<IActionResult> DeliverFromBranchCounter(int id, [FromBody] BranchDeliverRequest? request, CancellationToken ct)
    {
        if (request != null && InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.Note))
            return BadRequest(new { message = InputSecurityGuard.DefaultRejectionMessage });

        var shipment = await _context.Shipments
            .Include(s => s.District)
            .FirstOrDefaultAsync(s => s.Id == id, ct);

        if (shipment == null)
            return NotFound(new { message = "Kargo bulunamadı." });

        var isAdmin = User.IsInRole("Admin");

        // Şube bankosundan elden teslim yalnızca 2 başarısız dağıtım sonrası rafta bekleyen gönderilerde açılır
        if (shipment.Status != ShipmentStatus.InTransit ||
            shipment.DeliveryRouteId != null ||
            shipment.IsAirportHandedOver ||
            shipment.DeliveryAttemptCount < 2)
        {
            return BadRequest(new { message = "Şubeden elden teslim yalnızca 2 başarısız dağıtım sonrası şubede beklemeye alınan gönderilerde yapılabilir." });
        }

        var hasValidPin = !string.IsNullOrWhiteSpace(shipment.DeliveryPin) && shipment.DeliveryPin != "----";
        var trimmedPin = request?.DeliveryPin?.Trim();

        if (!isAdmin && (!hasValidPin || string.IsNullOrWhiteSpace(trimmedPin)))
            return BadRequest(new { message = "Şubeden elden teslim için alıcının 4 haneli teslimat PIN kodunu girin." });

        var usedAdminOverride = false;
        if (!string.IsNullOrWhiteSpace(trimmedPin) && hasValidPin)
        {
            if (PinFailureTracker.TryGetValue(shipment.Id, out var lockState) && lockState.LockedUntilUtc > DateTime.UtcNow)
            {
                var remainingMinutes = Math.Max(1, (int)Math.Ceiling((lockState.LockedUntilUtc - DateTime.UtcNow).TotalMinutes));
                return StatusCode(StatusCodes.Status429TooManyRequests, new
                {
                    message = $"Bu kargo için çok fazla hatalı PIN denemesi yapıldı. Güvenlik nedeniyle {remainingMinutes} dakika sonra tekrar deneyin."
                });
            }

            if (trimmedPin != shipment.DeliveryPin)
            {
                var updated = PinFailureTracker.AddOrUpdate(
                    shipment.Id,
                    _ => (1, DateTime.MinValue),
                    (_, prev) =>
                    {
                        var count = prev.LockedUntilUtc <= DateTime.UtcNow && prev.Failures >= MaxFailedPinAttempts
                            ? 1
                            : prev.Failures + 1;
                        var lockUntil = count >= MaxFailedPinAttempts
                            ? DateTime.UtcNow.AddMinutes(PinLockoutMinutes)
                            : DateTime.MinValue;
                        return (count, lockUntil);
                    });

                if (updated.Failures >= MaxFailedPinAttempts)
                {
                    return StatusCode(StatusCodes.Status429TooManyRequests, new
                    {
                        message = $"Art arda {MaxFailedPinAttempts} kez hatalı PIN girildi. Bu kargonun teslimat PIN doğrulaması {PinLockoutMinutes} dakika kilitlendi."
                    });
                }

                return BadRequest(new { message = $"Teslimat PIN kodu hatalı. (Kalan deneme: {MaxFailedPinAttempts - updated.Failures})" });
            }

            PinFailureTracker.TryRemove(shipment.Id, out _);
        }
        else if (isAdmin)
        {
            usedAdminOverride = true;
        }

        shipment.Status = ShipmentStatus.Delivered;
        var noteSuffix = string.IsNullOrWhiteSpace(request?.Note) ? "" : $" Not: {request!.Note!.Trim()}";
        _context.ShipmentEvents.Add(new ShipmentEvent
        {
            ShipmentOrderId = shipment.Id,
            Status = ShipmentStatus.Delivered,
            Description = usedAdminOverride
                ? $"Gönderi şube bankosundan alıcıya elden teslim edildi (Yönetici manuel teslim onayı).{noteSuffix}"
                : $"Gönderi şube bankosundan 4 haneli PIN doğrulaması ile alıcıya elden teslim edildi.{noteSuffix}",
            PerformedByUserId = ParseCurrentUserId()
        });

        await _context.SaveChangesAsync(ct);

        return Ok(new
        {
            message = $"{shipment.TrackingCode} şube bankosundan alıcıya teslim edildi.",
            shipment.Id,
            shipment.TrackingCode,
            Status = shipment.Status.ToString()
        });
    }

    // PATCH: api/shipments/5/status
    [Authorize(Roles = "Admin,Staff,Courier")]
    [HttpPatch("{id}/status")]
    public async Task<IActionResult> UpdateStatus(int id, [FromBody] UpdateStatusRequest request, CancellationToken ct)
    {
        if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.Description))
            return BadRequest(new { message = InputSecurityGuard.DefaultRejectionMessage });

        var shipment = await _context.Shipments
            .Include(s => s.District)
            .Include(s => s.DeliveryRoute)
            .FirstOrDefaultAsync(s => s.Id == id, ct);
        if (shipment == null)
            return NotFound(new { message = "Kargo bulunamadı." });

        if (!Enum.TryParse<ShipmentStatus>(request.NewStatus, true, out var newStatus) ||
            !Enum.IsDefined(typeof(ShipmentStatus), newStatus))
            return BadRequest(new { message = "Geçersiz kargo durumu." });

        int? userId = ParseCurrentUserId();
        var isCourier = User.IsInRole("Courier");
        var isAdmin = User.IsInRole("Admin");

        if (isCourier)
        {
            if (shipment.DeliveryRoute == null || shipment.DeliveryRoute.AssignedCourierId != userId)
                return StatusCode(StatusCodes.Status403Forbidden, new { message = "Bu gönderi size atanmış bir sefere ait değil." });

            if (newStatus != ShipmentStatus.Delivered && newStatus != ShipmentStatus.InTransit)
                return BadRequest(new { message = "Dağıtıcı yalnızca 'Teslim Edildi' veya 'Şubeye İade / Havalimanı Devri' durumuna geçebilir." });

            if (newStatus == ShipmentStatus.Delivered && !string.IsNullOrWhiteSpace(shipment.AirCargoDestinationCode))
                return BadRequest(new { message = "Şehir dışı hava kargo gönderileri alıcıya değil ADB Havalimanı Kargo Terminaline devredilir. 'Havalimanına Devret' seçeneğini kullanın." });
        }

        // Şube personeli (Staff) kapıda müşteri teslimatı (Delivered) yapamaz; teslimat sahada kurye PIN'i veya Admin override ile yapılır
        if (!isAdmin && !isCourier && newStatus == ShipmentStatus.Delivered)
        {
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "Kapıda teslimat onayı yalnızca dağıtıcı (PIN doğrulamasıyla) veya yönetici tarafından yapılabilir." });
        }

        bool isAirportHandover = request.IsAirportHandover &&
                                 newStatus == ShipmentStatus.InTransit &&
                                 !string.IsNullOrWhiteSpace(shipment.AirCargoDestinationCode);

        if (shipment.Status == ShipmentStatus.PendingApproval && newStatus != ShipmentStatus.Cancelled)
        {
            return BadRequest(new { message = "Bu gönderi onayınızı bekliyor. Önce 'İncele & Onayla' işlemiyle onaylayın." });
        }

        if (newStatus == ShipmentStatus.PendingApproval && shipment.Status != ShipmentStatus.PendingApproval)
        {
            return BadRequest(new { message = "Onaylanmış gönderi tekrar 'Onay Bekliyor' durumuna alınamaz." });
        }

        // İptal edilmiş veya reddedilmiş gönderiyi personel yeniden açamaz
        if (shipment.Status == ShipmentStatus.Cancelled && newStatus != ShipmentStatus.Cancelled)
        {
            if (!isAdmin)
                return StatusCode(StatusCodes.Status403Forbidden, new { message = "İptal edilmiş veya reddedilmiş bir gönderi yalnızca yönetici tarafından yeniden açılabilir." });
        }

        // Teslim edilmiş gönderi yalnızca yönetici tarafından geri alınabilir
        if (shipment.Status == ShipmentStatus.Delivered && newStatus != ShipmentStatus.Delivered && !isAdmin)
        {
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "Teslim edilmiş gönderinin durumu yalnızca yönetici tarafından değiştirilebilir." });
        }

        // Rotası/aracı olmayan veya tamamlanmış sefere bağlı kargo doğrudan 'Dağıtımda' yapılamaz
        if (newStatus == ShipmentStatus.OutForDelivery && !string.IsNullOrWhiteSpace(shipment.AirCargoDestinationCode))
        {
            return BadRequest(new { message = "Hava kargo gönderileri 'Dağıtımda' statüsüne alınamaz; ADB Havalimanı Kargo Terminaline sevk süresince 'Aktarmada' olarak takip edilir." });
        }

        if (isCourier && newStatus == ShipmentStatus.InTransit && !isAirportHandover && !string.IsNullOrWhiteSpace(shipment.AirCargoDestinationCode))
        {
            return BadRequest(new { message = "Hava kargo gönderilerinde alıcıya ulaşılamadı işlemi yapılamaz; ADB Havalimanı Kargo Terminaline devir işlemini kullanın." });
        }

        if (newStatus == ShipmentStatus.OutForDelivery &&
            (shipment.DeliveryRouteId == null || shipment.DeliveryRoute == null || shipment.DeliveryRoute.IsCompleted))
        {
            return BadRequest(new { message = "Aktif bir sefere atanmamış veya seferi tamamlanmış bir kargo doğrudan 'Dağıtımda' yapılamaz. Lütfen Rotalar sekmesinden yeni sefer oluşturun." });
        }

        var shouldSendDispatchPinEmail = false;
        var regeneratedPinOnDispatch = false;
        if (newStatus == ShipmentStatus.OutForDelivery && shipment.Status != ShipmentStatus.OutForDelivery)
        {
            // Seçenek B: Kargo dağıtıma geçtiği her seferde taze 4 haneli PIN üretilip alıcıya gönderilir
            var hadPin = !string.IsNullOrWhiteSpace(shipment.DeliveryPin) && shipment.DeliveryPin != "----";
            shipment.DeliveryPin = _logisticsEngine.GenerateDeliveryPin();
            PinFailureTracker.TryRemove(shipment.Id, out _);
            regeneratedPinOnDispatch = hadPin;
            shouldSendDispatchPinEmail = true;
        }

        var adminPinOverride = false;
        if (newStatus == ShipmentStatus.Delivered)
        {
            var hasValidPin = !string.IsNullOrWhiteSpace(shipment.DeliveryPin) && shipment.DeliveryPin != "----";
            if (!isAdmin && !hasValidPin)
                return BadRequest(new { message = "Bu gönderi henüz dağıtıma çıkmadığı için teslimat PIN kodu üretilmedi. Önce dağıtım rotasına alın veya yöneticiden PIN gönderimi isteyin." });

            var trimmedPin = request.DeliveryPin?.Trim();

            if (!isAdmin && string.IsNullOrWhiteSpace(trimmedPin))
                return BadRequest(new { message = "Teslimatı tamamlamak için müşterinin 4 haneli teslimat PIN kodunu girin." });

            if (!string.IsNullOrWhiteSpace(trimmedPin) && hasValidPin)
            {
                // Kargo bazlı hatalı PIN kilidi (brute-force koruması)
                if (PinFailureTracker.TryGetValue(shipment.Id, out var lockState) && lockState.LockedUntilUtc > DateTime.UtcNow)
                {
                    var remainingMinutes = Math.Max(1, (int)Math.Ceiling((lockState.LockedUntilUtc - DateTime.UtcNow).TotalMinutes));
                    return StatusCode(StatusCodes.Status429TooManyRequests, new
                    {
                        message = $"Bu kargo için çok fazla hatalı PIN denemesi yapıldı. Güvenlik nedeniyle {remainingMinutes} dakika sonra tekrar deneyin."
                    });
                }

                if (trimmedPin != shipment.DeliveryPin)
                {
                    var updated = PinFailureTracker.AddOrUpdate(
                        shipment.Id,
                        _ => (1, DateTime.MinValue),
                        (_, prev) =>
                        {
                            var count = prev.LockedUntilUtc <= DateTime.UtcNow && prev.Failures >= MaxFailedPinAttempts
                                ? 1
                                : prev.Failures + 1;
                            var lockUntil = count >= MaxFailedPinAttempts
                                ? DateTime.UtcNow.AddMinutes(PinLockoutMinutes)
                                : DateTime.MinValue;
                            return (count, lockUntil);
                        });

                    if (updated.Failures >= MaxFailedPinAttempts)
                    {
                        return StatusCode(StatusCodes.Status429TooManyRequests, new
                        {
                            message = $"Art arda {MaxFailedPinAttempts} kez hatalı PIN girildi. Bu kargonun teslimat PIN doğrulaması {PinLockoutMinutes} dakika kilitlendi."
                        });
                    }

                    return BadRequest(new { message = $"Teslimat PIN kodu hatalı. (Kalan deneme: {MaxFailedPinAttempts - updated.Failures})" });
                }

                PinFailureTracker.TryRemove(shipment.Id, out _);
            }
            else if (isAdmin)
            {
                adminPinOverride = true;
            }
        }

        var previousStatus = shipment.Status;
        var wasAlreadyAirportHandedOver = shipment.IsAirportHandedOver;
        int? detachedRouteId = null;

        shipment.Status = newStatus;

        if (isAirportHandover)
        {
            shipment.IsAirportHandedOver = true;
        }
        else if (isCourier && newStatus == ShipmentStatus.InTransit &&
                 previousStatus == ShipmentStatus.OutForDelivery &&
                 string.IsNullOrWhiteSpace(shipment.AirCargoDestinationCode))
        {
            // Dağıtıcı teslim edemedi (ulaşılamadı): deneme sayacını yalnızca OutForDelivery geçişinde artır
            shipment.DeliveryAttemptCount += 1;
            if (shipment.DeliveryAttemptCount == 1)
            {
                shipment.EstimatedDeliveryAt = _logisticsEngine.CalculateEstimatedDelivery(
                    shipment.District,
                    shipment.IsExpress,
                    shipment.PackageType,
                    shipment.WeightKg,
                    shipment.VolumetricWeight,
                    shipment.IsColdChain,
                    shipment.AirCargoDestinationCode,
                    false,
                    null);
            }
        }
        else if (isAdmin && newStatus == ShipmentStatus.Received)
        {
            // Yönetici paketi tekrar dağıtım havuzuna aldığında şube bekleme kilidini, havalimanı devrini ve sefer bağını sıfırla
            shipment.DeliveryAttemptCount = 0;
            shipment.IsAirportHandedOver = false;
            if (shipment.DeliveryRouteId.HasValue)
            {
                detachedRouteId = shipment.DeliveryRouteId.Value;
                shipment.DeliveryRouteId = null;
                shipment.RouteStopOrder = null;
            }
        }
        else if (isAdmin && newStatus == ShipmentStatus.Cancelled && shipment.DeliveryRouteId.HasValue)
        {
            detachedRouteId = shipment.DeliveryRouteId.Value;
            shipment.DeliveryRouteId = null;
            shipment.RouteStopOrder = null;
        }

        string eventDescription;
        if (isAirportHandover)
        {
            var destCity = GetAirCargoCityLabel(shipment.AirCargoDestinationCode!);
            eventDescription = string.IsNullOrWhiteSpace(request.Description)
                ? $"Gönderi ADB Havalimanı Kargo Terminaline teslim edildi; İstanbul Hub aktarmalı uçuşa verildi (Varış: {destCity})."
                : request.Description.Trim();
        }
        else if (isCourier && newStatus == ShipmentStatus.InTransit)
        {
            var baseNote = string.IsNullOrWhiteSpace(request.Description)
                ? "Alıcıya ulaşılamadı, paket şubeye iade ediliyor."
                : request.Description.Trim();
            eventDescription = shipment.DeliveryAttemptCount >= 2
                ? $"{baseNote} (2. dağıtım denemesi başarısız — paket şubeden teslim beklemeye alındı, otomatik rotaya dahil edilmez.)"
                : $"{baseNote} ({shipment.DeliveryAttemptCount}. dağıtım denemesi — sonraki seferde tekrar denenecek.)";
        }
        else
        {
            eventDescription = string.IsNullOrWhiteSpace(request.Description)
                ? (adminPinOverride
                    ? $"Gönderi durumu '{LogisticsEngine.GetStatusLabel(newStatus)}' olarak güncellendi (Yönetici manuel teslim onayı)."
                    : $"Gönderi durumu '{LogisticsEngine.GetStatusLabel(newStatus)}' olarak güncellendi.")
                : request.Description.Trim();
        }

        _context.ShipmentEvents.Add(new ShipmentEvent
        {
            ShipmentOrderId = shipment.Id,
            Status = newStatus,
            Description = eventDescription,
            PerformedByUserId = userId
        });

        await _context.SaveChangesAsync(ct);

        if (detachedRouteId.HasValue)
            await CleanupEmptyRoutesAsync(new[] { detachedRouteId.Value }, ct);

        if (isAirportHandover && !wasAlreadyAirportHandedOver && !string.IsNullOrWhiteSpace(shipment.RecipientEmail))
        {
            var code = shipment.AirCargoDestinationCode!.Trim().ToUpperInvariant();
            var isDirectIst = code == "IST";
            await _emailService.SendAirportHandoverEmailAsync(
                shipment,
                GetAirCargoCityLabel(code),
                isDirectIst,
                ct);
        }

        if (shouldSendDispatchPinEmail && !string.IsNullOrWhiteSpace(shipment.RecipientEmail))
        {
            var (sent, _) = await _emailService.SendDeliveryPinEmailAsync(
                shipment,
                shipment.District.Name,
                isRegenerated: regeneratedPinOnDispatch,
                ct);
            if (sent)
            {
                shipment.PinEmailSentAt = DateTime.UtcNow;
                await _context.SaveChangesAsync(ct);
            }
        }

        return Ok(new
        {
            message = isAirportHandover
                ? $"{shipment.TrackingCode} ADB Havalimanı Kargo Terminaline devredildi."
                : (isCourier && newStatus == ShipmentStatus.InTransit && shipment.DeliveryAttemptCount >= 2
                    ? $"{shipment.TrackingCode} 2. denemede teslim edilemedi; şubeden teslim beklemeye alındı."
                    : "Durum güncellendi."),
            shipment.TrackingCode,
            Status = shipment.Status.ToString(),
            shipment.DeliveryAttemptCount,
            shipment.IsAirportHandedOver
        });
    }

    // GET: api/shipments/pending-pickups (Admin, Staff, Courier — kapıdan alım bekleyen gönderiler)
    [Authorize(Roles = "Admin,Staff,Courier")]
    [HttpGet("pending-pickups")]
    public async Task<IActionResult> GetPendingPickups(CancellationToken ct)
    {
        var list = await _context.Shipments
            .Include(s => s.District)
            .Include(s => s.OriginDistrict)
            .Where(s => s.IsDoorPickup
                        && !s.IsPickedUp
                        && s.Status != ShipmentStatus.PendingApproval
                        && s.Status != ShipmentStatus.Cancelled
                        && s.Status != ShipmentStatus.Delivered)
            .OrderByDescending(s => s.IsExpress)
            .ThenBy(s => s.CreatedAt)
            .Select(s => new
            {
                s.Id,
                s.TrackingCode,
                Status = s.Status.ToString(),
                s.SenderName,
                s.SenderPhone,
                OriginDistrictId = s.OriginDistrictId,
                OriginDistrict = s.OriginDistrict != null ? s.OriginDistrict.Name : "Konak",
                OriginLatitude = s.OriginDistrict != null ? s.OriginDistrict.Latitude : 38.4192,
                OriginLongitude = s.OriginDistrict != null ? s.OriginDistrict.Longitude : 27.1287,
                s.PickupAddress,
                DestinationDistrict = s.District.Name,
                s.AirCargoDestinationCode,
                s.ContentDescription,
                PackageType = s.PackageType.ToString(),
                s.WeightKg,
                s.VolumetricWeight,
                s.IsFragile,
                s.IsExpress,
                s.IsColdChain,
                s.CreatedAt,
                s.EstimatedDeliveryAt
            })
            .ToListAsync(ct);

        return Ok(list);
    }

    // PATCH: api/shipments/5/confirm-pickup (Admin, Staff, Courier — adresten alım teyidi)
    [Authorize(Roles = "Admin,Staff,Courier")]
    [HttpPatch("{id}/confirm-pickup")]
    public async Task<IActionResult> ConfirmDoorPickup(int id, CancellationToken ct)
    {
        var shipment = await _context.Shipments
            .Include(s => s.District)
            .Include(s => s.OriginDistrict)
            .Include(s => s.DeliveryRoute)
            .FirstOrDefaultAsync(s => s.Id == id, ct);

        if (shipment == null)
            return NotFound(new { message = "Kargo bulunamadı." });

        if (!shipment.IsDoorPickup)
            return BadRequest(new { message = "Bu gönderi şubeye elden teslim olarak kayıtlıdır." });

        if (shipment.Status == ShipmentStatus.Cancelled || shipment.Status == ShipmentStatus.Delivered)
            return BadRequest(new { message = "İptal edilmiş veya teslim edilmiş gönderide alım teyidi yapılamaz." });

        if (shipment.Status == ShipmentStatus.PendingApproval)
            return BadRequest(new { message = "Bu gönderi onayınızı bekliyor; onaylandıktan sonra alım teyidi yapılabilir." });

        if (shipment.IsPickedUp)
            return Ok(new { message = $"{shipment.TrackingCode} için kapıdan alım zaten teyit edilmiş.", shipment.TrackingCode, IsPickedUp = true });

        var userId = ParseCurrentUserId();
        var originLabel = shipment.OriginDistrict?.Name ?? "Gönderici adresi";
        shipment.IsPickedUp = true;
        shipment.EstimatedDeliveryAt = _logisticsEngine.CalculateEstimatedDelivery(
            shipment.District,
            shipment.IsExpress,
            shipment.PackageType,
            shipment.WeightKg,
            shipment.VolumetricWeight,
            shipment.IsColdChain,
            shipment.AirCargoDestinationCode,
            shipment.IsDoorPickup,
            shipment.OriginDistrict);

        _context.ShipmentEvents.Add(new ShipmentEvent
        {
            ShipmentOrderId = shipment.Id,
            Status = shipment.Status,
            Description = $"Gönderi göndericinin adresinden ({originLabel}) teslim alındı ve dağıtım/aktarma havuzuna dahil edildi.",
            PerformedByUserId = userId
        });

        await _context.SaveChangesAsync(ct);

        var createdEmailSent = false;
        if (!string.IsNullOrWhiteSpace(shipment.RecipientEmail))
        {
            var (sent, _) = await _emailService.SendShipmentCreatedEmailAsync(shipment, shipment.District.Name, ct);
            createdEmailSent = sent;
        }

        return Ok(new
        {
            message = createdEmailSent
                ? $"{shipment.TrackingCode} kapıdan teslim alındı olarak işaretlendi. Alıcıya ({shipment.RecipientEmail}) kargoya verildi e-postası gönderildi."
                : $"{shipment.TrackingCode} kapıdan teslim alındı olarak işaretlendi.",
            shipment.TrackingCode,
            IsPickedUp = true,
            CreatedEmailSent = createdEmailSent
        });
    }

    // PATCH: api/shipments/5/weigh-in (Admin & Staff — şube kabul tartımı ve otomatik ücret güncelleme)
    [Authorize(Roles = "Admin,Staff")]
    [HttpPatch("{id}/weigh-in")]
    public async Task<IActionResult> UpdateBranchWeighIn(int id, [FromBody] WeighInRequest request, CancellationToken ct)
    {
        if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.Note))
            return BadRequest(new { message = InputSecurityGuard.DefaultRejectionMessage });

        var shipment = await _context.Shipments
            .Include(s => s.District)
            .Include(s => s.OriginDistrict)
            .Include(s => s.DeliveryRoute)
            .FirstOrDefaultAsync(s => s.Id == id, ct);

        if (shipment == null)
            return NotFound(new { message = "Kargo bulunamadı." });

        if (shipment.Status != ShipmentStatus.Received && shipment.Status != ShipmentStatus.PendingApproval)
            return BadRequest(new { message = "Kabul tartımı yalnızca şubedeki (Alındı / Onay Bekliyor) gönderilerde güncellenebilir." });

        var nextPkg = !string.IsNullOrWhiteSpace(request.PackageType) &&
                      Enum.TryParse<PackageType>(request.PackageType, true, out var parsedPkg) &&
                      Enum.IsDefined(typeof(PackageType), parsedPkg)
            ? parsedPkg
            : shipment.PackageType;

        var newWeight = Math.Round(request.WeightKg, 2);
        var newDesi = Math.Round(request.VolumetricWeight, 2);

        if (!LogisticsEngine.ValidatePackageSpecs(nextPkg, newWeight, newDesi, out _, out _, out var specError))
            return BadRequest(new { message = specError });

        var oldWeight = shipment.WeightKg;
        var oldDesi = shipment.VolumetricWeight;
        var oldFee = shipment.Fee;

        shipment.PackageType = nextPkg;
        shipment.WeightKg = newWeight;
        shipment.VolumetricWeight = newDesi;
        shipment.Fee = _logisticsEngine.CalculateFee(
            shipment.District,
            newWeight,
            newDesi,
            shipment.IsFragile,
            shipment.IsExpress,
            shipment.IsColdChain,
            shipment.AirCargoDestinationCode,
            nextPkg,
            shipment.IsDoorPickup,
            shipment.OriginDistrict,
            IsHighSecurityShipment(shipment));
        shipment.EstimatedDeliveryAt = _logisticsEngine.CalculateEstimatedDelivery(
            shipment.District,
            shipment.IsExpress,
            nextPkg,
            newWeight,
            newDesi,
            shipment.IsColdChain,
            shipment.AirCargoDestinationCode,
            shipment.IsDoorPickup,
            shipment.OriginDistrict);

        var noteSuffix = string.IsNullOrWhiteSpace(request.Note) ? "" : $" Not: {request.Note.Trim()}";
        _context.ShipmentEvents.Add(new ShipmentEvent
        {
            ShipmentOrderId = shipment.Id,
            Status = shipment.Status,
            Description = $"Şube kabul tartımı güncellendi: {oldWeight:0.##} kg / {oldDesi:0.##} desi → {newWeight:0.##} kg / {newDesi:0.##} desi (Ücret: {oldFee:F2} ₺ → {shipment.Fee:F2} ₺).{noteSuffix}",
            PerformedByUserId = ParseCurrentUserId()
        });

        await _context.SaveChangesAsync(ct);

        return Ok(new
        {
            message = $"{shipment.TrackingCode} kabul tartımı güncellendi (Yeni ücret: {shipment.Fee:F2} ₺).",
            shipment.Id,
            shipment.TrackingCode,
            PackageType = shipment.PackageType.ToString(),
            shipment.WeightKg,
            shipment.VolumetricWeight,
            OldFee = oldFee,
            shipment.Fee,
            shipment.EstimatedDeliveryAt
        });
    }

    // GET: api/shipments/summary
    [Authorize(Roles = "Admin,Staff")]
    [HttpGet("summary")]
    public async Task<IActionResult> GetSummary()
    {
        var isAdmin = User.IsInRole("Admin");
        var shipments = await _context.Shipments.ToListAsync();
        var availableVehicleCount = await _context.Vehicles.CountAsync(v => v.IsAvailable);
        var totalVehicleCount = await _context.Vehicles.CountAsync();

        var pendingPickupCount = shipments.Count(s =>
            s.IsDoorPickup && !s.IsPickedUp &&
            s.Status != ShipmentStatus.PendingApproval &&
            s.Status != ShipmentStatus.Cancelled &&
            s.Status != ShipmentStatus.Delivered);

        var pendingBranchDropoffCount = shipments.Count(s =>
            !s.IsDoorPickup && !s.IsPickedUp &&
            s.Status != ShipmentStatus.PendingApproval &&
            s.Status != ShipmentStatus.Cancelled &&
            s.Status != ShipmentStatus.Delivered);

        var heldAtBranchCount = shipments.Count(s =>
            s.DeliveryAttemptCount >= 2 &&
            s.Status != ShipmentStatus.Delivered &&
            s.Status != ShipmentStatus.Cancelled);

        var readyForDispatchCount = shipments.Count(s =>
            s.DeliveryRouteId == null &&
            (s.Status == ShipmentStatus.Received || s.Status == ShipmentStatus.InTransit) &&
            s.IsPickedUp &&
            !s.IsAirportHandedOver &&
            s.DeliveryAttemptCount < 2);

        return Ok(new
        {
            TotalShipments = shipments.Count,
            PendingApprovalShipments = shipments.Count(s => s.Status == ShipmentStatus.PendingApproval),
            PendingShipments = readyForDispatchCount,
            PendingPickupShipments = pendingPickupCount,
            PendingBranchDropoffShipments = pendingBranchDropoffCount,
            HeldAtBranchShipments = heldAtBranchCount,
            AirCargoPartnerShipments = shipments.Count(s => s.IsAirportHandedOver && s.Status != ShipmentStatus.Delivered && s.Status != ShipmentStatus.Cancelled),
            InTransitShipments = shipments.Count(s => s.Status == ShipmentStatus.InTransit),
            OutForDeliveryShipments = shipments.Count(s => s.Status == ShipmentStatus.OutForDelivery),
            DeliveredShipments = shipments.Count(s => s.Status == ShipmentStatus.Delivered),
            // Rol izolasyonu: Toplam ciro finansal veri olduğu için yalnızca Admin rolüne döndürülür
            TotalRevenue = isAdmin
                ? shipments
                    .Where(s => s.Status != ShipmentStatus.Cancelled && s.Status != ShipmentStatus.PendingApproval)
                    .Sum(s => s.Fee)
                : (decimal?)null,
            AvailableVehicleCount = availableVehicleCount,
            TotalVehicleCount = totalVehicleCount
        });
    }

    // DELETE: api/shipments/5
    [Authorize(Roles = "Admin")]
    [HttpDelete("{id}")]
    public async Task<IActionResult> DeleteShipment(int id, CancellationToken ct)
    {
        var shipment = await _context.Shipments
            .Include(s => s.Events)
            .FirstOrDefaultAsync(s => s.Id == id, ct);

        if (shipment == null)
            return NotFound(new { message = "Kargo bulunamadı." });

        var routeId = shipment.DeliveryRouteId;
        var trackingCode = shipment.TrackingCode;

        if (shipment.Events.Count > 0)
            _context.ShipmentEvents.RemoveRange(shipment.Events);

        _context.Shipments.Remove(shipment);
        await _context.SaveChangesAsync(ct);

        if (routeId.HasValue)
        {
            await CleanupEmptyRoutesAsync(new[] { routeId.Value }, ct);
        }

        return Ok(new { message = $"{trackingCode} takip kodlu gönderi silindi.", trackingCode });
    }

    // DELETE: api/shipments?scope=completed|all
    [Authorize(Roles = "Admin")]
    [HttpDelete]
    public async Task<IActionResult> DeleteShipments([FromQuery] string scope = "completed", CancellationToken ct = default)
    {
        var normalizedScope = (scope ?? "completed").Trim().ToLowerInvariant();
        if (normalizedScope != "completed" && normalizedScope != "all")
            return BadRequest(new { message = "Geçersiz temizleme kapsamı." });

        if (normalizedScope == "all")
        {
            var shipmentCount = await _context.Shipments.CountAsync(ct);
            var routeCount = await _context.DeliveryRoutes.CountAsync(ct);

            if (shipmentCount == 0 && routeCount == 0)
                return Ok(new { message = "Silinecek kargo veya sefer kaydı bulunmuyor.", deletedCount = 0 });

            var allEvents = await _context.ShipmentEvents.ToListAsync(ct);
            var allShipments = await _context.Shipments.ToListAsync(ct);
            var allRoutes = await _context.DeliveryRoutes.ToListAsync(ct);
            var vehicles = await _context.Vehicles.Where(v => !v.IsAvailable).ToListAsync(ct);

            _context.ShipmentEvents.RemoveRange(allEvents);
            _context.Shipments.RemoveRange(allShipments);
            _context.DeliveryRoutes.RemoveRange(allRoutes);
            foreach (var vehicle in vehicles)
                vehicle.IsAvailable = true;

            await _context.SaveChangesAsync(ct);
            return Ok(new
            {
                message = $"{shipmentCount} kargo ve {routeCount} sefer kaydı temizlendi; tüm araçlar müsait duruma alındı.",
                deletedCount = shipmentCount
            });
        }

        var targets = await _context.Shipments
            .Include(s => s.Events)
            .Where(s => s.Status == ShipmentStatus.Delivered || s.Status == ShipmentStatus.Cancelled)
            .ToListAsync(ct);

        if (targets.Count == 0)
            return Ok(new { message = "Temizlenecek teslim edilmiş veya iptal edilmiş kargo bulunmuyor.", deletedCount = 0 });

        var affectedRouteIds = targets
            .Where(s => s.DeliveryRouteId.HasValue)
            .Select(s => s.DeliveryRouteId!.Value)
            .Distinct()
            .ToList();

        foreach (var item in targets)
        {
            if (item.Events.Count > 0)
                _context.ShipmentEvents.RemoveRange(item.Events);
        }
        _context.Shipments.RemoveRange(targets);
        await _context.SaveChangesAsync(ct);

        if (affectedRouteIds.Count > 0)
            await CleanupEmptyRoutesAsync(affectedRouteIds, ct);

        return Ok(new
        {
            message = $"{targets.Count} tamamlanmış/iptal edilmiş gönderi temizlendi.",
            deletedCount = targets.Count
        });
    }

    private async Task CleanupEmptyRoutesAsync(IEnumerable<int> routeIds, CancellationToken ct)
    {
        var idList = routeIds.Distinct().ToList();
        if (idList.Count == 0) return;

        var routes = await _context.DeliveryRoutes
            .Include(r => r.Shipments)
            .Include(r => r.Vehicle)
            .Where(r => idList.Contains(r.Id))
            .ToListAsync(ct);

        var emptyRoutes = routes.Where(r => r.Shipments.Count == 0).ToList();
        if (emptyRoutes.Count == 0) return;

        var emptyRouteIds = emptyRoutes.Select(r => r.Id).ToHashSet();
        var affectedVehicleIds = emptyRoutes.Select(r => r.VehicleId).Distinct().ToList();
        var busyVehicleIds = await _context.DeliveryRoutes
            .Where(r => !r.IsCompleted && !emptyRouteIds.Contains(r.Id) && affectedVehicleIds.Contains(r.VehicleId))
            .Select(r => r.VehicleId)
            .Distinct()
            .ToListAsync(ct);
        var busySet = busyVehicleIds.ToHashSet();

        foreach (var route in emptyRoutes)
        {
            if (!route.IsCompleted && !busySet.Contains(route.VehicleId))
                route.Vehicle.IsAvailable = true;
        }

        _context.DeliveryRoutes.RemoveRange(emptyRoutes);
        await _context.SaveChangesAsync(ct);
    }

    private static string CleanExtractedText(string? value)
    {
        var trimmed = (value ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(trimmed))
            return string.Empty;

        var placeholders = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "belirtilmedi",
            "bilinmiyor",
            "yok",
            "null",
            "none",
            "n/a",
            "-",
            "—",
            "adres belirtilmedi",
            "belirsiz",
            "unknown"
        };

        return placeholders.Contains(trimmed) ? string.Empty : trimmed;
    }

    private static bool IsGenericContent(string value)
    {
        var tr = CultureInfo.GetCultureInfo("tr-TR");
        var normalized = value.Trim().ToLower(tr);
        if (string.IsNullOrWhiteSpace(normalized))
            return true;

        // Split on whitespace and punctuation; reject descriptions made solely of quantities, packaging terms, or vague modifiers
        var tokens = Regex.Split(normalized, @"[^\p{L}]+")
            .Where(t => !string.IsNullOrWhiteSpace(t))
            .ToList();

        if (tokens.Count == 0)
            return true;

        var nonSpecificTokens = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            // Packaging / containers
            "koli", "kolisi", "koliler", "koliyi", "kolide",
            "kutu", "kutusu", "kutular", "kutuyu", "kutuda",
            "paket", "paketi", "paketler", "paketiyle", "pakette",
            "zarf", "zarfı", "zarflar", "zarfta",
            "palet", "paleti", "paletler", "paletli",
            "poşet", "poşeti", "poşetler",
            "torba", "torbası", "çuval", "çuvalı",
            "kasa", "kasası", "sandık", "sandığı", "ambalaj", "ambalajlı", "çanta",
            // Vague nouns
            "kargo", "kargosu", "kargolar", "gönderi", "gönderisi", "gönderilecek",
            "yük", "yükü", "eşya", "eşyası", "eşyalar", "eşyaları",
            "ürün", "ürünü", "ürünler", "ürünleri",
            "mal", "mallar", "malzeme", "malzemesi", "malzemeler",
            "şey", "şeyler", "parça", "hediye", "hediyelik", "emanet", "sipariş",
            // Quantities / units / fillers
            "adet", "tane", "kg", "kilo", "kilogram", "gr", "gram", "mg", "ton", "lt", "litre", "ml", "desi", "cm", "mm",
            "bir", "iki", "üç", "dört", "beş", "altı", "yedi", "sekiz", "dokuz", "on", "kaç", "birkaç", "az", "çok",
            "ve", "ile", "ya", "da", "de", "bu", "şu", "o", "tüm", "olan", "dolu", "boş", "içinde", "içerisinde",
            // Generic handling / size / placeholder adjectives
            "küçük", "ufak", "mini", "orta", "boy", "büyük", "iri", "dev", "ağır", "hafif", "ince", "kalın",
            "kapalı", "açık", "sarılmış", "bantlı", "korumalı", "normal", "standart", "özel", "kişisel", "şahsi",
            "çeşitli", "muhtelif", "karışık", "genel", "farklı", "bazı", "diğer", "sıradan",
            "acil", "ekspres", "hızlı", "ivedi", "kırılacak", "kırılır", "kırılgan", "hassas",
            "soğuk", "zincir", "zincirli", "hava", "uçak",
            "içerik", "içeriği", "belirtilmedi", "belirtilmemiş", "bilinmiyor", "bilinmeyen", "belirsiz", "yok", "falan", "filan", "vb", "vs",
            // ASCII & English packaging/generic variants
            "poset", "cuval", "sandik", "canta", "gonderi", "yuk", "esya", "esyalar", "urun", "urunler",
            "parca", "siparis", "kucuk", "buyuk", "agir", "kapali", "acik", "ozel", "kisisel", "sahsi",
            "cesitli", "karisik", "farkli", "bazi", "diger", "siradan", "hizli", "kirilacak", "kirilgan",
            "soguk", "ucak", "icerik", "icerigi", "box", "package", "parcel", "envelope", "pallet", "cargo", "item", "items", "goods"
        };

        // Also accept explicit two-word compound terms like "yedek parça" (because "yedek" is not in nonSpecificTokens)
        return tokens.All(t => nonSpecificTokens.Contains(t));
    }

    private static readonly HashSet<string> FakeOrTestWords = new(StringComparer.OrdinalIgnoreCase)
    {
        "test", "deneme", "demo", "sample", "ornek", "örnek", "dummy", "fake", "sahte",
        "random", "rastgele", "sallama", "dumen", "dümen", "falan", "filan", "blabla", "bla",
        "abc", "abcd", "abcde", "xyz", "xxx", "yyy", "zzz", "foo", "bar", "baz",
        "isim", "soyisim", "soyad", "anonim", "gizli", "admin", "user", "kullanici", "kullanıcı",
        "musteri", "müşteri", "bireysel", "gonderici", "gönderici", "alici", "alıcı",
        "mars", "uzay", "venus", "jupiter", "gotham", "hogwarts", "narnia",
        "spiderman", "batman", "superman", "mickey", "vader", "ivedik", "shrek", "joker"
    };

    private static readonly HashSet<string> FakeFullNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "ali veli", "ayse fatma", "ayşe fatma", "ahmet mehmet", "john doe", "jane doe",
        "ad soyad", "isim soyisim", "falan filan", "deneme test", "test test", "test deneme",
        "bireysel gönderici", "bireysel gonderici", "admin test", "recep ivedik"
    };

    private static readonly string[] KeyboardRows =
    {
        "qwertyuiopğü",
        "asdfghjklşi",
        "zxcvbnmöç",
        "fgğıodrnhpqwx",
        "uieaütkmlyş",
        "jövcçzsb",
        "abcdefghijklmnopqrstuvwxyz"
    };

    private static readonly HashSet<char> Vowels = new("aeıioöuüAEIİOÖUÜ");

    private static readonly HashSet<string> AddressMarkers = new(StringComparer.OrdinalIgnoreCase)
    {
        "mah", "mahalle", "mahallesi", "mh", "cad", "cadde", "caddesi", "cd",
        "sok", "sokak", "sokağı", "sokagi", "sk", "bulvar", "bulvarı", "bulvari", "blv",
        "site", "sitesi", "apt", "apartman", "apartmanı", "apartmani", "blok", "plaza",
        "han", "merkezi", "rezidans", "no", "numara", "kat", "daire", "meydan", "meydanı",
        "küme", "kume", "evleri", "osb", "sanayi", "çarşı", "carsi", "pasaj", "pasajı",
        "hastane", "hastanesi", "üniversite", "universite", "üniversitesi", "kampüs", "kampüsü",
        "havalimanı", "havalimani", "terminal", "terminali", "lojman", "lojmanları",
        "kordon", "sahil", "yolu", "köyü", "koyu", "mevkii", "bölgesi", "avm", "işhanı"
    };

    private static bool IsValidPersonOrCompanyName(string value, out string? reason)
    {
        reason = null;
        if (string.IsNullOrWhiteSpace(value))
            return false;

        var tr = CultureInfo.GetCultureInfo("tr-TR");
        var normalizedSpace = Regex.Replace(value.Trim(), @"\s+", " ");
        if (normalizedSpace.Length < 4 || normalizedSpace.Length > 90)
        {
            reason = "Ad ve soyad en az 4 karakter olmalı";
            return false;
        }

        if (FakeFullNames.Contains(normalizedSpace.ToLower(tr)))
        {
            reason = "Lütfen gerçek ad ve soyad girin";
            return false;
        }

        // Disallow random digits or symbols inside personal names (except A.Ş. / Ltd. / Dr. / &)
        if (Regex.IsMatch(normalizedSpace, @"[0-9@#$%^*_+=<>?/~\\\[\]{}|]"))
        {
            reason = "Geçerli ad soyad veya firma adı girin";
            return false;
        }

        var parts = Regex.Split(normalizedSpace, @"[^\p{L}]+")
            .Where(p => !string.IsNullOrWhiteSpace(p))
            .ToList();

        var significantParts = parts.Where(p => p.Length >= 2).ToList();
        if (significantParts.Count < 2)
        {
            reason = "Ad ve soyad birlikte girilmeli (Örn: Mert Aydın)";
            return false;
        }

        // Reject duplicated identical words (e.g. "Ahmet Ahmet")
        if (significantParts.Distinct(StringComparer.OrdinalIgnoreCase).Count() == 1)
        {
            reason = "Lütfen geçerli ad ve soyad girin";
            return false;
        }

        var allowedShortTitles = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "dr", "av", "prof", "doç", "dt", "ecz", "ltd", "şti", "sti", "tic", "san", "müh", "mim"
        };

        foreach (var part in significantParts)
        {
            var lower = part.ToLower(tr);
            if (allowedShortTitles.Contains(lower))
                continue;

            if (FakeOrTestWords.Contains(lower) || LooksLikeGibberishToken(lower))
            {
                reason = "Lütfen gerçek ve doğrulanabilir ad soyad girin";
                return false;
            }
        }

        return true;
    }

    private static bool TryNormalizeValidTurkishPhone(string? raw, out string formatted, out string? reason)
    {
        formatted = string.Empty;
        reason = null;

        if (string.IsNullOrWhiteSpace(raw))
            return false;

        var digits = Regex.Replace(raw, @"\D", string.Empty);
        if (digits.StartsWith("0090", StringComparison.Ordinal) && digits.Length == 14)
            digits = "0" + digits[4..];
        else if (digits.StartsWith("90", StringComparison.Ordinal) && digits.Length == 12)
            digits = "0" + digits[2..];
        else if (digits.Length == 10 && "23458".Contains(digits[0]))
            digits = "0" + digits;

        if (digits.Length != 11 || digits[0] != '0')
        {
            reason = "11 haneli geçerli TR numarası girin (05XX XXX XX XX)";
            return false;
        }

        var area3 = digits.Substring(1, 3);
        var isMobile = digits[1] == '5' && (area3.StartsWith("50") || area3.StartsWith("53") || area3.StartsWith("54") || area3.StartsWith("55") || area3.StartsWith("56"));
        var isLandline = digits[1] is '2' or '3' or '4';
        var isNonGeo = area3 == "850";

        if (!isMobile && !isLandline && !isNonGeo)
        {
            reason = "Geçerli bir Türkiye alan/operatör kodu girin";
            return false;
        }

        var tail7 = digits.Substring(4, 7);
        if (tail7.Distinct().Count() <= 2)
        {
            reason = "Tekrarlayan/sahte telefon numarası kabul edilmez";
            return false;
        }

        if (Regex.IsMatch(digits, @"(\d)\1{4,}"))
        {
            reason = "Geçerli bir telefon numarası girin";
            return false;
        }

        if (HasSequentialDigits(digits[2..], 5))
        {
            reason = "Ardışık/uydurma telefon numarası kabul edilmez";
            return false;
        }

        // Catch repeating 2-digit or 3-digit patterns across the last 6-7 digits (e.g. 1231231, 454545)
        if ((tail7[0] == tail7[2] && tail7[2] == tail7[4] && tail7[1] == tail7[3] && tail7[3] == tail7[5]) ||
            (tail7[0] == tail7[3] && tail7[1] == tail7[4] && tail7[2] == tail7[5]))
        {
            reason = "Gerçek ve ulaşılabilir bir numara girin";
            return false;
        }

        formatted = $"{digits[..4]} {digits.Substring(4, 3)} {digits.Substring(7, 2)} {digits.Substring(9, 2)}";
        return true;
    }

    private static readonly HashSet<string> BlockedFakeEmailDomains = new(StringComparer.OrdinalIgnoreCase)
    {
        "example.com", "example.org", "example.net", "test.com", "test.org", "test.net",
        "fake.com", "asdf.com", "deneme.com", "abc.com", "xyz.com", "none.com", "null.com",
        "mailinator.com", "guerrillamail.com", "yopmail.com", "10minutemail.com", "tempmail.com"
    };

    private static bool TryNormalizeValidEmail(string? raw, out string normalized, out string? reason)
    {
        normalized = string.Empty;
        reason = null;

        if (string.IsNullOrWhiteSpace(raw))
        {
            reason = "Teslimat PIN kodunun gönderileceği geçerli alıcı e-postasını girin";
            return false;
        }

        var trimmed = raw.Trim().ToLowerInvariant();
        if (trimmed.Length < 6 || trimmed.Length > 120)
        {
            reason = "Geçerli bir alıcı e-posta adresi girin (Örn: ad.soyad@gmail.com)";
            return false;
        }

        if (!Regex.IsMatch(trimmed, @"^[a-z0-9._%+\-]+@[a-z0-9\-]+(?:\.[a-z0-9\-]+)+$", RegexOptions.CultureInvariant))
        {
            reason = "E-posta biçimi geçersiz (Örn: ad.soyad@gmail.com)";
            return false;
        }

        var atIdx = trimmed.IndexOf('@');
        var localPart = trimmed[..atIdx];
        var domainPart = trimmed[(atIdx + 1)..];
        var domainLabels = domainPart.Split('.');
        var tld = domainLabels[^1];

        if (localPart.Length < 2 || localPart.StartsWith('.') || localPart.EndsWith('.') || localPart.Contains("..", StringComparison.Ordinal))
        {
            reason = "Geçerli bir alıcı e-posta adresi girin";
            return false;
        }

        if (tld.Length < 2 || tld.Length > 12 || !tld.All(char.IsLetter) || domainLabels.Any(l => l.Length == 0 || l.StartsWith('-') || l.EndsWith('-')))
        {
            reason = "E-posta alan adı geçersiz";
            return false;
        }

        if (BlockedFakeEmailDomains.Contains(domainPart))
        {
            reason = "Lütfen gerçek ve erişilebilir bir alıcı e-posta adresi girin";
            return false;
        }

        var localAlpha = Regex.Replace(localPart, @"[^a-z]", string.Empty);
        if (localAlpha.Length >= 3 && (FakeOrTestWords.Contains(localAlpha) || LooksLikeGibberishToken(localAlpha)))
        {
            reason = "Lütfen test/sahte olmayan gerçek bir alıcı e-posta adresi girin";
            return false;
        }

        var mainDomain = domainLabels[0];
        if (mainDomain.Length >= 4 && LooksLikeGibberishToken(mainDomain))
        {
            reason = "Lütfen gerçek bir e-posta sağlayıcısı/alan adı girin";
            return false;
        }

        normalized = trimmed;
        return true;
    }

    private static bool HasSequentialDigits(string digits, int runLength)
    {
        int asc = 1;
        int desc = 1;
        for (int i = 1; i < digits.Length; i++)
        {
            var diff = digits[i] - digits[i - 1];
            asc = diff == 1 ? asc + 1 : 1;
            desc = diff == -1 ? desc + 1 : 1;
            if (asc >= runLength || desc >= runLength)
                return true;
        }
        return false;
    }

    private static bool IsValidStreetAddress(string value, District? district, out string? reason)
    {
        reason = null;
        if (string.IsNullOrWhiteSpace(value))
            return false;

        var tr = CultureInfo.GetCultureInfo("tr-TR");
        var trimmed = value.Trim();
        var lower = trimmed.ToLower(tr);

        if (district != null && string.Equals(trimmed.Trim(',', '.', ' '), district.Name, StringComparison.OrdinalIgnoreCase))
        {
            reason = "Sadece ilçe değil, açık sokak/cadde ve no girin";
            return false;
        }

        var wordTokens = Regex.Split(lower, @"[^\p{L}]+")
            .Where(t => t.Length >= 2)
            .ToList();

        if (trimmed.Length < 10 || wordTokens.Count < 2)
        {
            reason = "Mahalle, cadde/sokak ve bina numarasını yazın";
            return false;
        }

        var hasDigit = trimmed.Any(char.IsDigit);
        var hasMarker = wordTokens.Any(t => AddressMarkers.Contains(t));
        if (!hasDigit && !hasMarker)
        {
            reason = "Cadde/sokak/mahalle veya kapı numarası belirtin";
            return false;
        }

        var gibberishCount = 0;
        foreach (var token in wordTokens)
        {
            if (FakeOrTestWords.Contains(token))
            {
                reason = "Lütfen gerçek ve ulaşılabilir bir açık adres girin";
                return false;
            }
            if (!AddressMarkers.Contains(token) && LooksLikeGibberishToken(token))
                gibberishCount++;
        }

        if (gibberishCount > 0)
        {
            reason = "Lütfen anlamlı ve doğrulanabilir bir açık adres girin";
            return false;
        }

        return true;
    }

    private static bool IsValidConcreteContent(string value, out string? reason)
    {
        reason = null;
        if (string.IsNullOrWhiteSpace(value) || IsGenericContent(value))
        {
            reason = "Somut ürün adı yazın (yalnızca koli/paket değil)";
            return false;
        }

        var tr = CultureInfo.GetCultureInfo("tr-TR");
        var tokens = Regex.Split(value.Trim().ToLower(tr), @"[^\p{L}]+")
            .Where(t => !string.IsNullOrWhiteSpace(t))
            .ToList();

        if (tokens.Count == 0 || tokens.All(t => t.Length < 2))
        {
            reason = "Paketin içindeki ürünü açıkça belirtin";
            return false;
        }

        if (tokens.Any(t => FakeOrTestWords.Contains(t) || LooksLikeGibberishToken(t)))
        {
            reason = "Lütfen taşınacak gerçek ürün bilgisini yazın";
            return false;
        }

        return true;
    }

    private static bool LooksLikeGibberishToken(string lowerToken)
    {
        if (lowerToken.Length < 2)
            return false;

        // 3+ identical consecutive letters (e.g., "aaaa", "kssss")
        if (Regex.IsMatch(lowerToken, @"(\p{L})\1{2,}"))
            return true;

        // Very low unique character ratio on longer words (e.g., "ababab", "kjkjkj")
        if (lowerToken.Length >= 6 && lowerToken.Distinct().Count() <= 2)
            return true;

        // Keyboard walk runs of length 4+ (forward or reverse)
        if (lowerToken.Length >= 4)
        {
            foreach (var row in KeyboardRows)
            {
                var reversed = new string(row.Reverse().ToArray());
                for (int i = 0; i <= lowerToken.Length - 4; i++)
                {
                    var slice = lowerToken.Substring(i, 4);
                    if (row.Contains(slice, StringComparison.Ordinal) || reversed.Contains(slice, StringComparison.Ordinal))
                        return true;
                }
            }
        }

        // Long word without any vowel (excluding short acronyms up to 4 chars)
        if (lowerToken.Length >= 5 && !lowerToken.Any(c => Vowels.Contains(c)))
            return true;

        // 5+ consecutive consonants
        int consonantRun = 0;
        foreach (var ch in lowerToken)
        {
            if (char.IsLetter(ch) && !Vowels.Contains(ch))
            {
                consonantRun++;
                if (consonantRun >= 5)
                    return true;
            }
            else
            {
                consonantRun = 0;
            }
        }

        return false;
    }

    private static string SanitizeAssistantReply(string? rawReply)
    {
        var text = CleanExtractedText(rawReply);
        if (string.IsNullOrEmpty(text))
            return string.Empty;

        var fieldReplacements = new (string Key, string Label)[]
        {
            ("contentDescription", "Ürün Bilgisi"),
            ("senderName", "Gönderici Ad Soyad"),
            ("senderPhone", "Gönderici Telefonu"),
            ("recipientName", "Alıcı Ad Soyad"),
            ("recipientPhone", "Alıcı Telefonu"),
            ("recipientEmail", "Alıcı E-postası"),
            ("districtName", "Varış İlçesi"),
            ("streetAddress", "Açık Adres"),
            ("packageType", "Paket Tipi"),
            ("weightKg", "Ağırlık"),
            ("volumetricWeight", "Desi"),
            ("airCargoDestinationCode", "Hava Kargo Varış Kodu")
        };

        foreach (var (key, label) in fieldReplacements)
        {
            text = Regex.Replace(text, $@"['""`*]?\b{key}\b['""`*]?", label, RegexOptions.IgnoreCase);
        }

        // Fall back to deterministic Turkish message if internal schema jargon still leaked
        if (Regex.IsMatch(text, @"\b(invalidFields|isSuspiciousOrFake|isProhibitedContent|prohibitedReason|requiresBranchApproval|assistantReply|transcribedSummary|aiOperationNote|aiCustomerWarning|json|null)\b", RegexOptions.IgnoreCase))
            return string.Empty;

        return text.Trim();
    }

    private static string BuildPoliteMissingMessage(List<string> missingAccusativeLabels, string? districtName, string? contentDescription, bool isSuspiciousOrFake)
    {
        var formattedList = missingAccusativeLabels.Count switch
        {
            0 => "eksik bilgileri",
            1 => missingAccusativeLabels[0],
            _ => $"{string.Join(", ", missingAccusativeLabels[..^1])} ve {missingAccusativeLabels[^1]}"
        };

        if (isSuspiciousOrFake)
            return $"Güvenli teslimat için yalnızca gerçek ve doğrulanabilir bilgilerle kayıt açabiliyoruz. Devam edebilmemiz için {formattedList} doğru şekilde paylaşır mısın?";

        if (!string.IsNullOrWhiteSpace(districtName) && !string.IsNullOrWhiteSpace(contentDescription))
            return $"{districtName} varışlı {contentDescription.ToLower(CultureInfo.GetCultureInfo("tr-TR"))} gönderini not aldım. Etiketini hazırlayabilmem için {formattedList} de girer misin?";

        if (!string.IsNullOrWhiteSpace(districtName))
            return $"{districtName} yönündeki gönderini not aldım. Etiketini hemen oluşturabilmem için {formattedList} de paylaşır mısın?";

        if (!string.IsNullOrWhiteSpace(contentDescription))
            return $"{contentDescription} gönderini not aldım. Kaydı tamamlayabilmem için {formattedList} de girer misin?";

        return $"Gönderini eksiksiz oluşturabilmem için {formattedList} de paylaşır mısın?";
    }

    private static (bool IsProhibited, bool IsRegulatedFirearm, string? Message) EvaluateManualContentCompliance(
        string? contentDescription,
        string? extraNote)
    {
        var combined = $"{contentDescription ?? string.Empty} {extraNote ?? string.Empty}".Trim();
        if (string.IsNullOrWhiteSpace(combined))
            return (false, false, null);

        var trCulture = CultureInfo.GetCultureInfo("tr-TR");
        var ascii = FoldTurkishToAscii(combined, trCulture);

        // 1) Kesin yasaklı içerikler (tam otomatik / harp silahları, Glock 18, susturucu, ruhsatsız silah, mühimmat, patlayıcı, uyuşturucu)
        var prohibitedPattern =
            @"\b(glock\s*-?\s*18|beretta\s*-?\s*93\s*r|susturucu|ak\s*-?\s*47|ak\s*-?\s*74|kalasnikof|keles|mp5|uzi|m16|m4a1|g3\s+tufek|tam\s+otomatik|makineli\s+tufek|roketatar|el\s+bombasi|mermi|fisek|cephane|muhimmat|barut|9\s*mm|7\.62|5\.56|patlayici|dinamit|molotof|c4|tnt|havai\s+fisek|uyusturucu|esrar|eroin|kokain|metamfetamin|bonzai|ekstazi|ruhsatsiz\s+(silah|tabanca|tufek)|kacak\s+(silah|tabanca|tufek))\b";

        if (Regex.IsMatch(ascii, prohibitedPattern, RegexOptions.IgnoreCase))
        {
            return (
                true,
                false,
                "Talep edilen içerik, ilgili mevzuat düzenlemeleri kapsamında taşınamadığı için gönderi kaydı oluşturulamamaktadır.");
        }

        // Oyuncak / su tabancası gibi yasal ürünleri ruhsatlı silah filtresine takmadan temiz geçir
        var scrubbedForToys = Regex.Replace(
            ascii,
            @"\b(oyuncak\s+(tabanca|silah|tufek)|su\s+tabancasi|boncuklu\s+(tabanca|silah|tufek))\b",
            " ",
            RegexOptions.IgnoreCase);

        // 2) 6136 / 2521 sayılı Kanun kapsamındaki yasal ruhsatlı ateşli, ses ve havalı silahlar — yalnızca şube ön kontrolü & yönetici onayı ile
        var regulatedFirearmPattern =
            @"\b(glock(\s*-?\s*(17|19|21|26|34|43|45|48))?|canik|sarsilmaz|zigana|beretta|sig\s*sauer|cz\s*-?\s*75|walther|browning|smith\s*&?\s*wesson|tabanca|av\s+tufegi|pompali\s+tufek|yivsiz\s+tufek|yivli\s+tufek|atesli\s+silah|kurusiki|havali\s+tufek)\b";

        if (Regex.IsMatch(scrubbedForToys, regulatedFirearmPattern, RegexOptions.IgnoreCase))
        {
            return (false, true, null);
        }

        return (false, false, null);
    }

    internal static bool IsPreApprovalCustomerWarning(string? warning)
    {
        if (string.IsNullOrWhiteSpace(warning))
            return false;

        var lowered = warning.ToLower(CultureInfo.GetCultureInfo("tr-TR"));
        return lowered.Contains("ön kayıt takip kodunuz") ||
               lowered.Contains("kapıdan kurye ile alınamamaktadır") ||
               lowered.Contains("şubeye fiziki teslim ve belge doğrulaması") ||
               lowered.Contains("şube ön kontrolü sonrasında kabul edilir") ||
               lowered.Contains("yalnızca velo35 şubesine fiziki kontrol") ||
               lowered.Contains("ruhsatlı ateşli silah prosedürü uygulanır");
    }

    internal static bool IsPreApprovalOperationNote(string? note)
    {
        if (string.IsNullOrWhiteSpace(note))
            return false;

        var lowered = note.ToLower(CultureInfo.GetCultureInfo("tr-TR"));
        return lowered.Contains("mevzuat / şube ön kontrolü") ||
               lowered.Contains("mevzuat kontrolü (6136/2521)") ||
               lowered.Contains("şube ön kontrolü (6136/2521)") ||
               lowered.Contains("yalnızca şubeden kabul edilir") ||
               lowered.Contains("kapıdan alım yapmayın") ||
               lowered.Contains("talebi onaylayın") ||
               lowered.Contains("fiziki ruhsat kontrolü zorunludur");
    }

    internal static string? SanitizeOperationNoteForDispatch(string? note)
    {
        if (string.IsNullOrWhiteSpace(note))
            return null;

        if (IsPreApprovalOperationNote(note))
            return "6136/2521 şube fiziki ve ruhsat kontrolü tamamlandı; teslimatta alıcı kimlik ve PIN teyidi yapılır.";

        return note.Trim();
    }

    internal static bool IsHighSecurityContent(string? contentDescription, string? operationNote = null, bool isRegulatedFirearm = false)
    {
        if (isRegulatedFirearm)
            return true;

        if (EvaluateManualContentCompliance(contentDescription, operationNote).IsRegulatedFirearm)
            return true;

        if (string.IsNullOrWhiteSpace(contentDescription))
            return false;

        var ascii = FoldTurkishToAscii(contentDescription, CultureInfo.GetCultureInfo("tr-TR"));
        const string valuablesPattern =
            @"\b(mucevher|altin|pirlanta|elmas|ziynet|bilezik|gerdanlik|kulce|degerli\s+tas|luks\s+saat|rolex|patek|omega\s+saat|kiymetli\s+evrak|doviz|nakit\s+para)\b";
        return Regex.IsMatch(ascii, valuablesPattern, RegexOptions.IgnoreCase);
    }

    internal static bool IsHighSecurityShipment(ShipmentOrder shipment)
    {
        if (string.Equals(shipment.SubmissionSource, "AiBranchApproval", StringComparison.OrdinalIgnoreCase))
            return true;

        return IsHighSecurityContent(shipment.ContentDescription, shipment.AiOperationNote);
    }

    private static string SanitizeHighSecurityEventDescription(string? description)
    {
        if (string.IsNullOrWhiteSpace(description))
            return string.Empty;

        var text = description;
        text = Regex.Replace(text, @"\bSFR-\d{8}-\d{3}\s+seferiyle\s+", "Özel güvenlikli sevk ile ", RegexOptions.IgnoreCase);
        text = Regex.Replace(text, @"\bSFR-\d{8}-\d{3}\b", "Özel Sevk", RegexOptions.IgnoreCase);
        text = Regex.Replace(text, @"\b\d{2}\s+[A-ZÇĞİÖŞÜ]{1,3}\s+\d{2,4}\s*\([^)]*\)\s*(aracına)?", "özel güvenlikli sevk aracı ", RegexOptions.IgnoreCase);
        text = Regex.Replace(text, @"\b\d{2}\s+[A-ZÇĞİÖŞÜ]{1,3}\s+\d{2,4}\b", "özel güvenlikli araç", RegexOptions.IgnoreCase);
        text = Regex.Replace(text, @"\s*\(Dağıtıcı:[^)]*\)", "", RegexOptions.IgnoreCase);
        return Regex.Replace(text, @"\s{2,}", " ").Trim();
    }

    private static string? MaskEmailForPublic(string? email)
    {
        if (string.IsNullOrWhiteSpace(email))
            return null;

        var trimmed = email.Trim();
        var atIdx = trimmed.IndexOf('@');
        if (atIdx <= 0)
            return "***";

        var local = trimmed[..atIdx];
        var domain = trimmed[(atIdx + 1)..];
        var visible = local.Length <= 2 ? local[..1] : local[..2];
        return $"{visible}***@{domain}";
    }
}
