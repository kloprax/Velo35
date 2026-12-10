using System.Security.Claims;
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
    private readonly VeloDbContext _context;
    private readonly LogisticsEngine _logisticsEngine;

    public RoutesController(VeloDbContext context, LogisticsEngine logisticsEngine)
    {
        _context = context;
        _logisticsEngine = logisticsEngine;
    }

    // POST: api/routes
    [HttpPost]
    public async Task<IActionResult> CreateRoute([FromBody] CreateRouteRequest request)
    {
        if (!Enum.TryParse<CorridorType>(request.Corridor, true, out var corridor))
            return BadRequest(new { message = "Geçersiz koridor. (Merkez, Kuzey, Dogu, Guney, Bati)" });

        var pendingShipments = await _context.Shipments
            .Include(s => s.District)
            .Where(s => s.District.Corridor == corridor
                        && s.DeliveryRouteId == null
                        && (s.Status == ShipmentStatus.Received || s.Status == ShipmentStatus.InTransit))
            .OrderBy(s => s.District.DistanceFromKonakKm)
            .ToListAsync();

        if (!pendingShipments.Any())
            return BadRequest(new { message = $"{LogisticsEngine.GetCorridorLabel(corridor)} koridorunda dağıtım bekleyen kargo yok." });

        double totalWeightKg = pendingShipments.Sum(s => s.WeightKg);
        bool requiresColdChain = pendingShipments.Any(s => s.IsColdChain);
        bool hasPallet = pendingShipments.Any(s => s.PackageType == PackageType.Pallet);

        var vehicles = await _context.Vehicles.ToListAsync();
        var selectedVehicle = _logisticsEngine.SelectSuitableVehicle(vehicles, totalWeightKg, requiresColdChain, hasPallet);

        if (selectedVehicle == null)
            return Conflict(new { message = "Bu yük profiline uygun müsait araç bulunamadı." });

        // Approximate outbound distance and duration based on the farthest stop
        double farthestKm = pendingShipments.Max(s => s.District.DistanceFromKonakKm);
        double totalDistanceKm = Math.Round(farthestKm * 1.25 + (pendingShipments.Count * 1.5), 1);
        int estimatedDurationMinutes = (int)Math.Round((totalDistanceKm / 35.0) * 60 + (pendingShipments.Count * 8));

        int? userId = int.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var parsedUserId)
            ? parsedUserId
            : null;
        var dispatchCode = $"SFR-{DateTime.UtcNow:yyyyMMdd}-{Random.Shared.Next(100, 999)}";

        var route = new DeliveryRoute
        {
            DispatchCode = dispatchCode,
            Corridor = corridor,
            TotalDistanceKm = totalDistanceKm,
            EstimatedDurationMinutes = estimatedDurationMinutes,
            VehicleId = selectedVehicle.Id,
            CreatedByUserId = userId
        };

        selectedVehicle.IsAvailable = false;
        _context.DeliveryRoutes.Add(route);
        await _context.SaveChangesAsync();

        foreach (var shipment in pendingShipments)
        {
            shipment.DeliveryRouteId = route.Id;
            shipment.Status = ShipmentStatus.OutForDelivery;
            _context.ShipmentEvents.Add(new ShipmentEvent
            {
                ShipmentOrderId = shipment.Id,
                Status = ShipmentStatus.OutForDelivery,
                Description = $"{dispatchCode} seferiyle {selectedVehicle.LicensePlate} ({selectedVehicle.MakeModel}) aracına yüklendi, dağıtıma çıktı.",
                PerformedByUserId = userId
            });
        }

        await _context.SaveChangesAsync();

        return Ok(new
        {
            route.Id,
            route.DispatchCode,
            Corridor = route.Corridor.ToString(),
            route.TotalDistanceKm,
            route.EstimatedDurationMinutes,
            TotalWeightKg = totalWeightKg,
            Vehicle = new
            {
                selectedVehicle.LicensePlate,
                selectedVehicle.MakeModel,
                Type = selectedVehicle.Type.ToString(),
                selectedVehicle.CapacityKg
            },
            Stops = pendingShipments.Select((s, index) => new
            {
                Sequence = index + 1,
                s.TrackingCode,
                s.RecipientName,
                District = s.District.Name,
                s.District.Latitude,
                s.District.Longitude,
                s.StreetAddress,
                s.WeightKg
            })
        });
    }

    // GET: api/routes
    [HttpGet]
    public async Task<IActionResult> GetRoutes()
    {
        var routes = await _context.DeliveryRoutes
            .Include(r => r.Vehicle)
            .Include(r => r.Shipments).ThenInclude(s => s.District)
            .OrderByDescending(r => r.CreatedAt)
            .Select(r => new
            {
                r.Id,
                r.DispatchCode,
                Corridor = r.Corridor.ToString(),
                r.TotalDistanceKm,
                r.EstimatedDurationMinutes,
                r.IsCompleted,
                r.CreatedAt,
                VehiclePlate = r.Vehicle.LicensePlate,
                VehicleModel = r.Vehicle.MakeModel,
                ShipmentCount = r.Shipments.Count,
                Stops = r.Shipments
                    .OrderBy(s => s.District.DistanceFromKonakKm)
                    .Select(s => new
                    {
                        s.TrackingCode,
                        District = s.District.Name,
                        s.District.Latitude,
                        s.District.Longitude,
                        Status = s.Status.ToString()
                    })
            })
            .ToListAsync();

        return Ok(routes);
    }

    // PATCH: api/routes/5/complete
    [HttpPatch("{id}/complete")]
    public async Task<IActionResult> CompleteRoute(int id)
    {
        var route = await _context.DeliveryRoutes
            .Include(r => r.Vehicle)
            .FirstOrDefaultAsync(r => r.Id == id);

        if (route == null)
            return NotFound(new { message = "Sefer bulunamadı." });

        route.IsCompleted = true;
        route.Vehicle.IsAvailable = true;
        await _context.SaveChangesAsync();

        return Ok(new { message = $"{route.DispatchCode} seferi tamamlandı, {route.Vehicle.LicensePlate} tekrar filoya döndü." });
    }
}
