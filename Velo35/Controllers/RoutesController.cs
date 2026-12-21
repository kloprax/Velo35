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
[Authorize]
public class RoutesController : ControllerBase
{
    private const int ServiceMinutesPerStop = 5;

    private readonly VeloDbContext _context;
    private readonly LogisticsEngine _logisticsEngine;
    private readonly OpenRouteService _openRouteService;
    private readonly GeminiService _geminiService;
    private readonly EmailService _emailService;

    public RoutesController(
        VeloDbContext context,
        LogisticsEngine logisticsEngine,
        OpenRouteService openRouteService,
        GeminiService geminiService,
        EmailService emailService)
    {
        _context = context;
        _logisticsEngine = logisticsEngine;
        _openRouteService = openRouteService;
        _geminiService = geminiService;
        _emailService = emailService;
    }

    // GET: api/routes/pending-overview
    [Authorize(Roles = "Admin,Staff")]
    [HttpGet("pending-overview")]
    public async Task<IActionResult> GetPendingOverview(CancellationToken ct)
    {
        var pending = await _context.Shipments
            .Include(s => s.District)
            .Where(s => s.DeliveryRouteId == null
                        && (s.Status == ShipmentStatus.Received || s.Status == ShipmentStatus.InTransit))
            .ToListAsync(ct);

        var vehicles = await _context.Vehicles.ToListAsync(ct);
        var availableVehicles = vehicles.Where(v => v.IsAvailable).ToList();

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
                Districts = items.Select(s => s.District.Name).Distinct().OrderBy(n => n).ToList()
            };
        }).ToList();

        return Ok(new
        {
            TotalPendingShipments = pending.Count,
            TotalPendingWeightKg = Math.Round(pending.Sum(s => s.WeightKg), 1),
            AvailableVehicleCount = availableVehicles.Count,
            AvailableColdChainVehicleCount = availableVehicles.Count(v => v.HasColdChain),
            TotalVehicleCount = vehicles.Count,
            OrsConfigured = _openRouteService.IsConfigured,
            Hub = new
            {
                Name = OpenRouteService.HubLabel,
                Latitude = OpenRouteService.HubLatitude,
                Longitude = OpenRouteService.HubLongitude
            },
            Corridors = corridors
        });
    }

    // POST: api/routes (Single corridor optimization & dispatch)
    [Authorize(Roles = "Admin")]
    [HttpPost]
    public async Task<IActionResult> CreateRoute([FromBody] CreateRouteRequest request, CancellationToken ct)
    {
        if (!Enum.TryParse<CorridorType>(request.Corridor, true, out var corridor))
            return BadRequest(new { message = "Geçersiz koridor. (Merkez, Kuzey, Dogu, Guney, Bati)" });

        var availableVehicles = await _context.Vehicles
            .Where(v => v.IsAvailable)
            .OrderBy(v => v.CapacityKg)
            .ToListAsync(ct);

        int? userId = ParseCurrentUserId();
        var (createdRoutes, errorStatus, errorMessage) = await OptimizeAndDispatchCorridorAsync(
            corridor,
            availableVehicles,
            userId,
            includeAiBrief: true,
            ct);

        if (errorMessage != null)
        {
            return errorStatus == 409
                ? Conflict(new { message = errorMessage })
                : BadRequest(new { message = errorMessage });
        }

        var primary = createdRoutes[0];
        return Ok(BuildRouteDto(primary, includeDeliveryPin: true));
    }

    // POST: api/routes/morning-dispatch (One-click morning corridor optimization & vehicle assignment)
    [Authorize(Roles = "Admin")]
    [HttpPost("morning-dispatch")]
    public async Task<IActionResult> CreateMorningDispatch([FromBody] MorningDispatchRequest? request, CancellationToken ct)
    {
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

        // Check which corridors actually have pending shipments and prioritize express/cold-chain corridors first
        var pendingByCorridor = await _context.Shipments
            .Include(s => s.District)
            .Where(s => s.DeliveryRouteId == null
                        && (s.Status == ShipmentStatus.Received || s.Status == ShipmentStatus.InTransit)
                        && requestedCorridors.Contains(s.District.Corridor))
            .ToListAsync(ct);

        if (pendingByCorridor.Count == 0)
            return BadRequest(new { message = "Seçilen koridorlarda sabah dağıtımı bekleyen kargo bulunmuyor." });

        var activeCorridors = requestedCorridors
            .Where(c => pendingByCorridor.Any(s => s.District.Corridor == c))
            .OrderByDescending(c => pendingByCorridor.Any(s => s.District.Corridor == c && s.IsColdChain))
            .ThenByDescending(c => pendingByCorridor.Any(s => s.District.Corridor == c && s.IsExpress))
            .ThenByDescending(c => pendingByCorridor.Count(s => s.District.Corridor == c))
            .ToList();

        var availableVehicles = await _context.Vehicles
            .Where(v => v.IsAvailable)
            .OrderBy(v => v.CapacityKg)
            .ToListAsync(ct);

        if (availableVehicles.Count == 0)
            return Conflict(new { message = "Sabah dağıtımı için müsait araç bulunamadı." });

        var createdRoutes = new List<DeliveryRoute>();
        var skippedCorridors = new List<object>();

        foreach (var corridor in activeCorridors)
        {
            var (routes, _, errorMessage) = await OptimizeAndDispatchCorridorAsync(
                corridor,
                availableVehicles,
                userId,
                includeAiBrief,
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
        var pinEmailsSent = createdRoutes.SelectMany(r => r.Shipments).Count(s => s.PinEmailSentAt.HasValue);
        var emailSummary = pinEmailsSent > 0 ? $" · {pinEmailsSent} alıcıya teslimat PIN e-postası gönderildi" : string.Empty;

        return Ok(new
        {
            message = $"Sabah dağıtımı optimize edildi: {corridorCount} koridor için {createdRoutes.Count} sefer başlatıldı ({totalAssigned} kargo{emailSummary}).",
            createdRouteCount = createdRoutes.Count,
            assignedShipmentCount = totalAssigned,
            pinEmailsSent,
            skippedCorridors,
            routes = createdRoutes.Select(r => BuildRouteDto(r, includeDeliveryPin: true)).ToList()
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
            .FirstOrDefaultAsync(r => r.Id == id, ct);

        if (route == null)
            return NotFound(new { message = "Sefer bulunamadı." });

        if (route.IsCompleted)
            return BadRequest(new { message = "Tamamlanmış sefer üstlenilemez." });

        if (route.AssignedCourierId.HasValue && route.AssignedCourierId.Value != currentUserId.Value)
            return Conflict(new { message = "Bu sefer başka bir dağıtıcıya atanmış." });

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

        var remainingActiveStops = route.Shipments.Count(s => s.Status == ShipmentStatus.OutForDelivery);
        if (remainingActiveStops > 0)
            return BadRequest(new { message = $"Seferi tamamlamadan önce kalan {remainingActiveStops} durağı 'Teslim Edildi' veya 'Şubeye İade / Aktarmada' olarak işaretleyin." });

        // Teslim edilemeyip şubeye iade edilen (InTransit) kargoların sefer bağını çöz ki bir sonraki dağıtım planına tekrar girebilsinler
        var returnedToHubCount = 0;
        foreach (var stop in route.Shipments.Where(s => s.Status == ShipmentStatus.InTransit || s.Status == ShipmentStatus.Received))
        {
            stop.DeliveryRouteId = null;
            stop.RouteStopOrder = null;
            returnedToHubCount++;
        }

        route.IsCompleted = true;
        route.Vehicle.IsAvailable = true;
        await _context.SaveChangesAsync(ct);

        var returnNote = returnedToHubCount > 0
            ? $" Şubeye iade edilen {returnedToHubCount} kargo yeniden dağıtım havuzuna aktarıldı."
            : string.Empty;

        return Ok(new { message = $"{route.DispatchCode} seferi tamamlandı, {route.Vehicle.LicensePlate} tekrar filoya döndü.{returnNote}" });
    }

    private async Task<(List<DeliveryRoute> Routes, int ErrorStatus, string? ErrorMessage)> OptimizeAndDispatchCorridorAsync(
        CorridorType corridor,
        List<Vehicle> availableVehicles,
        int? userId,
        bool includeAiBrief,
        CancellationToken ct)
    {
        var pendingShipments = await _context.Shipments
            .Include(s => s.District)
            .Where(s => s.District.Corridor == corridor
                        && s.DeliveryRouteId == null
                        && (s.Status == ShipmentStatus.Received || s.Status == ShipmentStatus.InTransit))
            .OrderBy(s => s.District.DistanceFromKonakKm)
            .ToListAsync(ct);

        if (pendingShipments.Count == 0)
            return (new List<DeliveryRoute>(), 400, $"{LogisticsEngine.GetCorridorLabel(corridor)} koridorunda dağıtım bekleyen kargo yok.");

        // 1. Resolve coordinates for each pending shipment via OpenRouteService Geocoding (cached on ShipmentOrder)
        foreach (var shipment in pendingShipments)
        {
            if (shipment.GeocodedLatitude.HasValue && shipment.GeocodedLongitude.HasValue)
                continue;

            var geo = await _openRouteService.GeocodeAddressAsync(shipment.StreetAddress, shipment.District, ct);
            shipment.GeocodedLatitude = geo.Latitude;
            shipment.GeocodedLongitude = geo.Longitude;
            shipment.GeocodeSource = geo.Source;
        }

        // 2. Choose minimal suitable vehicle pool for this corridor
        double totalWeightKg = pendingShipments.Sum(s => s.WeightKg);
        bool requiresColdChain = pendingShipments.Any(s => s.IsColdChain);
        bool hasPallet = pendingShipments.Any(s => s.PackageType == PackageType.Pallet);

        var candidateVehicles = SelectCandidateVehiclesForCorridor(
            availableVehicles,
            totalWeightKg,
            requiresColdChain,
            hasPallet);

        if (candidateVehicles.Count == 0)
            return (new List<DeliveryRoute>(), 409, $"{LogisticsEngine.GetCorridorLabel(corridor)} koridorundaki yük profiline uygun müsait araç bulunamadı.");

        // 3. Optimize vehicle assignment & stop order via OpenRouteService VROOM
        var stopInputs = pendingShipments.Select(s => new OptimizationStopInput(
            s.Id,
            s.GeocodedLatitude ?? s.District.Latitude,
            s.GeocodedLongitude ?? s.District.Longitude,
            s.WeightKg,
            s.IsColdChain,
            s.PackageType == PackageType.Pallet,
            s.IsExpress
        )).ToList();

        var vehicleInputs = candidateVehicles.Select(v => new OptimizationVehicleInput(
            v.Id,
            v.CapacityKg,
            v.HasColdChain,
            v.Type == VehicleType.Truck || v.Type == VehicleType.Van
        )).ToList();

        var (plans, usedLiveOptimization) = await _openRouteService.OptimizeAssignmentsAsync(stopInputs, vehicleInputs, ct);
        if (plans.Count == 0)
            return (new List<DeliveryRoute>(), 409, $"{LogisticsEngine.GetCorridorLabel(corridor)} koridoru için araç kapasitesi yetersiz.");

        var shipmentById = pendingShipments.ToDictionary(s => s.Id);
        var vehicleById = candidateVehicles.ToDictionary(v => v.Id);
        var corridorLabel = LogisticsEngine.GetCorridorLabel(corridor);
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
            var totalEstimatedMinutes = directions.DrivingDurationMinutes + (orderedShipments.Count * ServiceMinutesPerStop);
            var routeWeightKg = Math.Round(orderedShipments.Sum(s => s.WeightKg), 1);

            var dispatchCode = await GenerateUniqueDispatchCodeAsync(ct);

            // 5. Generate Gemini Turkish courier dispatch brief alongside ORS route metrics
            string? aiBrief = null;
            if (includeAiBrief)
            {
                var stopSummaries = orderedShipments.Select((s, i) =>
                {
                    var flags = new List<string>();
                    if (s.IsExpress) flags.Add("EKSPRES");
                    if (s.IsFragile) flags.Add("KIRILACAK");
                    if (s.IsColdChain) flags.Add("SOĞUK ZİNCİR");
                    if (!string.IsNullOrWhiteSpace(s.AirCargoDestinationCode)) flags.Add($"ADB→{s.AirCargoDestinationCode}");
                    var flagText = flags.Count > 0 ? $" [{string.Join(", ", flags)}]" : "";
                    var noteText = !string.IsNullOrWhiteSpace(s.AiOperationNote) ? $" (Not: {s.AiOperationNote})" : "";
                    return $"{i + 1}. {s.TrackingCode} | {s.District.Name} - {s.StreetAddress} | {s.RecipientName} | {s.WeightKg} kg{flagText}{noteText}";
                }).ToList();

                var vehicleSummary = $"{vehicle.LicensePlate} — {vehicle.MakeModel} ({LogisticsEngine.GetVehicleTypeLabel(vehicle.Type)}, {vehicle.CapacityKg} kg kapasite)";
                aiBrief = await _geminiService.GenerateDispatchBriefAsync(
                    corridorLabel,
                    dispatchCode,
                    vehicleSummary,
                    routeWeightKg,
                    directions.TotalDistanceKm,
                    totalEstimatedMinutes,
                    stopSummaries,
                    ct);
            }

            aiBrief ??= BuildDeterministicBrief(corridorLabel, vehicle, orderedShipments, routeWeightKg, directions.TotalDistanceKm, totalEstimatedMinutes);

            var providerLabel = (usedLiveOptimization || directions.UsedLiveOrs)
                ? (includeAiBrief ? "OpenRouteService + Gemini" : "OpenRouteService")
                : "Yerel Optimizasyon";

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
                CreatedByUserId = userId
            };

            vehicle.IsAvailable = false;
            availableVehicles.Remove(vehicle);

            _context.DeliveryRoutes.Add(route);
            await _context.SaveChangesAsync(ct);

            var dispatchedEmailTargets = new List<(ShipmentOrder Shipment, bool IsRegenerated)>();
            for (int i = 0; i < orderedShipments.Count; i++)
            {
                var shipment = orderedShipments[i];
                var leg = i < directions.StopLegs.Count ? directions.StopLegs[i] : new LegMetric(0, 0);

                // Seçenek B: Teslimat PIN kodu güvenlik gereği kargo dağıtıma çıktığı anda üretilir (tekrar dağıtıma çıkıyorsa yenilenir)
                var wasPreviouslyDispatched = !string.IsNullOrWhiteSpace(shipment.DeliveryPin) && shipment.DeliveryPin != "----";
                shipment.DeliveryPin = _logisticsEngine.GenerateDeliveryPin();
                ShipmentsController.ClearPinLockout(shipment.Id);

                shipment.DeliveryRouteId = route.Id;
                shipment.Status = ShipmentStatus.OutForDelivery;
                shipment.RouteStopOrder = i + 1;
                shipment.LegDistanceKm = leg.DistanceKm;
                shipment.LegDurationMinutes = leg.DurationMinutes;

                _context.ShipmentEvents.Add(new ShipmentEvent
                {
                    ShipmentOrderId = shipment.Id,
                    Status = ShipmentStatus.OutForDelivery,
                    Description = $"{dispatchCode} seferiyle {vehicle.LicensePlate} ({vehicle.MakeModel}) aracına {i + 1}. durak olarak yüklendi, dağıtıma çıktı.",
                    PerformedByUserId = userId
                });

                if (!string.IsNullOrWhiteSpace(shipment.RecipientEmail))
                    dispatchedEmailTargets.Add((shipment, wasPreviouslyDispatched));
            }

            route.Shipments = orderedShipments;
            await _context.SaveChangesAsync(ct);

            // Dağıtıma çıkan her kargonun alıcısına 4 haneli teslimat PIN kodunu e-posta ile ilet
            var anyPinEmailSent = false;
            foreach (var (targetShipment, isRegenerated) in dispatchedEmailTargets)
            {
                var (sent, _) = await _emailService.SendDeliveryPinEmailAsync(
                    targetShipment,
                    targetShipment.District.Name,
                    isRegenerated,
                    ct);
                if (sent)
                {
                    targetShipment.PinEmailSentAt = DateTime.UtcNow;
                    anyPinEmailSent = true;
                }
            }
            if (anyPinEmailSent)
                await _context.SaveChangesAsync(ct);

            createdRoutes.Add(route);
        }

        return (createdRoutes, 200, null);
    }

    private List<Vehicle> SelectCandidateVehiclesForCorridor(
        List<Vehicle> availableVehicles,
        double totalWeightKg,
        bool requiresColdChain,
        bool hasPallet)
    {
        if (availableVehicles.Count == 0)
            return new List<Vehicle>();

        // Ideal case: one right-sized vehicle handles the entire corridor cleanly
        var singleVehicle = _logisticsEngine.SelectSuitableVehicle(
            availableVehicles,
            totalWeightKg,
            requiresColdChain,
            hasPallet);

        if (singleVehicle != null)
            return new List<Vehicle> { singleVehicle };

        // Split case: e.g., mixed cold-chain + heavy load or total weight > largest single vehicle
        var pool = new List<Vehicle>();
        if (requiresColdChain)
        {
            pool.AddRange(availableVehicles.Where(v => v.HasColdChain).OrderBy(v => v.CapacityKg));
            pool.AddRange(availableVehicles.Where(v => !v.HasColdChain).OrderByDescending(v => v.CapacityKg));
        }
        else
        {
            pool.AddRange(availableVehicles.Where(v => !v.HasColdChain).OrderByDescending(v => v.CapacityKg));
            pool.AddRange(availableVehicles.Where(v => v.HasColdChain).OrderBy(v => v.CapacityKg));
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
        if (stops.Any(s => !string.IsNullOrWhiteSpace(s.AirCargoDestinationCode))) specials.Add("ADB hava kargo");

        var specialText = specials.Count > 0
            ? $" Özel öncelikler ({string.Join(", ", specials)}) için paketleri korumalı sabitleyin."
            : "";

        return $"{corridorLabel} Koridoru için {vehicle.LicensePlate} aracına {stops.Count} durak ({totalWeightKg:F1} kg, {totalDistanceKm:F1} km, ~{estimatedMinutes} dk) atandı. " +
               $"Son durak ({last.District.Name}) iç kısma, ilk durak ({first.District.Name} — {first.TrackingCode}) kapıya yakın olacak şekilde yükleyin.{specialText}";
    }

    private static object BuildRouteDto(DeliveryRoute route, bool includeDeliveryPin = false)
    {
        var orderedShipments = route.Shipments
            .OrderBy(s => s.RouteStopOrder ?? int.MaxValue)
            .ThenBy(s => s.District.DistanceFromKonakKm)
            .ToList();

        var routePath = ParseRouteGeometry(route.RouteGeometryJson, orderedShipments);

        return new
        {
            route.Id,
            route.DispatchCode,
            Corridor = route.Corridor.ToString(),
            route.TotalDistanceKm,
            route.EstimatedDurationMinutes,
            route.IsCompleted,
            route.CreatedAt,
            route.AiDispatchBrief,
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
            DeliveredCount = orderedShipments.Count(s => s.Status == ShipmentStatus.Delivered),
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
                s.RecipientName,
                s.RecipientPhone,
                District = s.District.Name,
                s.StreetAddress,
                s.ContentDescription,
                Latitude = s.GeocodedLatitude ?? s.District.Latitude,
                Longitude = s.GeocodedLongitude ?? s.District.Longitude,
                GeocodeSource = s.GeocodeSource ?? "DistrictFallback",
                s.WeightKg,
                PackageType = s.PackageType.ToString(),
                s.IsFragile,
                s.IsExpress,
                s.IsColdChain,
                s.AirCargoDestinationCode,
                s.AiOperationNote,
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
