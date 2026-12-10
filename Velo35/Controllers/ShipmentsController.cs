using System.Globalization;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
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

    private static readonly JsonSerializerOptions RequestJsonOptions = new()
    {
        PropertyNameCaseInsensitive = true
    };

    private readonly VeloDbContext _context;
    private readonly GeminiService _geminiService;
    private readonly LogisticsEngine _logisticsEngine;

    public ShipmentsController(VeloDbContext context, GeminiService geminiService, LogisticsEngine logisticsEngine)
    {
        _context = context;
        _geminiService = geminiService;
        _logisticsEngine = logisticsEngine;
    }

    // POST: api/shipments/ai/transcribe
    [HttpPost("ai/transcribe")]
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
            return StatusCode(502, new { message = "Ses kaydı metne çevrilemedi.", detail = ex.Message });
        }
    }

    // POST: api/shipments/ai
    [HttpPost("ai")]
    [RequestSizeLimit(MaxRequestBytes)]
    [RequestFormLimits(MultipartBodyLengthLimit = MaxRequestBytes)]
    public async Task<IActionResult> CreateWithAi(CancellationToken ct)
    {
        string? text = null;
        var images = new List<MediaAttachment>();
        MediaAttachment? audio = null;

        if (Request.HasFormContentType)
        {
            var form = await Request.ReadFormAsync(ct);
            text = form["text"].ToString().Trim();

            var imageFiles = form.Files
                .Where(f => string.Equals(f.Name, "images", StringComparison.OrdinalIgnoreCase) ||
                            string.Equals(f.Name, "image", StringComparison.OrdinalIgnoreCase))
                .ToList();

            if (imageFiles.Count > MaxImageCount)
                return BadRequest(new { message = $"Tek gönderide en fazla {MaxImageCount} görsel yükleyebilirsiniz." });

            foreach (var file in imageFiles)
            {
                if (file.Length == 0)
                    return BadRequest(new { message = "Boş görsel dosyası yüklenemez." });

                if (file.Length > MaxImageBytes)
                    return BadRequest(new { message = $"'{file.FileName}' dosyası çok büyük. Görsel başına sınır 8 MB." });

                var mime = GeminiService.NormalizeImageMimeType(file.ContentType, file.FileName);
                if (mime == null)
                    return BadRequest(new { message = $"Desteklenmeyen görsel biçimi: '{file.FileName}'. JPG, PNG, WEBP, GIF veya HEIC yükleyin." });

                images.Add(new MediaAttachment(await ReadFileBytesAsync(file, ct), mime, file.FileName));
            }

            var audioFile = form.Files.GetFile("audio");
            if (audioFile != null)
            {
                var (audioAttachment, audioError) = await ReadAudioFileAsync(audioFile, ct);
                if (audioError != null)
                    return BadRequest(new { message = audioError });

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
                return BadRequest(new { message = "Geçersiz JSON istek gövdesi." });
            }
        }

        if (string.IsNullOrWhiteSpace(text) && images.Count == 0 && audio == null)
            return BadRequest(new { message = "Lütfen gönderi bilgilerini yazın, görsel ekleyin veya ses kaydı gönderin." });

        AiShipmentAnalysisResult analysis;
        try
        {
            analysis = await _geminiService.AnalyzeShipmentAsync(text, images, audio, ct);
        }
        catch (Exception ex)
        {
            return StatusCode(502, new { message = "AI analiz servisine ulaşılamadı.", detail = ex.Message });
        }

        // Turkish culture-aware district matching (guarded against empty input matching first row)
        var turkishCulture = CultureInfo.GetCultureInfo("tr-TR");
        var requestedDistrict = (analysis.DistrictName ?? string.Empty).Trim();
        var districts = await _context.Districts.ToListAsync(ct);
        var district = !string.IsNullOrWhiteSpace(requestedDistrict)
            ? districts.FirstOrDefault(d =>
                string.Equals(d.Name, requestedDistrict, StringComparison.OrdinalIgnoreCase) ||
                d.Name.ToLower(turkishCulture).Contains(requestedDistrict.ToLower(turkishCulture)))
              ?? districts.First(d => d.Id == 1)
            : districts.First(d => d.Id == 1);

        var packageType = Enum.TryParse<PackageType>(analysis.PackageType, true, out var parsedType)
            ? parsedType
            : PackageType.Box;

        var weightKg = analysis.WeightKg > 0 ? Math.Round(analysis.WeightKg, 2) : 1.0;
        var volumetricWeight = analysis.VolumetricWeight > 0 ? Math.Round(analysis.VolumetricWeight, 2) : 1.0;

        string trackingCode;
        do
        {
            trackingCode = _logisticsEngine.GenerateTrackingCode();
        } while (await _context.Shipments.AnyAsync(s => s.TrackingCode == trackingCode, ct));

        var fee = _logisticsEngine.CalculateFee(
            district,
            weightKg,
            volumetricWeight,
            analysis.IsFragile,
            analysis.IsExpress,
            analysis.IsColdChain,
            analysis.AirCargoDestinationCode
        );

        var isAddressMissing = string.IsNullOrWhiteSpace(analysis.StreetAddress);
        var isRecipientMissing = string.IsNullOrWhiteSpace(analysis.RecipientName);
        var operationNote = analysis.AiOperationNote?.Trim();
        if (isAddressMissing || isRecipientMissing)
        {
            var missingFields = new List<string>();
            if (isRecipientMissing) missingFields.Add("alıcı adı");
            if (isAddressMissing) missingFields.Add("açık adres");
            var additionalNote = $"Eksik bilgi ({string.Join(", ", missingFields)}): Kabul öncesinde göndericiyle teyit edilmeli.";
            operationNote = string.IsNullOrWhiteSpace(operationNote) ? additionalNote : $"{operationNote} {additionalNote}";
        }

        var sourceParts = new List<string>();
        if (images.Count > 0) sourceParts.Add($"[{images.Count} görsel]");
        if (audio != null) sourceParts.Add("[Ses kaydı]");
        if (!string.IsNullOrWhiteSpace(text)) sourceParts.Add(text);
        if (!string.IsNullOrWhiteSpace(analysis.TranscribedSummary)) sourceParts.Add($"AI Özeti: {analysis.TranscribedSummary.Trim()}");
        var rawAiInput = string.Join(" ", sourceParts);

        var airCargoCode = string.IsNullOrWhiteSpace(analysis.AirCargoDestinationCode)
            ? null
            : analysis.AirCargoDestinationCode.Trim().ToUpperInvariant();

        var shipment = new ShipmentOrder
        {
            TrackingCode = trackingCode,
            DeliveryPin = _logisticsEngine.GenerateDeliveryPin(),
            SenderName = string.IsNullOrWhiteSpace(analysis.SenderName) ? "Bireysel Gönderici" : analysis.SenderName.Trim(),
            SenderPhone = string.IsNullOrWhiteSpace(analysis.SenderPhone) ? null : analysis.SenderPhone.Trim(),
            RecipientName = isRecipientMissing ? "Belirtilmedi" : analysis.RecipientName.Trim(),
            RecipientPhone = string.IsNullOrWhiteSpace(analysis.RecipientPhone) ? null : analysis.RecipientPhone.Trim(),
            StreetAddress = isAddressMissing ? "Belirtilmedi" : analysis.StreetAddress.Trim(),
            ContentDescription = string.IsNullOrWhiteSpace(analysis.ContentDescription) ? "Paket içeriği belirtilmedi" : analysis.ContentDescription.Trim(),
            PackageType = packageType,
            WeightKg = weightKg,
            VolumetricWeight = volumetricWeight,
            IsFragile = analysis.IsFragile,
            IsExpress = analysis.IsExpress,
            IsColdChain = analysis.IsColdChain,
            AirCargoDestinationCode = airCargoCode,
            Fee = fee,
            Status = ShipmentStatus.Received,
            EstimatedDeliveryAt = _logisticsEngine.CalculateEstimatedDelivery(district, analysis.IsExpress),
            RawAiInput = rawAiInput,
            AiCustomerWarning = string.IsNullOrWhiteSpace(analysis.AiCustomerWarning) ? null : analysis.AiCustomerWarning.Trim(),
            AiOperationNote = operationNote,
            DistrictId = district.Id,
            Events = new List<ShipmentEvent>
            {
                new()
                {
                    Status = ShipmentStatus.Received,
                    Description = airCargoCode == null
                        ? $"Kargo kaydı oluşturuldu. Konak hub kabulü bekleniyor ({district.Name} / {LogisticsEngine.GetCorridorLabel(district.Corridor)} Koridoru)."
                        : $"Hava kargo aktarma kaydı oluşturuldu (ADB → {airCargoCode})."
                }
            }
        };

        _context.Shipments.Add(shipment);
        await _context.SaveChangesAsync(ct);

        return Ok(new
        {
            shipment.Id,
            shipment.TrackingCode,
            shipment.DeliveryPin,
            shipment.SenderName,
            shipment.RecipientName,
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
            shipment.Fee,
            Status = shipment.Status.ToString(),
            shipment.EstimatedDeliveryAt,
            shipment.AiCustomerWarning,
            shipment.AiOperationNote,
            TranscribedSummary = string.IsNullOrWhiteSpace(analysis.TranscribedSummary) ? null : analysis.TranscribedSummary.Trim()
        });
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

    // GET: api/shipments/track/VL-10482
    [HttpGet("track/{trackingCode}")]
    public async Task<IActionResult> TrackShipment(string trackingCode)
    {
        var normalizedCode = trackingCode.Trim().ToUpper();
        var shipment = await _context.Shipments
            .Include(s => s.District)
            .Include(s => s.DeliveryRoute).ThenInclude(r => r!.Vehicle)
            .Include(s => s.Events.OrderBy(e => e.Timestamp))
            .FirstOrDefaultAsync(s => s.TrackingCode == normalizedCode);

        if (shipment == null)
            return NotFound(new { message = "Bu takip koduna ait gönderi bulunamadı." });

        return Ok(new
        {
            shipment.TrackingCode,
            shipment.SenderName,
            shipment.RecipientName,
            District = shipment.District.Name,
            Corridor = shipment.District.Corridor.ToString(),
            shipment.District.Latitude,
            shipment.District.Longitude,
            shipment.ContentDescription,
            PackageType = shipment.PackageType.ToString(),
            shipment.WeightKg,
            shipment.VolumetricWeight,
            shipment.IsFragile,
            shipment.IsExpress,
            shipment.IsColdChain,
            shipment.AirCargoDestinationCode,
            shipment.Fee,
            Status = shipment.Status.ToString(),
            StatusCode = (int)shipment.Status,
            shipment.CreatedAt,
            shipment.EstimatedDeliveryAt,
            shipment.AiCustomerWarning,
            AssignedVehicle = shipment.DeliveryRoute?.Vehicle != null
                ? $"{shipment.DeliveryRoute.Vehicle.LicensePlate} ({shipment.DeliveryRoute.Vehicle.MakeModel})"
                : null,
            Events = shipment.Events.Select(e => new
            {
                Status = e.Status.ToString(),
                e.Description,
                e.Timestamp
            })
        });
    }

    // GET: api/shipments
    [Authorize]
    [HttpGet]
    public async Task<IActionResult> GetShipments([FromQuery] string? status, [FromQuery] string? corridor)
    {
        var query = _context.Shipments
            .Include(s => s.District)
            .Include(s => s.DeliveryRoute).ThenInclude(r => r!.Vehicle)
            .AsQueryable();

        if (!string.IsNullOrWhiteSpace(status) && Enum.TryParse<ShipmentStatus>(status, true, out var parsedStatus))
            query = query.Where(s => s.Status == parsedStatus);

        if (!string.IsNullOrWhiteSpace(corridor) && Enum.TryParse<CorridorType>(corridor, true, out var parsedCorridor))
            query = query.Where(s => s.District.Corridor == parsedCorridor);

        var shipments = await query
            .OrderByDescending(s => s.CreatedAt)
            .Select(s => new
            {
                s.Id,
                s.TrackingCode,
                s.DeliveryPin,
                s.SenderName,
                s.RecipientName,
                s.RecipientPhone,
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
                s.Fee,
                Status = s.Status.ToString(),
                s.AiCustomerWarning,
                s.AiOperationNote,
                DispatchCode = s.DeliveryRoute != null ? s.DeliveryRoute.DispatchCode : null,
                VehiclePlate = s.DeliveryRoute != null ? s.DeliveryRoute.Vehicle.LicensePlate : null,
                s.CreatedAt,
                s.EstimatedDeliveryAt
            })
            .ToListAsync();

        return Ok(shipments);
    }

    // PATCH: api/shipments/5/status
    [Authorize]
    [HttpPatch("{id}/status")]
    public async Task<IActionResult> UpdateStatus(int id, [FromBody] UpdateStatusRequest request)
    {
        var shipment = await _context.Shipments.FindAsync(id);
        if (shipment == null)
            return NotFound(new { message = "Kargo bulunamadı." });

        if (!Enum.TryParse<ShipmentStatus>(request.NewStatus, true, out var newStatus))
            return BadRequest(new { message = "Geçersiz kargo durumu." });

        if (newStatus == ShipmentStatus.Delivered && !string.IsNullOrWhiteSpace(request.DeliveryPin))
        {
            if (request.DeliveryPin.Trim() != shipment.DeliveryPin)
                return BadRequest(new { message = "Teslimat PIN kodu hatalı." });
        }

        int? userId = int.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var parsedUserId)
            ? parsedUserId
            : null;

        shipment.Status = newStatus;
        _context.ShipmentEvents.Add(new ShipmentEvent
        {
            ShipmentOrderId = shipment.Id,
            Status = newStatus,
            Description = string.IsNullOrWhiteSpace(request.Description)
                ? $"Gönderi durumu '{LogisticsEngine.GetStatusLabel(newStatus)}' olarak güncellendi."
                : request.Description,
            PerformedByUserId = userId
        });

        await _context.SaveChangesAsync();

        return Ok(new { message = "Durum güncellendi.", shipment.TrackingCode, Status = shipment.Status.ToString() });
    }

    // GET: api/shipments/summary
    [Authorize]
    [HttpGet("summary")]
    public async Task<IActionResult> GetSummary()
    {
        var shipments = await _context.Shipments.ToListAsync();
        var availableVehicleCount = await _context.Vehicles.CountAsync(v => v.IsAvailable);
        var totalVehicleCount = await _context.Vehicles.CountAsync();

        return Ok(new
        {
            TotalShipments = shipments.Count,
            PendingShipments = shipments.Count(s => s.Status == ShipmentStatus.Received || s.Status == ShipmentStatus.InTransit),
            OutForDeliveryShipments = shipments.Count(s => s.Status == ShipmentStatus.OutForDelivery),
            DeliveredShipments = shipments.Count(s => s.Status == ShipmentStatus.Delivered),
            TotalRevenue = shipments.Where(s => s.Status != ShipmentStatus.Cancelled).Sum(s => s.Fee),
            AvailableVehicleCount = availableVehicleCount,
            TotalVehicleCount = totalVehicleCount
        });
    }
}
