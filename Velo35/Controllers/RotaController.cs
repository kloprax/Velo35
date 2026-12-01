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
public class RotaController : ControllerBase
{
    private readonly VeloDbContext _context;
    private readonly LojistikMotoru _lojistik;

    public RotaController(VeloDbContext context, LojistikMotoru lojistik)
    {
        _context = context;
        _lojistik = lojistik;
    }

    // POST: api/rota/olustur
    [HttpPost("olustur")]
    public async Task<IActionResult> RotaOlustur([FromBody] RotaOlusturRequest request)
    {
        if (!Enum.TryParse<KoridorTipi>(request.Koridor, true, out var koridor))
            return BadRequest(new { mesaj = "Geçersiz koridor. (Merkez, Kuzey, Dogu, Guney, Bati)" });

        var bekleyenKargolar = await _context.Kargolar
            .Include(k => k.Ilce)
            .Where(k => k.Ilce.Koridor == koridor
                        && k.DagitimRotasiId == null
                        && (k.Durum == KargoDurumu.Alindi || k.Durum == KargoDurumu.Aktarmada))
            .OrderBy(k => k.Ilce.KonakMesafeKm)
            .ToListAsync();

        if (!bekleyenKargolar.Any())
            return BadRequest(new { mesaj = $"{koridor} koridorunda dağıtım bekleyen kargo yok." });

        double toplamAgirlik = bekleyenKargolar.Sum(k => k.AgirlikKg);
        bool sogukZincirGerekli = bekleyenKargolar.Any(k => k.SogukZincirMi);
        bool paletVarMi = bekleyenKargolar.Any(k => k.PaketTipi == PaketTipi.Palet);

        var araclar = await _context.Araclar.ToListAsync();
        var secilenArac = _lojistik.UygunAracSec(araclar, toplamAgirlik, sogukZincirGerekli, paletVarMi);

        if (secilenArac == null)
            return Conflict(new { mesaj = "Bu yük profiline uygun müsait araç bulunamadı." });

        // En uzak durak mesafesi bazlı yaklaşık gidiş mesafesi ve süre
        double enUzakKm = bekleyenKargolar.Max(k => k.Ilce.KonakMesafeKm);
        double toplamMesafe = Math.Round(enUzakKm * 1.25 + (bekleyenKargolar.Count * 1.5), 1);
        int tahminiSureDk = (int)Math.Round((toplamMesafe / 35.0) * 60 + (bekleyenKargolar.Count * 8));

        int? kullaniciId = int.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var uid) ? uid : null;
        var seferKodu = $"SFR-{DateTime.UtcNow:yyyyMMdd}-{Random.Shared.Next(100, 999)}";

        var rota = new DagitimRotasi
        {
            SeferKodu = seferKodu,
            Koridor = koridor,
            ToplamMesafeKm = toplamMesafe,
            TahminiSureDakika = tahminiSureDk,
            AracId = secilenArac.Id,
            OlusturanKullaniciId = kullaniciId
        };

        secilenArac.MusaitMi = false;
        _context.DagitimRotalari.Add(rota);
        await _context.SaveChangesAsync();

        foreach (var kargo in bekleyenKargolar)
        {
            kargo.DagitimRotasiId = rota.Id;
            kargo.Durum = KargoDurumu.Dagitimda;
            _context.KargoHareketleri.Add(new KargoHareketi
            {
                KargoEmriId = kargo.Id,
                Durum = KargoDurumu.Dagitimda,
                Aciklama = $"{seferKodu} seferiyle {secilenArac.Plaka} ({secilenArac.MarkaModel}) aracına yüklendi, dağıtıma çıktı.",
                IslemYapanKullaniciId = kullaniciId
            });
        }

        await _context.SaveChangesAsync();

        return Ok(new
        {
            rota.Id,
            rota.SeferKodu,
            Koridor = rota.Koridor.ToString(),
            rota.ToplamMesafeKm,
            rota.TahminiSureDakika,
            ToplamAgirlikKg = toplamAgirlik,
            Arac = new { secilenArac.Plaka, secilenArac.MarkaModel, Tip = secilenArac.Tip.ToString(), secilenArac.KapasiteKg },
            Duraklar = bekleyenKargolar.Select((k, index) => new
            {
                Sira = index + 1,
                k.TakipKodu,
                k.AliciAd,
                Ilce = k.Ilce.Ad,
                k.Ilce.Enlem,
                k.Ilce.Boylam,
                k.AcikAdres,
                k.AgirlikKg
            })
        });
    }

    // GET: api/rota
    [HttpGet]
    public async Task<IActionResult> RotalariGetir()
    {
        var rotalar = await _context.DagitimRotalari
            .Include(r => r.Arac)
            .Include(r => r.Kargolar).ThenInclude(k => k.Ilce)
            .OrderByDescending(r => r.OlusturmaTarihi)
            .Select(r => new
            {
                r.Id,
                r.SeferKodu,
                Koridor = r.Koridor.ToString(),
                r.ToplamMesafeKm,
                r.TahminiSureDakika,
                r.TamamlandiMi,
                r.OlusturmaTarihi,
                AracPlaka = r.Arac.Plaka,
                AracModel = r.Arac.MarkaModel,
                KargoSayisi = r.Kargolar.Count,
                Duraklar = r.Kargolar
                    .OrderBy(k => k.Ilce.KonakMesafeKm)
                    .Select(k => new { k.TakipKodu, Ilce = k.Ilce.Ad, k.Ilce.Enlem, k.Ilce.Boylam, Durum = k.Durum.ToString() })
            })
            .ToListAsync();

        return Ok(rotalar);
    }

    // PATCH: api/rota/5/tamamla (Seferi bitirip aracı tekrar müsait yapar)
    [HttpPatch("{id}/tamamla")]
    public async Task<IActionResult> SeferiTamamla(int id)
    {
        var rota = await _context.DagitimRotalari
            .Include(r => r.Arac)
            .FirstOrDefaultAsync(r => r.Id == id);

        if (rota == null)
            return NotFound(new { mesaj = "Sefer bulunamadı." });

        rota.TamamlandiMi = true;
        rota.Arac.MusaitMi = true;
        await _context.SaveChangesAsync();

        return Ok(new { mesaj = $"{rota.SeferKodu} seferi tamamlandı, {rota.Arac.Plaka} tekrar filoya döndü." });
    }
}