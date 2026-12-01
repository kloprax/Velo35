using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Velo35.Data;
using Velo35.DTOs;
using Velo35.Models;

namespace Velo35.Controllers;

[ApiController]
[Route("api/[controller]")]
public class IletisimController : ControllerBase
{
    private readonly VeloDbContext _context;

    public IletisimController(VeloDbContext context)
    {
        _context = context;
    }

    // POST: api/iletisim (Herkese açık)
    [HttpPost]
    public async Task<IActionResult> TalepGonder([FromBody] IletisimOlusturRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.AdSoyadFirma) || string.IsNullOrWhiteSpace(request.Eposta))
            return BadRequest(new { mesaj = "Ad/Firma ve E-posta alanları zorunludur." });

        var talep = new IletisimTalebi
        {
            AdSoyadFirma = request.AdSoyadFirma.Trim(),
            Eposta = request.Eposta.Trim(),
            Mesaj = request.Mesaj.Trim()
        };

        _context.IletisimTalepleri.Add(talep);
        await _context.SaveChangesAsync();

        return Ok(new { mesaj = "Talebiniz alındı, en kısa sürede dönüş yapacağız.", talep.Id });
    }

    // GET: api/iletisim (Sadece Admin)
    [Authorize(Roles = "Admin")]
    [HttpGet]
    public async Task<IActionResult> TalepleriGetir()
    {
        var talepler = await _context.IletisimTalepleri
            .OrderByDescending(t => t.OlusturmaTarihi)
            .ToListAsync();

        return Ok(talepler);
    }

    // PATCH: api/iletisim/5/okundu (Sadece Admin)
    [Authorize(Roles = "Admin")]
    [HttpPatch("{id}/okundu")]
    public async Task<IActionResult> OkunduIsaretle(int id)
    {
        var talep = await _context.IletisimTalepleri.FindAsync(id);
        if (talep == null)
            return NotFound(new { mesaj = "Talep bulunamadı." });

        talep.OkunduMu = true;
        await _context.SaveChangesAsync();

        return Ok(new { mesaj = "Talep okundu olarak işaretlendi." });
    }
}