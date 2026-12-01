using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Velo35.Data;

namespace Velo35.Controllers;

[ApiController]
[Route("api/[controller]")]
public class IlceController : ControllerBase
{
    private readonly VeloDbContext _context;

    public IlceController(VeloDbContext context)
    {
        _context = context;
    }

    // GET: api/ilce (Herkese açık - Harita ve ilçe listesi)
    [HttpGet]
    public async Task<IActionResult> IlceleriGetir()
    {
        var ilceler = await _context.Ilceler
            .OrderBy(i => i.Id)
            .Select(i => new
            {
                i.Id,
                i.Ad,
                i.Sehir,
                Koridor = i.Koridor.ToString(),
                i.KonakMesafeKm,
                i.Enlem,
                i.Boylam
            })
            .ToListAsync();

        return Ok(ilceler);
    }
}