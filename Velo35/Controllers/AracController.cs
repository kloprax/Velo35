using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Velo35.Data;
using Velo35.DTOs;
using Velo35.Models;

namespace Velo35.Controllers;

[ApiController]
[Route("api/[controller]")]
[Authorize]
public class AracController : ControllerBase
{
    private readonly VeloDbContext _context;

    public AracController(VeloDbContext context)
    {
        _context = context;
    }

    // GET: api/arac (Admin & Personel)
    [HttpGet]
    public async Task<IActionResult> FiloyuGetir()
    {
        var araclar = await _context.Araclar
            .OrderBy(a => a.Id)
            .Select(a => new
            {
                a.Id,
                a.Plaka,
                a.MarkaModel,
                Tip = a.Tip.ToString(),
                a.KapasiteKg,
                a.SogukZincirVarMi,
                a.MusaitMi
            })
            .ToListAsync();

        return Ok(araclar);
    }

    // POST: api/arac (Sadece Admin)
    [Authorize(Roles = "Admin")]
    [HttpPost]
    public async Task<IActionResult> AracEkle([FromBody] AracEkleRequest request)
    {
        if (await _context.Araclar.AnyAsync(a => a.Plaka == request.Plaka.Trim().ToUpper()))
            return BadRequest(new { mesaj = "Bu plaka zaten kayıtlı." });

        if (!Enum.TryParse<AracTipi>(request.Tip, true, out var aracTipi))
            return BadRequest(new { mesaj = "Geçersiz araç tipi. (Motokurye, Panelvan, Kamyonet, Frigorifik)" });

        var arac = new Arac
        {
            Plaka = request.Plaka.Trim().ToUpper(),
            MarkaModel = request.MarkaModel.Trim(),
            Tip = aracTipi,
            KapasiteKg = request.KapasiteKg,
            SogukZincirVarMi = request.SogukZincirVarMi,
            MusaitMi = true
        };

        _context.Araclar.Add(arac);
        await _context.SaveChangesAsync();

        return Ok(new { mesaj = "Araç filoya eklendi.", arac.Id, arac.Plaka });
    }

    // PATCH: api/arac/5/musaitlik (Sadece Admin)
    [Authorize(Roles = "Admin")]
    [HttpPatch("{id}/musaitlik")]
    public async Task<IActionResult> MusaitlikDegistir(int id, [FromQuery] bool musaitMi)
    {
        var arac = await _context.Araclar.FindAsync(id);
        if (arac == null)
            return NotFound(new { mesaj = "Araç bulunamadı." });

        arac.MusaitMi = musaitMi;
        await _context.SaveChangesAsync();

        return Ok(new { mesaj = "Araç durumu güncellendi.", arac.Plaka, arac.MusaitMi });
    }
}