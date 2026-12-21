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
[Authorize(Roles = "Admin,Staff,Courier")]
public class VehiclesController : ControllerBase
{
    private readonly VeloDbContext _context;

    public VehiclesController(VeloDbContext context)
    {
        _context = context;
    }

    // GET: api/vehicles
    [HttpGet]
    public async Task<IActionResult> GetFleet()
    {
        var vehicles = await _context.Vehicles
            .OrderBy(v => v.Id)
            .Select(v => new
            {
                v.Id,
                v.LicensePlate,
                v.MakeModel,
                Type = v.Type.ToString(),
                v.CapacityKg,
                v.HasColdChain,
                v.IsAvailable
            })
            .ToListAsync();

        return Ok(vehicles);
    }

    // POST: api/vehicles
    [Authorize(Roles = "Admin")]
    [HttpPost]
    public async Task<IActionResult> CreateVehicle([FromBody] CreateVehicleRequest request)
    {
        if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.LicensePlate) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.MakeModel))
        {
            return BadRequest(new { message = InputSecurityGuard.DefaultRejectionMessage });
        }

        var normalizedPlate = request.LicensePlate.Trim().ToUpper();
        if (await _context.Vehicles.AnyAsync(v => v.LicensePlate == normalizedPlate))
            return BadRequest(new { message = "Bu plaka zaten kayıtlı." });

        if (!Enum.TryParse<VehicleType>(request.Type, true, out var vehicleType))
            return BadRequest(new { message = "Geçersiz araç tipi. (Motokurye, Panelvan, Kamyonet, Frigorifik)" });

        var vehicle = new Vehicle
        {
            LicensePlate = normalizedPlate,
            MakeModel = request.MakeModel.Trim(),
            Type = vehicleType,
            CapacityKg = request.CapacityKg,
            HasColdChain = request.HasColdChain,
            IsAvailable = true
        };

        _context.Vehicles.Add(vehicle);
        await _context.SaveChangesAsync();

        return Ok(new { message = "Araç filoya eklendi.", vehicle.Id, vehicle.LicensePlate });
    }

    // PATCH: api/vehicles/5/availability
    [Authorize(Roles = "Admin")]
    [HttpPatch("{id}/availability")]
    public async Task<IActionResult> UpdateAvailability(int id, [FromQuery] bool isAvailable)
    {
        var vehicle = await _context.Vehicles.FindAsync(id);
        if (vehicle == null)
            return NotFound(new { message = "Araç bulunamadı." });

        vehicle.IsAvailable = isAvailable;
        await _context.SaveChangesAsync();

        return Ok(new { message = "Araç durumu güncellendi.", vehicle.LicensePlate, vehicle.IsAvailable });
    }
}
