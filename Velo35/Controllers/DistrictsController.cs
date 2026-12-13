using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Velo35.Data;

namespace Velo35.Controllers;

[ApiController]
[Route("api/[controller]")]
public class DistrictsController : ControllerBase
{
    private readonly VeloDbContext _context;

    public DistrictsController(VeloDbContext context)
    {
        _context = context;
    }

    // GET: api/districts
    [HttpGet]
    public async Task<IActionResult> GetDistricts()
    {
        var districts = await _context.Districts
            .OrderBy(d => d.Id == 19 ? 1 : 0)
            .ThenBy(d => d.Corridor)
            .ThenBy(d => d.DistanceFromKonakKm)
            .Select(d => new
            {
                d.Id,
                d.Name,
                d.City,
                Corridor = d.Corridor.ToString(),
                d.DistanceFromKonakKm,
                d.Latitude,
                d.Longitude
            })
            .ToListAsync();

        return Ok(districts);
    }
}
