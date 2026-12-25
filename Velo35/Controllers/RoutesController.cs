using System.Security.Claims;
using System.Text.Json;
using System.Text.RegularExpressions;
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
[Authorize]
public class RoutesController : ControllerBase
{
    private const int ServiceMinutesPerStop = 5;
    private const int PalletServiceMinutesPerStop = 15;

    private readonly VeloDbContext _context;
    private readonly LogisticsEngine _logisticsEngine;
    private readonly OpenRouteService _openRouteService;
    private readonly GeminiService _geminiService;
    private readonly EmailService _emailService;
    private readonly AzureSpeechService _azureSpeechService;
    private readonly GeminiTtsService _geminiTtsService;
    private readonly IConfiguration _config;

    public RoutesController(
        VeloDbContext context,
        LogisticsEngine logisticsEngine,
        OpenRouteService openRouteService,
        GeminiService geminiService,
        EmailService emailService,
        AzureSpeechService azureSpeechService,
        GeminiTtsService geminiTtsService,
        IConfiguration config)
    {
        _context = context;
        _logisticsEngine = logisticsEngine;
        _openRouteService = openRouteService;
        _geminiService = geminiService;
        _emailService = emailService;
        _azureSpeechService = azureSpeechService;
        _geminiTtsService = geminiTtsService;
        _config = config;
    }

    // GET: api/routes/pending-overview
    [Authorize(Roles = "Admin,Staff,Courier")]
    [HttpGet("pending-overview")]
    public async Task<IActionResult> GetPendingOverview(CancellationToken ct)
    {
        var isCourier = User.IsInRole("Courier");

        var pending = await _context.Shipments
            .Include(s => s.District)
            .Include(s => s.OriginDistrict)
            .Where(s => s.DeliveryRouteId == null
                        && (s.Status == ShipmentStatus.Received || s.Status == ShipmentStatus.InTransit)
                        && s.IsPickedUp
                        && !s.IsAirportHandedOver
                        && s.DeliveryAttemptCount < 2)
            .OrderByDescending(s => s.IsExpress)
            .ThenByDescending(s => s.IsColdChain)
            .ThenBy(s => s.District.DistanceFromKonakKm)
            .ToListAsync(ct);

        var vehicles = await _context.Vehicles
            .OrderBy(v => v.Id)
            .ToListAsync(ct);
        var availableVehicles = vehicles.Where(v => v.IsAvailable).ToList();

        var activeRoutesByCourier = await _context.DeliveryRoutes
            .Where(r => !r.IsCompleted && r.AssignedCourierId != null)
            .Select(r => new { CourierId = r.AssignedCourierId!.Value, r.DispatchCode })
            .ToListAsync(ct);
        var busyCourierMap = activeRoutesByCourier
            .GroupBy(x => x.CourierId)
            .ToDictionary(g => g.Key, g => g.First().DispatchCode);

        var activeCouriers = await _context.Users
            .Where(u => u.Role == UserRole.Courier && u.IsActive)
            .OrderBy(u => u.FullName)
            .ToListAsync(ct);
        var idleCourierCount = activeCouriers.Count(c => !busyCourierMap.ContainsKey(c.Id));

        var corridorOrder = new[]
        {
            CorridorType.North,
            CorridorType.South,
            CorridorType.Central,
            CorridorType.East,
            CorridorType.West
        };

        var corridors = corridorOrder.Select(c =>
        {
            var items = pending.Where(s => s.District.Corridor == c).ToList();
            return new
            {
                Corridor = c.ToString(),
                Label = LogisticsEngine.GetCorridorLabel(c),
                PendingCount = items.Count,
                TotalWeightKg = Math.Round(items.Sum(s => s.WeightKg), 1),
                ExpressCount = items.Count(s => s.IsExpress),
                ColdChainCount = items.Count(s => s.IsColdChain),
                PalletCount = items.Count(s => s.PackageType == PackageType.Pallet),
                AirCargoCount = items.Count(s => !string.IsNullOrWhiteSpace(s.AirCargoDestinationCode)),
                HighSecurityCount = items.Count(ShipmentsController.IsHighSecurityShipment),
                Districts = items.Select(s => s.District.Name).Distinct().OrderBy(n => n).ToList()
            };
        }).ToList();

        var readyShipments = pending.Select(s => new
        {
            s.Id,
            s.TrackingCode,
            Corridor = s.District.Corridor.ToString(),
            CorridorLabel = LogisticsEngine.GetCorridorLabel(s.District.Corridor),
            District = s.District.Name,
            DistanceKm = s.District.DistanceFromKonakKm,
            s.StreetAddress,
            s.RecipientName,
            s.ContentDescription,
            PackageType = s.PackageType.ToString(),
            s.WeightKg,
            s.VolumetricWeight,
            s.IsExpress,
            s.IsFragile,
            s.IsColdChain,
            s.AirCargoDestinationCode,
            IsHighSecurity = ShipmentsController.IsHighSecurityShipment(s),
            s.IsDoorPickup,
            OriginDistrict = s.OriginDistrict?.Name,
            s.DeliveryAttemptCount
        }).ToList();

        var vehicleDtos = vehicles.Select(v => new
        {
            v.Id,
            v.LicensePlate,
            v.MakeModel,
            Type = v.Type.ToString(),
            TypeLabel = LogisticsEngine.GetVehicleTypeLabel(v.Type),
            v.CapacityKg,
            v.HasColdChain,
            v.IsAvailable
        }).ToList();

        var courierDtos = isCourier
            ? null
            : activeCouriers.Select(c => new
            {
                c.Id,
                c.FullName,
                c.Email,
                HasActiveRoute = busyCourierMap.ContainsKey(c.Id),
                ActiveDispatchCode = busyCourierMap.TryGetValue(c.Id, out var code) ? code : null
            }).ToList();

        return Ok(new
        {
            TotalPendingShipments = pending.Count,
            TotalPendingWeightKg = Math.Round(pending.Sum(s => s.WeightKg), 1),
            AvailableVehicleCount = availableVehicles.Count,
            AvailableColdChainVehicleCount = availableVehicles.Count(v => v.HasColdChain),
            AvailableSecureCourierCount = availableVehicles.Count(v => v.Type == VehicleType.SecureCourier),
            TotalVehicleCount = vehicles.Count,
            AvailableCourierCount = idleCourierCount,
            TotalCourierCount = activeCouriers.Count,
            OrsConfigured = _openRouteService.IsConfigured,
            Hub = new
            {
                Name = OpenRouteService.HubLabel,
                Latitude = OpenRouteService.HubLatitude,
                Longitude = OpenRouteService.HubLongitude
            },
            Corridors = corridors,
            ReadyShipments = readyShipments,
            Vehicles = vehicleDtos,
            Couriers = courierDtos
        });
    }

    // POST: api/routes (Corridor or custom parcel selection dispatch — Admin, Staff & Courier)
    [Authorize(Roles = "Admin,Staff,Courier")]
    [HttpPost]
    public async Task<IActionResult> CreateRoute([FromBody] CreateRouteRequest? request, CancellationToken ct)
    {
        var isAdmin = User.IsInRole("Admin");
        var isCourier = User.IsInRole("Courier");
        int? currentUserId = ParseCurrentUserId();

        var requestedIds = request?.ShipmentIds?
            .Where(id => id > 0)
            .Distinct()
            .ToList();
        bool hasExplicitShipments = requestedIds != null && requestedIds.Count > 0;

        CorridorType? parsedCorridor = null;
        if (!string.IsNullOrWhiteSpace(request?.Corridor))
        {
            if (!Enum.TryParse<CorridorType>(request.Corridor, true, out var c))
                return BadRequest(new { message = "Geçersiz koridor. (Central, North, East, South, West)" });
            parsedCorridor = c;
        }

        if (!hasExplicitShipments && !parsedCorridor.HasValue)
            return BadRequest(new { message = "Lütfen bir dağıtım koridoru veya en az bir hazır kargo seçin." });

        // Kurye kendi panelinden dağıtıma çıkıyorsa: tek aktif sefer kuralı + doğrudan kendisine ata
        var courierQueue = new Queue<User>();
        if (isCourier)
        {
            if (!currentUserId.HasValue)
                return Unauthorized();

            var activeCourierUser = await _context.Users
                .FirstOrDefaultAsync(u => u.Id == currentUserId.Value && u.Role == UserRole.Courier && u.IsActive, ct);
            if (activeCourierUser == null)
                return Forbid();

            var existingActive = await _context.DeliveryRoutes
                .FirstOrDefaultAsync(r => !r.IsCompleted && r.AssignedCourierId == currentUserId.Value, ct);
            if (existingActive != null)
            {
                return Conflict(new
                {
                    message = $"Üzerinizde zaten aktif bir sefer bulunuyor ({existingActive.DispatchCode}). Yeni araçla dağıtıma çıkmadan önce mevcut seferinizi tamamlayın."
                });
            }

            courierQueue.Enqueue(activeCourierUser);
        }
        else if (request?.CourierUserId.HasValue == true)
        {
            var chosenCourier = await _context.Users
                .FirstOrDefaultAsync(u => u.Id == request.CourierUserId.Value && u.Role == UserRole.Courier && u.IsActive, ct);
            if (chosenCourier == null)
                return BadRequest(new { message = "Seçilen dağıtıcı hesabı bulunamadı veya aktif değil." });

            var existingActive = await _context.DeliveryRoutes
                .FirstOrDefaultAsync(r => !r.IsCompleted && r.AssignedCourierId == chosenCourier.Id, ct);
            if (existingActive != null)
            {
                return Conflict(new
                {
                    message = $"{chosenCourier.FullName} dağıtıcısının üzerinde zaten aktif bir sefer bulunuyor ({existingActive.DispatchCode})."
                });
            }

            courierQueue.Enqueue(chosenCourier);
        }
        else if (request?.AutoAssignCourier ?? true)
        {
            foreach (var idle in await GetIdleCouriersAsync(ct))
                courierQueue.Enqueue(idle);
        }

        // Araç havuzu: Belirli bir VehicleId seçilmişse (kuryeye tüm filo açık!) onu doğrula; seçilmemişse tüm müsait filo
        Vehicle? explicitVehicle = null;
        List<Vehicle> availableVehicles;
        if (request?.VehicleId.HasValue == true)
        {
            explicitVehicle = await _context.Vehicles.FirstOrDefaultAsync(v => v.Id == request.VehicleId.Value, ct);
            if (explicitVehicle == null)
                return NotFound(new { message = "Seçilen araç filoda bulunamadı." });
            if (!explicitVehicle.IsAvailable)
                return Conflict(new { message = $"{explicitVehicle.LicensePlate} ({explicitVehicle.MakeModel}) şu an başka bir aktif seferde görevde. Lütfen müsait bir araç seçin." });

            availableVehicles = new List<Vehicle> { explicitVehicle };
        }
        else
        {
            availableVehicles = await _context.Vehicles
                .Where(v => v.IsAvailable)
                .OrderBy(v => v.CapacityKg)
                .ToListAsync(ct);
        }

        var includeAiBrief = request?.IncludeAiBrief ?? true;
        var (createdRoutes, errorStatus, errorMessage) = await OptimizeAndDispatchCorridorAsync(
            parsedCorridor,
            availableVehicles,
            currentUserId,
            includeAiBrief,
            courierQueue,
            explicitVehicle,
            hasExplicitShipments ? requestedIds : null,
            ct);

        if (errorMessage != null)
        {
            return errorStatus == 409
                ? Conflict(new { message = errorMessage })
                : BadRequest(new { message = errorMessage });
        }

        var primary = createdRoutes[0];
        var totalStops = createdRoutes.Sum(r => r.Shipments.Count);
        var assignedText = primary.AssignedCourier != null
            ? $" · Dağıtıcı: {primary.AssignedCourier.FullName}"
            : " · Açık sefer havuzuna eklendi";
        var summaryMsg = createdRoutes.Count == 1
            ? $"{primary.DispatchCode} seferi {primary.Vehicle.LicensePlate} ({primary.Vehicle.MakeModel}) ile başlatıldı ({totalStops} kargo{assignedText})."
            : $"{createdRoutes.Count} sefer başlatıldı ({totalStops} kargo{assignedText}).";

        return Ok(BuildRouteDto(primary, includeDeliveryPin: isAdmin, message: summaryMsg));
    }

    // POST: api/routes/morning-dispatch (One-click morning corridor optimization, vehicle & auto-courier assignment)
    [Authorize(Roles = "Admin,Staff")]
    [HttpPost("morning-dispatch")]
    public async Task<IActionResult> CreateMorningDispatch([FromBody] MorningDispatchRequest? request, CancellationToken ct)
    {
        var isAdmin = User.IsInRole("Admin");
        var requestedCorridors = new List<CorridorType>();
        if (request?.Corridors != null && request.Corridors.Count > 0)
        {
            foreach (var name in request.Corridors)
            {
                if (!Enum.TryParse<CorridorType>(name, true, out var parsed))
                    return BadRequest(new { message = $"Geçersiz koridor: {name}" });

                if (!requestedCorridors.Contains(parsed))
                    requestedCorridors.Add(parsed);
            }
        }
        else
        {
            requestedCorridors.AddRange(new[]
            {
                CorridorType.North,
                CorridorType.South,
                CorridorType.Central,
                CorridorType.East,
                CorridorType.West
            });
        }

        var includeAiBrief = request?.IncludeAiBrief ?? true;
        int? userId = ParseCurrentUserId();

        // Yalnızca fiziksel olarak şubede/kapıdan teslim alınmış (IsPickedUp) ve dağıtıma hazır kargoları dikkate al
        var pendingByCorridor = await _context.Shipments
            .Include(s => s.District)
            .Where(s => s.DeliveryRouteId == null
                        && (s.Status == ShipmentStatus.Received || s.Status == ShipmentStatus.InTransit)
                        && s.IsPickedUp
                        && !s.IsAirportHandedOver
                        && s.DeliveryAttemptCount < 2
                        && requestedCorridors.Contains(s.District.Corridor))
            .ToListAsync(ct);

        if (pendingByCorridor.Count == 0)
            return BadRequest(new { message = "Seçilen koridorlarda şube kabulü tamamlanmış, dağıtıma hazır kargo bulunmuyor." });

        var activeCorridors = requestedCorridors
            .Where(c => pendingByCorridor.Any(s => s.District.Corridor == c))
            .OrderByDescending(c => pendingByCorridor.Any(s => s.District.Corridor == c && s.IsColdChain))
            .ThenByDescending(c => pendingByCorridor.Any(s => s.District.Corridor == c && s.IsExpress))
            .ThenByDescending(c => pendingByCorridor.Count(s => s.District.Corridor == c))
            .ToList();

        var courierQueue = new Queue<User>();
        if (request?.CourierUserId.HasValue == true)
        {
            var chosenCourier = await _context.Users
                .FirstOrDefaultAsync(u => u.Id == request.CourierUserId.Value && u.Role == UserRole.Courier && u.IsActive, ct);
            if (chosenCourier == null)
                return BadRequest(new { message = "Seçilen dağıtıcı hesabı bulunamadı veya aktif değil." });

            var existingActive = await _context.DeliveryRoutes
                .FirstOrDefaultAsync(r => !r.IsCompleted && r.AssignedCourierId == chosenCourier.Id, ct);
            if (existingActive != null)
                return Conflict(new { message = $"{chosenCourier.FullName} dağıtıcısının üzerinde zaten aktif bir sefer bulunuyor ({existingActive.DispatchCode})." });

            courierQueue.Enqueue(chosenCourier);
        }
        else if (request?.AutoAssignCourier ?? true)
        {
            foreach (var idle in await GetIdleCouriersAsync(ct))
                courierQueue.Enqueue(idle);
        }

        Vehicle? explicitVehicle = null;
        List<Vehicle> availableVehicles;
        if (request?.VehicleId.HasValue == true && activeCorridors.Count == 1)
        {
            explicitVehicle = await _context.Vehicles.FirstOrDefaultAsync(v => v.Id == request.VehicleId.Value, ct);
            if (explicitVehicle == null)
                return NotFound(new { message = "Seçilen araç filoda bulunamadı." });
            if (!explicitVehicle.IsAvailable)
                return Conflict(new { message = $"{explicitVehicle.LicensePlate} aracı şu an görevde." });
            availableVehicles = new List<Vehicle> { explicitVehicle };
        }
        else
        {
            availableVehicles = await _context.Vehicles
                .Where(v => v.IsAvailable)
                .OrderBy(v => v.CapacityKg)
                .ToListAsync(ct);
        }

        if (availableVehicles.Count == 0)
            return Conflict(new { message = "Dağıtım başlatmak için müsait araç bulunamadı." });

        var createdRoutes = new List<DeliveryRoute>();
        var skippedCorridors = new List<object>();

        foreach (var corridor in activeCorridors)
        {
            var (routes, _, errorMessage) = await OptimizeAndDispatchCorridorAsync(
                corridor,
                availableVehicles,
                userId,
                includeAiBrief,
                courierQueue,
                explicitVehicle,
                null,
                ct);

            if (errorMessage != null)
            {
                skippedCorridors.Add(new
                {
                    Corridor = corridor.ToString(),
                    Label = LogisticsEngine.GetCorridorLabel(corridor),
                    Reason = errorMessage
                });
            }
            else
            {
                createdRoutes.AddRange(routes);
            }
        }

        if (createdRoutes.Count == 0)
            return Conflict(new { message = "Bekleyen yük profillerine uygun müsait araç bulunamadığı için sefer oluşturulamadı.", skippedCorridors });

        var totalAssigned = createdRoutes.Sum(r => r.Shipments.Count);
        var corridorCount = createdRoutes.Select(r => r.Corridor).Distinct().Count();
        var courierAssignedRoutes = createdRoutes.Where(r => r.AssignedCourier != null).ToList();
        var openPoolCount = createdRoutes.Count - courierAssignedRoutes.Count;
        var pinEmailsSent = createdRoutes.SelectMany(r => r.Shipments).Count(s => s.PinEmailSentAt.HasValue);

        var detailParts = new List<string> { $"{totalAssigned} kargo" };
        if (courierAssignedRoutes.Count > 0)
        {
            var names = string.Join(", ", courierAssignedRoutes.Select(r => r.AssignedCourier!.FullName).Distinct());
            detailParts.Add($"{courierAssignedRoutes.Count} sefer otomatik atandı ({names})");
        }
        if (openPoolCount > 0)
            detailParts.Add($"{openPoolCount} sefer açık havuzda");
        if (pinEmailsSent > 0)
            detailParts.Add($"{pinEmailsSent} PIN maili gönderildi");

        return Ok(new
        {
            message = $"Dağıtım optimize edildi: {corridorCount} koridor için {createdRoutes.Count} sefer başlatıldı ({string.Join(" · ", detailParts)}).",
            createdRouteCount = createdRoutes.Count,
            assignedShipmentCount = totalAssigned,
            autoAssignedCourierCount = courierAssignedRoutes.Count,
            openRouteCount = openPoolCount,
            pinEmailsSent,
            skippedCorridors,
            routes = createdRoutes.Select(r => BuildRouteDto(r, includeDeliveryPin: isAdmin)).ToList()
        });
    }

    // GET: api/routes
    [HttpGet]
    public async Task<IActionResult> GetRoutes(CancellationToken ct)
    {
        var isAdmin = User.IsInRole("Admin");
        var isCourier = User.IsInRole("Courier");
        var currentUserId = ParseCurrentUserId();

        var query = _context.DeliveryRoutes
            .Include(r => r.Vehicle)
            .Include(r => r.AssignedCourier)
            .Include(r => r.Shipments).ThenInclude(s => s.District)
            .Include(r => r.Shipments).ThenInclude(s => s.OriginDistrict)
            .AsQueryable();

        if (isCourier)
        {
            query = query.Where(r =>
                (currentUserId.HasValue && r.AssignedCourierId == currentUserId.Value) ||
                (r.AssignedCourierId == null && !r.IsCompleted));
        }

        var routes = await query
            .OrderByDescending(r => r.CreatedAt)
            .ToListAsync(ct);

        // Güvenlik: Teslimat PIN kodu yalnızca alıcıya e-posta ile iletilir; API üzerinden sadece Admin override için erişebilir
        return Ok(routes.Select(r => BuildRouteDto(r, includeDeliveryPin: isAdmin)).ToList());
    }

    // PATCH: api/routes/5/assign-courier (Admin/Staff — assign or unassign a courier)
    [Authorize(Roles = "Admin,Staff")]
    [HttpPatch("{id}/assign-courier")]
    public async Task<IActionResult> AssignCourier(int id, [FromBody] AssignCourierRequest request, CancellationToken ct)
    {
        var route = await _context.DeliveryRoutes
            .Include(r => r.Vehicle)
            .Include(r => r.AssignedCourier)
            .Include(r => r.Shipments).ThenInclude(s => s.District)
            .Include(r => r.Shipments).ThenInclude(s => s.OriginDistrict)
            .FirstOrDefaultAsync(r => r.Id == id, ct);

        if (route == null)
            return NotFound(new { message = "Sefer bulunamadı." });

        if (route.IsCompleted)
            return BadRequest(new { message = "Tamamlanmış sefere dağıtıcı atanamaz." });

        var isAdmin = User.IsInRole("Admin");
        if (!request.CourierUserId.HasValue)
        {
            route.AssignedCourierId = null;
            route.AssignedCourier = null;
            await _context.SaveChangesAsync(ct);
            return Ok(new { message = $"{route.DispatchCode} seferindeki dağıtıcı ataması kaldırıldı.", route = BuildRouteDto(route, includeDeliveryPin: isAdmin) });
        }

        var courier = await _context.Users.FirstOrDefaultAsync(
            u => u.Id == request.CourierUserId.Value && u.Role == UserRole.Courier && u.IsActive,
            ct);

        if (courier == null)
            return BadRequest(new { message = "Geçerli ve aktif bir dağıtıcı hesabı seçin." });

        // Kural 1: Bir dağıtıcı aynı anda yalnızca 1 aktif sefer üstlenebilir
        var existingActive = await _context.DeliveryRoutes
            .FirstOrDefaultAsync(r => !r.IsCompleted && r.AssignedCourierId == courier.Id && r.Id != route.Id, ct);
        if (existingActive != null)
            return Conflict(new { message = $"{courier.FullName} dağıtıcısının üzerinde zaten aktif bir sefer bulunuyor ({existingActive.DispatchCode})." });

        route.AssignedCourierId = courier.Id;
        route.AssignedCourier = courier;
        await _context.SaveChangesAsync(ct);

        return Ok(new { message = $"{route.DispatchCode} seferi {courier.FullName} dağıtıcısına atandı.", route = BuildRouteDto(route, includeDeliveryPin: isAdmin) });
    }

    // POST: api/routes/5/claim (Courier — claim an unassigned active route)
    [Authorize(Roles = "Courier")]
    [HttpPost("{id}/claim")]
    public async Task<IActionResult> ClaimRoute(int id, CancellationToken ct)
    {
        var currentUserId = ParseCurrentUserId();
        if (!currentUserId.HasValue)
            return Unauthorized();

        var route = await _context.DeliveryRoutes
            .Include(r => r.Vehicle)
            .Include(r => r.AssignedCourier)
            .Include(r => r.Shipments).ThenInclude(s => s.District)
            .Include(r => r.Shipments).ThenInclude(s => s.OriginDistrict)
            .FirstOrDefaultAsync(r => r.Id == id, ct);

        if (route == null)
            return NotFound(new { message = "Sefer bulunamadı." });

        if (route.IsCompleted)
            return BadRequest(new { message = "Tamamlanmış sefer üstlenilemez." });

        if (route.AssignedCourierId.HasValue && route.AssignedCourierId.Value != currentUserId.Value)
            return Conflict(new { message = "Bu sefer başka bir dağıtıcıya atanmış." });

        // Kural 1: Tek aktif sefer kilidi — kurye aynı anda ikinci bir aracı/seferi üstlenemez
        var existingActiveRoute = await _context.DeliveryRoutes
            .FirstOrDefaultAsync(r => !r.IsCompleted && r.AssignedCourierId == currentUserId.Value && r.Id != route.Id, ct);
        if (existingActiveRoute != null)
            return Conflict(new { message = $"Üzerinizde zaten aktif bir sefer bulunuyor ({existingActiveRoute.DispatchCode}). Yeni sefer üstlenmeden önce mevcut seferinizi tamamlayın." });

        var courier = await _context.Users.FirstOrDefaultAsync(
            u => u.Id == currentUserId.Value && u.Role == UserRole.Courier && u.IsActive,
            ct);

        if (courier == null)
            return Forbid();

        route.AssignedCourierId = courier.Id;
        route.AssignedCourier = courier;
        await _context.SaveChangesAsync(ct);

        return Ok(new { message = $"{route.DispatchCode} seferini üstlendiniz.", route = BuildRouteDto(route, includeDeliveryPin: false) });
    }

    // PATCH: api/routes/5/complete
    [Authorize(Roles = "Admin,Staff,Courier")]
    [HttpPatch("{id}/complete")]
    public async Task<IActionResult> CompleteRoute(int id, CancellationToken ct)
    {
        var route = await _context.DeliveryRoutes
            .Include(r => r.Vehicle)
            .Include(r => r.Shipments)
            .FirstOrDefaultAsync(r => r.Id == id, ct);

        if (route == null)
            return NotFound(new { message = "Sefer bulunamadı." });

        var isCourier = User.IsInRole("Courier");
        var currentUserId = ParseCurrentUserId();

        if (isCourier && (!currentUserId.HasValue || route.AssignedCourierId != currentUserId.Value))
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "Yalnızca size atanmış seferi tamamlayabilirsiniz." });

        var remainingActiveStops = route.Shipments.Count(s =>
            s.Status == ShipmentStatus.OutForDelivery ||
            (!string.IsNullOrWhiteSpace(s.AirCargoDestinationCode) &&
             s.Status == ShipmentStatus.InTransit &&
             !s.IsAirportHandedOver));
        if (remainingActiveStops > 0)
            return BadRequest(new { message = $"Seferi tamamlamadan önce kalan {remainingActiveStops} durağı 'Teslim Edildi', 'Havalimanına Devredildi' veya 'Şubeye İade' olarak işaretleyin." });

        // Teslim edilemeyip şubeye iade edilen (InTransit) kargoların sefer bağını çöz ki 2. deneme için tekrar havuza dönebilsinler
        // Havalimanına devredilen (IsAirportHandedOver) veya 2. denemeyi aşan paketler İzmir dağıtım havuzuna geri sokulmaz
        var returnedToHubCount = 0;
        var heldAtBranchCount = 0;
        foreach (var stop in route.Shipments.Where(s => (s.Status == ShipmentStatus.InTransit || s.Status == ShipmentStatus.Received) && !s.IsAirportHandedOver))
        {
            stop.DeliveryRouteId = null;
            stop.RouteStopOrder = null;
            if (stop.DeliveryAttemptCount >= 2) heldAtBranchCount++;
            else returnedToHubCount++;
        }

        route.IsCompleted = true;
        route.Vehicle.IsAvailable = true;
        await _context.SaveChangesAsync(ct);

        var returnParts = new List<string>();
        if (returnedToHubCount > 0) returnParts.Add($"Şubeye iade edilen {returnedToHubCount} kargo sonraki dağıtım havuzuna aktarıldı.");
        if (heldAtBranchCount > 0) returnParts.Add($"2. denemede teslim edilemeyen {heldAtBranchCount} kargo şubeden teslim beklemeye alındı.");
        var returnNote = returnParts.Count > 0 ? $" {string.Join(" ", returnParts)}" : string.Empty;

        return Ok(new { message = $"{route.DispatchCode} seferi tamamlandı, {route.Vehicle.LicensePlate} tekrar filoya döndü.{returnNote}" });
    }

    // GET: api/routes/5/brief-audio (Switchable TTS: Gemini default, Azure standby, browser fallback signal)
    [Authorize(Roles = "Admin,Staff,Courier")]
    [HttpGet("{id}/brief-audio")]
    public async Task<IActionResult> GetBriefAudio(int id, CancellationToken ct)
    {
        var route = await _context.DeliveryRoutes
            .Include(r => r.Shipments)
            .AsNoTracking()
            .FirstOrDefaultAsync(r => r.Id == id, ct);

        if (route == null)
            return NotFound(new { message = "Sefer bulunamadı." });

        if (User.IsInRole("Courier"))
        {
            var currentUserId = ParseCurrentUserId();
            if (route.AssignedCourierId.HasValue && route.AssignedCourierId.Value != currentUserId)
                return StatusCode(StatusCodes.Status403Forbidden, new { message = "Yalnızca size atanmış veya açık seferlerin sesli brifingine erişebilirsiniz." });
        }

        var cleanBrief = SanitizeDispatchBrief(route.AiDispatchBrief, route.Shipments);
        if (string.IsNullOrWhiteSpace(cleanBrief))
            return NotFound(new { message = "Bu sefer için brifing metni bulunmuyor." });

        var provider = _config["Tts:Provider"]?.Trim();
        if (string.Equals(provider, "Azure", StringComparison.OrdinalIgnoreCase))
        {
            if (!_azureSpeechService.IsConfigured)
                return StatusCode(StatusCodes.Status503ServiceUnavailable, new { fallback = "browser", message = "Azure Speech yapılandırılmadı." });

            var mp3Bytes = await _azureSpeechService.SynthesizeTurkishMp3Async(cleanBrief, ct);
            if (mp3Bytes == null || mp3Bytes.Length == 0)
                return StatusCode(StatusCodes.Status503ServiceUnavailable, new { fallback = "browser", message = "Ses sentezi şu an kullanılamıyor." });

            return File(mp3Bytes, "audio/mpeg");
        }

        if (!_geminiTtsService.IsConfigured)
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { fallback = "browser", message = "Gemini TTS yapılandırılmadı." });

        var geminiAudio = await _geminiTtsService.SynthesizeTurkishAudioAsync(cleanBrief, ct);
        if (geminiAudio == null || geminiAudio.Value.Bytes.Length == 0)
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { fallback = "browser", message = "Ses sentezi şu an kullanılamıyor." });

        return File(geminiAudio.Value.Bytes, geminiAudio.Value.ContentType);
    }

    private async Task<List<User>> GetIdleCouriersAsync(CancellationToken ct)
    {
        var busyIds = await _context.DeliveryRoutes
            .Where(r => !r.IsCompleted && r.AssignedCourierId != null)
            .Select(r => r.AssignedCourierId!.Value)
            .Distinct()
            .ToListAsync(ct);

        return await _context.Users
            .Where(u => u.Role == UserRole.Courier && u.IsActive && !busyIds.Contains(u.Id))
            .OrderBy(u => u.Id)
            .ToListAsync(ct);
    }

    private async Task<(List<DeliveryRoute> Routes, int ErrorStatus, string? ErrorMessage)> OptimizeAndDispatchCorridorAsync(
        CorridorType? requestedCorridor,
        List<Vehicle> availableVehicles,
        int? userId,
        bool includeAiBrief,
        Queue<User> courierQueue,
        Vehicle? explicitVehicle,
        List<int>? explicitShipmentIds,
        CancellationToken ct)
    {
        var query = _context.Shipments
            .Include(s => s.District)
            .Include(s => s.OriginDistrict)
            .Where(s => s.DeliveryRouteId == null
                        && (s.Status == ShipmentStatus.Received || s.Status == ShipmentStatus.InTransit)
                        && s.IsPickedUp
                        && !s.IsAirportHandedOver
                        && s.DeliveryAttemptCount < 2);

        if (explicitShipmentIds != null && explicitShipmentIds.Count > 0)
        {
            query = query.Where(s => explicitShipmentIds.Contains(s.Id));
            if (requestedCorridor.HasValue)
                query = query.Where(s => s.District.Corridor == requestedCorridor.Value);
        }
        else if (requestedCorridor.HasValue)
        {
            query = query.Where(s => s.District.Corridor == requestedCorridor.Value);
        }

        var pendingShipments = await query
            .OrderByDescending(s => s.IsExpress)
            .ThenBy(s => s.District.DistanceFromKonakKm)
            .ToListAsync(ct);

        if (pendingShipments.Count == 0)
        {
            var emptyLabel = requestedCorridor.HasValue
                ? $"{LogisticsEngine.GetCorridorLabel(requestedCorridor.Value)} koridorunda"
                : "Seçilen listede";
            return (new List<DeliveryRoute>(), 400, $"{emptyLabel} şube kabulü tamamlanmış, dağıtıma hazır kargo yok.");
        }

        var corridor = requestedCorridor ?? pendingShipments
            .GroupBy(s => s.District.Corridor)
            .OrderByDescending(g => g.Count())
            .ThenByDescending(g => g.Max(x => x.District.DistanceFromKonakKm))
            .First().Key;
        var corridorLabel = LogisticsEngine.GetCorridorLabel(corridor);

        // 1. Resolve coordinates in parallel via OpenRouteService Geocoding (cached on ShipmentOrder)
        var unGeocoded = pendingShipments
            .Where(s => !s.GeocodedLatitude.HasValue || !s.GeocodedLongitude.HasValue)
            .ToList();
        if (unGeocoded.Count > 0)
        {
            using var geocodeGate = new SemaphoreSlim(4);
            var geocodeTasks = unGeocoded.Select(async s =>
            {
                await geocodeGate.WaitAsync(ct);
                try
                {
                    var geo = await _openRouteService.GeocodeAddressAsync(s.StreetAddress, s.District, ct);
                    return (Shipment: s, Geo: geo);
                }
                finally
                {
                    geocodeGate.Release();
                }
            }).ToList();

            var geoResults = await Task.WhenAll(geocodeTasks);
            foreach (var item in geoResults)
            {
                item.Shipment.GeocodedLatitude = item.Geo.Latitude;
                item.Shipment.GeocodedLongitude = item.Geo.Longitude;
                item.Shipment.GeocodeSource = item.Geo.Source;
            }
        }

        // 2. Choose vehicle pool (explicit user/courier choice OR automatic optimal selection)
        double totalWeightKg = Math.Round(pendingShipments.Sum(s => s.WeightKg), 1);
        double totalBillableLoad = Math.Round(pendingShipments.Sum(s => Math.Max(s.WeightKg, s.VolumetricWeight)), 1);
        double maxStopDesi = pendingShipments.Max(s => s.VolumetricWeight);
        bool requiresColdChain = pendingShipments.Any(s => s.IsColdChain);
        bool requiresHighSecurity = pendingShipments.Any(ShipmentsController.IsHighSecurityShipment);
        bool hasPallet = pendingShipments.Any(s => s.PackageType == PackageType.Pallet);
        double maxStopDistanceKm = pendingShipments.Max(s => s.District.DistanceFromKonakKm);

        List<Vehicle> candidateVehicles;
        if (explicitVehicle != null)
        {
            if (requiresHighSecurity && explicitVehicle.Type == VehicleType.Motorcycle)
            {
                return (
                    new List<DeliveryRoute>(),
                    400,
                    "Değerli veya ruhsata tabi yüksek güvenlikli gönderiler motokurye ile taşınamaz. Lütfen Özel Sevk (Ford Transit Courier) veya kapalı kasa bir araç seçin."
                );
            }
            if (totalWeightKg > explicitVehicle.CapacityKg)
            {
                return (
                    new List<DeliveryRoute>(),
                    400,
                    $"Seçilen kargoların toplam ağırlığı ({totalWeightKg:F1} kg), {explicitVehicle.LicensePlate} ({explicitVehicle.MakeModel}) aracının {explicitVehicle.CapacityKg} kg kapasitesini aşıyor. Lütfen daha yüksek kapasiteli bir araç seçin."
                );
            }
            candidateVehicles = new List<Vehicle> { explicitVehicle };
        }
        else
        {
            candidateVehicles = SelectCandidateVehiclesForCorridor(
                availableVehicles,
                totalWeightKg,
                requiresColdChain,
                hasPallet,
                maxStopDistanceKm,
                totalBillableLoad,
                maxStopDesi,
                requiresHighSecurity);

            if (candidateVehicles.Count == 0)
                return (new List<DeliveryRoute>(), 409, $"{corridorLabel} koridorundaki yük profiline uygun müsait araç bulunamadı.");
        }

        // 3. Optimize vehicle assignment & stop order via OpenRouteService VROOM
        // Kullanıcı/kurye açıkça bir araç seçtiyse soğuk zincir veya palet kısıtından geri çevirme; seçtiği araca yükle
        bool relaxVehicleConstraints = explicitVehicle != null;
        var stopInputs = pendingShipments.Select(s => new OptimizationStopInput(
            s.Id,
            s.GeocodedLatitude ?? s.District.Latitude,
            s.GeocodedLongitude ?? s.District.Longitude,
            s.WeightKg,
            relaxVehicleConstraints ? false : s.IsColdChain,
            relaxVehicleConstraints ? false : (s.PackageType == PackageType.Pallet),
            s.IsExpress,
            relaxVehicleConstraints ? false : ShipmentsController.IsHighSecurityShipment(s)
        )).ToList();

        var vehicleInputs = candidateVehicles.Select(v => new OptimizationVehicleInput(
            v.Id,
            v.CapacityKg,
            relaxVehicleConstraints ? true : v.HasColdChain,
            relaxVehicleConstraints ? true : (v.Type == VehicleType.Truck || v.Type == VehicleType.Van || v.Type == VehicleType.Refrigerated || v.Type == VehicleType.SecureCourier),
            relaxVehicleConstraints ? true : (v.Type != VehicleType.Motorcycle),
            v.Type == VehicleType.SecureCourier
        )).ToList();

        var (plans, usedLiveOptimization) = await _openRouteService.OptimizeAssignmentsAsync(stopInputs, vehicleInputs, ct);
        if (plans.Count == 0)
            return (new List<DeliveryRoute>(), 409, $"{corridorLabel} koridoru için araç kapasitesi yetersiz.");

        var shipmentById = pendingShipments.ToDictionary(s => s.Id);
        var vehicleById = candidateVehicles.ToDictionary(v => v.Id);
        var createdRoutes = new List<DeliveryRoute>();

        foreach (var plan in plans)
        {
            if (!vehicleById.TryGetValue(plan.VehicleId, out var vehicle))
                continue;

            var orderedShipments = plan.OrderedShipmentIds
                .Where(id => shipmentById.ContainsKey(id))
                .Select(id => shipmentById[id])
                .ToList();

            if (orderedShipments.Count == 0)
                continue;

            // 4. Compute real road polyline, distance, and duration via OpenRouteService Directions GeoJSON
            var orderedCoords = orderedShipments
                .Select(s => new GeoCoordinate(s.GeocodedLatitude ?? s.District.Latitude, s.GeocodedLongitude ?? s.District.Longitude))
                .ToList();

            var directions = await _openRouteService.GetDirectionsAsync(orderedCoords, ct);
            var stopServiceMinutes = orderedShipments.Sum(s =>
                s.PackageType == PackageType.Pallet ? PalletServiceMinutesPerStop : ServiceMinutesPerStop);
            var totalEstimatedMinutes = directions.DrivingDurationMinutes + stopServiceMinutes;
            var routeWeightKg = Math.Round(orderedShipments.Sum(s => s.WeightKg), 1);

            var dispatchCode = await GenerateUniqueDispatchCodeAsync(ct);

            // 5. Generate Gemini Turkish courier dispatch brief (6 sn hızlı zaman aşımı + deterministik yedek, seferi asla bekletmez)
            string? aiBrief = null;
            if (includeAiBrief)
            {
                var stopSummaries = orderedShipments.Select((s, i) =>
                {
                    var flags = new List<string>();
                    if (s.IsExpress) flags.Add("EKSPRES");
                    if (s.IsFragile) flags.Add("KIRILACAK");
                    if (s.IsColdChain) flags.Add("SOĞUK ZİNCİR");
                    if (ShipmentsController.IsHighSecurityShipment(s)) flags.Add("ÖZEL SEVK");
                    var isAirStop = !string.IsNullOrWhiteSpace(s.AirCargoDestinationCode);
                    if (isAirStop) flags.Add($"ADB HAVALİMANI AKTARMA→{s.AirCargoDestinationCode}");
                    var flagText = flags.Count > 0 ? $" [{string.Join(", ", flags)}]" : "";
                    var cleanOpNote = ShipmentsController.SanitizeOperationNoteForDispatch(s.AiOperationNote, isAirStop);
                    var noteText = !string.IsNullOrWhiteSpace(cleanOpNote) ? $" (Not: {cleanOpNote})" : "";
                    return isAirStop
                        ? $"{i + 1}. {s.TrackingCode} | ADB Havalimanı Kargo Terminali (Çözüm Ortağı Devri → {s.AirCargoDestinationCode}) | {s.WeightKg} kg{flagText}{noteText}"
                        : $"{i + 1}. {s.TrackingCode} | {s.District.Name} - {s.StreetAddress} | {s.RecipientName} | {s.WeightKg} kg{flagText}{noteText}";
                }).ToList();

                var vehicleSummary = $"{vehicle.LicensePlate} — {vehicle.MakeModel} ({LogisticsEngine.GetVehicleTypeLabel(vehicle.Type)}, {vehicle.CapacityKg} kg kapasite)";
                try
                {
                    using var briefCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                    briefCts.CancelAfter(TimeSpan.FromSeconds(6));
                    aiBrief = await _geminiService.GenerateDispatchBriefAsync(
                        corridorLabel,
                        dispatchCode,
                        vehicleSummary,
                        routeWeightKg,
                        directions.TotalDistanceKm,
                        totalEstimatedMinutes,
                        stopSummaries,
                        briefCts.Token);
                }
                catch
                {
                    // Gemini meşgulse deterministik yükleme brifingine düş
                    aiBrief = null;
                }
            }

            var usedGeminiBrief = !string.IsNullOrWhiteSpace(aiBrief);
            aiBrief ??= BuildDeterministicBrief(corridorLabel, vehicle, orderedShipments, routeWeightKg, directions.TotalDistanceKm, totalEstimatedMinutes);
            aiBrief = SanitizeDispatchBrief(aiBrief, orderedShipments);

            var providerLabel = (usedLiveOptimization || directions.UsedLiveOrs)
                ? (usedGeminiBrief ? "OpenRouteService + Gemini" : "OpenRouteService")
                : "Yerel Optimizasyon";

            // Otomatik veya seçili dağıtıcı ataması (kuyrukta boşta aktif kurye varsa tek aktif sefer kuralıyla ata)
            User? assignedCourier = courierQueue.Count > 0 ? courierQueue.Dequeue() : null;

            var route = new DeliveryRoute
            {
                DispatchCode = dispatchCode,
                Corridor = corridor,
                TotalDistanceKm = directions.TotalDistanceKm,
                EstimatedDurationMinutes = totalEstimatedMinutes,
                RouteGeometryJson = JsonSerializer.Serialize(directions.RoutePathLatLng),
                AiDispatchBrief = aiBrief,
                OptimizationProvider = providerLabel,
                VehicleId = vehicle.Id,
                Vehicle = vehicle,
                AssignedCourierId = assignedCourier?.Id,
                AssignedCourier = assignedCourier,
                CreatedByUserId = userId
            };

            vehicle.IsAvailable = false;
            availableVehicles.Remove(vehicle);

            _context.DeliveryRoutes.Add(route);
            await _context.SaveChangesAsync(ct);

            var dispatchedEmailTargets = new List<(ShipmentOrder Shipment, bool IsRegenerated)>();
            var courierSuffix = assignedCourier != null ? $" (Dağıtıcı: {assignedCourier.FullName})" : "";
            for (int i = 0; i < orderedShipments.Count; i++)
            {
                var shipment = orderedShipments[i];
                var leg = i < directions.StopLegs.Count ? directions.StopLegs[i] : new LegMetric(0, 0);

                var isAirCargo = !string.IsNullOrWhiteSpace(shipment.AirCargoDestinationCode);
                if (isAirCargo)
                {
                    // Hava kargo gönderileri müşteriye dağıtım değil ADB Havalimanı Kargo Terminaline aktarmadır; PIN üretilmez/e-posta atılmaz
                    shipment.DeliveryPin = "----";
                    ShipmentsController.ClearPinLockout(shipment);

                    shipment.DeliveryRouteId = route.Id;
                    shipment.Status = ShipmentStatus.InTransit;
                    shipment.RouteStopOrder = i + 1;
                    shipment.LegDistanceKm = leg.DistanceKm;
                    shipment.LegDurationMinutes = leg.DurationMinutes;

                    _context.ShipmentEvents.Add(new ShipmentEvent
                    {
                        ShipmentOrderId = shipment.Id,
                        Status = ShipmentStatus.InTransit,
                        Description = $"{dispatchCode} seferiyle {vehicle.LicensePlate} ({vehicle.MakeModel}) aracına {i + 1}. durak olarak yüklendi; ADB Havalimanı Kargo Terminaline aktarma için sevk edildi ({shipment.AirCargoDestinationCode}){courierSuffix}.",
                        PerformedByUserId = userId
                    });
                }
                else
                {
                    // Seçenek B: Teslimat PIN kodu güvenlik gereği kargo dağıtıma çıktığı anda üretilir (tekrar dağıtıma çıkıyorsa yenilenir)
                    var wasPreviouslyDispatched = !string.IsNullOrWhiteSpace(shipment.DeliveryPin) && shipment.DeliveryPin != "----";
                    shipment.DeliveryPin = _logisticsEngine.GenerateDeliveryPin();
                    ShipmentsController.ClearPinLockout(shipment);

                    shipment.DeliveryRouteId = route.Id;
                    shipment.Status = ShipmentStatus.OutForDelivery;
                    shipment.RouteStopOrder = i + 1;
                    shipment.LegDistanceKm = leg.DistanceKm;
                    shipment.LegDurationMinutes = leg.DurationMinutes;

                    _context.ShipmentEvents.Add(new ShipmentEvent
                    {
                        ShipmentOrderId = shipment.Id,
                        Status = ShipmentStatus.OutForDelivery,
                        Description = $"{dispatchCode} seferiyle {vehicle.LicensePlate} ({vehicle.MakeModel}) aracına {i + 1}. durak olarak yüklendi, dağıtıma çıktı{courierSuffix}.",
                        PerformedByUserId = userId
                    });

                    if (!string.IsNullOrWhiteSpace(shipment.RecipientEmail))
                        dispatchedEmailTargets.Add((shipment, wasPreviouslyDispatched));
                }
            }

            route.Shipments = orderedShipments;
            await _context.SaveChangesAsync(ct);

            // Dağıtıma çıkan her kargonun alıcısına 4 haneli teslimat PIN kodunu paralel olarak e-posta ile ilet
            if (dispatchedEmailTargets.Count > 0)
            {
                using var emailGate = new SemaphoreSlim(4);
                var emailTasks = dispatchedEmailTargets.Select(async item =>
                {
                    await emailGate.WaitAsync(ct);
                    try
                    {
                        var (sent, _) = await _emailService.SendDeliveryPinEmailAsync(
                            item.Shipment,
                            item.Shipment.District.Name,
                            item.IsRegenerated,
                            ct);
                        return (item.Shipment, Sent: sent);
                    }
                    finally
                    {
                        emailGate.Release();
                    }
                }).ToList();

                var emailResults = await Task.WhenAll(emailTasks);
                var anyPinEmailSent = false;
                foreach (var res in emailResults)
                {
                    if (res.Sent)
                    {
                        res.Shipment.PinEmailSentAt = DateTime.UtcNow;
                        anyPinEmailSent = true;
                    }
                }
                if (anyPinEmailSent)
                    await _context.SaveChangesAsync(ct);
            }

            createdRoutes.Add(route);
        }

        return (createdRoutes, 200, null);
    }

    private List<Vehicle> SelectCandidateVehiclesForCorridor(
        List<Vehicle> availableVehicles,
        double totalWeightKg,
        bool requiresColdChain,
        bool hasPallet,
        double maxStopDistanceKm,
        double totalBillableLoad = 0,
        double maxStopDesi = 0,
        bool requiresHighSecurity = false)
    {
        if (availableVehicles.Count == 0)
            return new List<Vehicle>();

        var blockMotorcycle = requiresHighSecurity ||
                              maxStopDistanceKm > LogisticsEngine.MotorcycleMaxDistanceKm ||
                              maxStopDesi > 20 ||
                              totalBillableLoad > 25;
        var eligibleVehicles = blockMotorcycle
            ? availableVehicles.Where(v => v.Type != VehicleType.Motorcycle).ToList()
            : availableVehicles;

        if (eligibleVehicles.Count == 0)
            return new List<Vehicle>();

        // Ideal case: one right-sized vehicle handles the entire corridor cleanly
        var singleVehicle = _logisticsEngine.SelectSuitableVehicle(
            eligibleVehicles,
            totalWeightKg,
            requiresColdChain,
            hasPallet,
            maxStopDistanceKm,
            totalBillableLoad,
            maxStopDesi,
            requiresHighSecurity);

        if (singleVehicle != null)
            return new List<Vehicle> { singleVehicle };

        // Split case: e.g., mixed cold-chain / high-security + heavy load or total weight > largest single vehicle
        var pool = new List<Vehicle>();
        if (requiresColdChain)
        {
            pool.AddRange(eligibleVehicles.Where(v => v.HasColdChain).OrderBy(v => v.CapacityKg));
            if (requiresHighSecurity)
                pool.AddRange(eligibleVehicles.Where(v => !v.HasColdChain && v.Type == VehicleType.SecureCourier).OrderBy(v => v.CapacityKg));
            pool.AddRange(eligibleVehicles.Where(v => !v.HasColdChain && v.Type != VehicleType.SecureCourier).OrderByDescending(v => v.CapacityKg));
        }
        else if (requiresHighSecurity)
        {
            pool.AddRange(eligibleVehicles.Where(v => v.Type == VehicleType.SecureCourier).OrderBy(v => v.CapacityKg));
            pool.AddRange(eligibleVehicles.Where(v => !v.HasColdChain && v.Type != VehicleType.SecureCourier).OrderByDescending(v => v.CapacityKg));
            pool.AddRange(eligibleVehicles.Where(v => v.HasColdChain).OrderBy(v => v.CapacityKg));
        }
        else
        {
            pool.AddRange(eligibleVehicles.Where(v => !v.HasColdChain && v.Type != VehicleType.SecureCourier).OrderByDescending(v => v.CapacityKg));
            pool.AddRange(eligibleVehicles.Where(v => v.Type == VehicleType.SecureCourier).OrderBy(v => v.CapacityKg));
            pool.AddRange(eligibleVehicles.Where(v => v.HasColdChain).OrderBy(v => v.CapacityKg));
        }

        return pool.Take(4).ToList();
    }

    private async Task<string> GenerateUniqueDispatchCodeAsync(CancellationToken ct)
    {
        var turkeyNow = DateTime.UtcNow.AddHours(3);
        string code;
        do
        {
            code = $"SFR-{turkeyNow:yyyyMMdd}-{Random.Shared.Next(100, 999)}";
        } while (await _context.DeliveryRoutes.AnyAsync(r => r.DispatchCode == code, ct));

        return code;
    }

    private static string BuildDeterministicBrief(
        string corridorLabel,
        Vehicle vehicle,
        List<ShipmentOrder> stops,
        double totalWeightKg,
        double totalDistanceKm,
        int estimatedMinutes)
    {
        var first = stops[0];
        var last = stops[^1];
        var specials = new List<string>();
        if (stops.Any(s => s.IsExpress)) specials.Add("ekspres");
        if (stops.Any(s => s.IsColdChain)) specials.Add("soğuk zincir");
        if (stops.Any(s => s.IsFragile)) specials.Add("kırılacak");
        if (stops.Any(ShipmentsController.IsHighSecurityShipment)) specials.Add("özel sevk");
        if (stops.Any(s => !string.IsNullOrWhiteSpace(s.AirCargoDestinationCode))) specials.Add("ADB hava kargo");

        var specialText = specials.Count > 0
            ? $" Özel öncelikler ({string.Join(", ", specials)}) için paketleri korumalı sabitleyin."
            : "";

        var allAirCargo = stops.All(s => !string.IsNullOrWhiteSpace(s.AirCargoDestinationCode));
        if (allAirCargo)
        {
            return $"ADB Havalimanı Kargo Terminali çözüm ortağı devri için {vehicle.LicensePlate} aracına {stops.Count} hava kargo paketi ({totalWeightKg:F1} kg, {totalDistanceKm:F1} km, ~{estimatedMinutes} dk) yüklendi. Terminalde teslimat PIN'i gerekmez; devir onayı sonrası alıcılar otomatik bilgilendirilir.{specialText}";
        }

        if (stops.Count == 1)
        {
            return $"{corridorLabel} Koridoru için {vehicle.LicensePlate} aracına tek durak ({first.District.Name} — {first.TrackingCode}, {totalWeightKg:F1} kg, {totalDistanceKm:F1} km, ~{estimatedMinutes} dk) atandı. Kolay erişimli sabit yükleme yapın.{specialText}";
        }

        return $"{corridorLabel} Koridoru için {vehicle.LicensePlate} aracına {stops.Count} durak ({totalWeightKg:F1} kg, {totalDistanceKm:F1} km, ~{estimatedMinutes} dk) atandı. " +
               $"Son durak ({last.District.Name}) iç kısma, ilk durak ({first.District.Name} — {first.TrackingCode}) kapıya yakın olacak şekilde yükleyin.{specialText}";
    }

    internal static string? SanitizeDispatchBrief(string? brief, IReadOnlyCollection<ShipmentOrder>? stops)
    {
        if (string.IsNullOrWhiteSpace(brief) || stops == null || stops.Count == 0)
            return brief;

        if (!stops.All(s => !string.IsNullOrWhiteSpace(s.AirCargoDestinationCode)))
            return brief;

        var sentences = Regex.Split(brief.Trim(), @"(?<=[\.!\?])\s+");

        static bool IsInvalidAirPinSentence(string s)
        {
            var mentionsUnnegatedPin =
                s.Contains("pin", StringComparison.OrdinalIgnoreCase) &&
                !s.Contains("gerekmez", StringComparison.OrdinalIgnoreCase) &&
                !s.Contains("istenmez", StringComparison.OrdinalIgnoreCase) &&
                !s.Contains("aranmaz", StringComparison.OrdinalIgnoreCase) &&
                !s.Contains("yoktur", StringComparison.OrdinalIgnoreCase) &&
                !s.Contains("alınmaz", StringComparison.OrdinalIgnoreCase);

            return mentionsUnnegatedPin ||
                   s.Contains("alıcı kimlik", StringComparison.OrdinalIgnoreCase) ||
                   s.Contains("teslimat esnasında alıcı", StringComparison.OrdinalIgnoreCase);
        }

        if (!sentences.Any(IsInvalidAirPinSentence))
            return brief;

        var kept = sentences.Where(s => !string.IsNullOrWhiteSpace(s) && !IsInvalidAirPinSentence(s)).ToList();

        var hasFirearmContext =
            brief.Contains("ruhsat", StringComparison.OrdinalIgnoreCase) ||
            brief.Contains("6136", StringComparison.OrdinalIgnoreCase) ||
            brief.Contains("2521", StringComparison.OrdinalIgnoreCase) ||
            stops.Any(s =>
                !string.IsNullOrWhiteSpace(s.AiOperationNote) &&
                (s.AiOperationNote.Contains("ruhsat", StringComparison.OrdinalIgnoreCase) ||
                 s.AiOperationNote.Contains("6136", StringComparison.OrdinalIgnoreCase) ||
                 s.AiOperationNote.Contains("2521", StringComparison.OrdinalIgnoreCase)));

        kept.Add(hasFirearmContext
            ? "Şube fiziki ve ruhsat kontrolü tamamlanmış olup, ADB Havalimanı Kargo Terminali çözüm ortağı devrini tutanakla tamamlayabilirsiniz; teslimat PIN'i gerekmez."
            : "ADB Havalimanı Kargo Terminali çözüm ortağı devrini tutanakla tamamlayabilirsiniz; teslimat PIN'i gerekmez.");

        return string.Join(" ", kept);
    }

    private static object BuildRouteDto(DeliveryRoute route, bool includeDeliveryPin = false, string? message = null)
    {
        var orderedShipments = route.Shipments
            .OrderBy(s => s.RouteStopOrder ?? int.MaxValue)
            .ThenBy(s => s.District.DistanceFromKonakKm)
            .ToList();

        var routePath = ParseRouteGeometry(route.RouteGeometryJson, orderedShipments);

        return new
        {
            Message = message,
            route.Id,
            route.DispatchCode,
            Corridor = route.Corridor.ToString(),
            route.TotalDistanceKm,
            route.EstimatedDurationMinutes,
            route.IsCompleted,
            route.CreatedAt,
            AiDispatchBrief = SanitizeDispatchBrief(route.AiDispatchBrief, orderedShipments),
            OptimizationProvider = route.OptimizationProvider ?? "Standart Rota",
            route.AssignedCourierId,
            AssignedCourierName = route.AssignedCourier?.FullName,
            AssignedCourierEmail = route.AssignedCourier?.Email,
            VehiclePlate = route.Vehicle.LicensePlate,
            VehicleModel = route.Vehicle.MakeModel,
            VehicleType = route.Vehicle.Type.ToString(),
            VehicleCapacityKg = route.Vehicle.CapacityKg,
            HasColdChain = route.Vehicle.HasColdChain,
            Vehicle = new
            {
                route.Vehicle.LicensePlate,
                route.Vehicle.MakeModel,
                Type = route.Vehicle.Type.ToString(),
                route.Vehicle.CapacityKg,
                route.Vehicle.HasColdChain
            },
            TotalWeightKg = Math.Round(orderedShipments.Sum(s => s.WeightKg), 1),
            ShipmentCount = orderedShipments.Count,
            DeliveredCount = orderedShipments.Count(s => s.Status == ShipmentStatus.Delivered || s.IsAirportHandedOver),
            Hub = new
            {
                Name = OpenRouteService.HubLabel,
                Latitude = OpenRouteService.HubLatitude,
                Longitude = OpenRouteService.HubLongitude
            },
            RoutePath = routePath,
            Stops = orderedShipments.Select((s, index) => new
            {
                Sequence = s.RouteStopOrder ?? (index + 1),
                ShipmentId = s.Id,
                s.TrackingCode,
                DeliveryPin = includeDeliveryPin ? s.DeliveryPin : null,
                s.SenderName,
                s.SenderPhone,
                s.RecipientName,
                s.RecipientPhone,
                District = s.District.Name,
                s.StreetAddress,
                s.ContentDescription,
                Latitude = s.GeocodedLatitude ?? s.District.Latitude,
                Longitude = s.GeocodedLongitude ?? s.District.Longitude,
                GeocodeSource = s.GeocodeSource ?? "DistrictFallback",
                s.WeightKg,
                s.VolumetricWeight,
                PackageType = s.PackageType.ToString(),
                s.IsFragile,
                s.IsExpress,
                s.IsColdChain,
                s.AirCargoDestinationCode,
                s.IsDoorPickup,
                OriginDistrict = s.OriginDistrict != null ? s.OriginDistrict.Name : null,
                s.PickupAddress,
                s.IsPickedUp,
                s.DeliveryAttemptCount,
                s.IsAirportHandedOver,
                AiOperationNote = ShipmentsController.SanitizeOperationNoteForDispatch(s.AiOperationNote, !string.IsNullOrWhiteSpace(s.AirCargoDestinationCode)),
                s.LegDistanceKm,
                s.LegDurationMinutes,
                Status = s.Status.ToString()
            }).ToList()
        };
    }

    private static List<double[]> ParseRouteGeometry(string? geometryJson, List<ShipmentOrder> orderedShipments)
    {
        if (!string.IsNullOrWhiteSpace(geometryJson))
        {
            try
            {
                var parsed = JsonSerializer.Deserialize<List<double[]>>(geometryJson);
                if (parsed != null && parsed.Count > 0)
                    return parsed;
            }
            catch
            {
                // Fall back to waypoint polyline below
            }
        }

        var fallback = new List<double[]> { new[] { OpenRouteService.HubLatitude, OpenRouteService.HubLongitude } };
        foreach (var s in orderedShipments)
        {
            fallback.Add(new[]
            {
                s.GeocodedLatitude ?? s.District.Latitude,
                s.GeocodedLongitude ?? s.District.Longitude
            });
        }
        return fallback;
    }

    private int? ParseCurrentUserId()
    {
        return int.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var uid) ? uid : null;
    }
}
