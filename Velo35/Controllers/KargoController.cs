using System.Globalization;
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
public class KargoController : ControllerBase
{
    private readonly VeloDbContext _context;
    private readonly GeminiService _geminiService;
    private readonly LojistikMotoru _lojistik;

    public KargoController(VeloDbContext context, GeminiService geminiService, LojistikMotoru lojistik)
    {
        _context = context;
        _geminiService = geminiService;
        _lojistik = lojistik;
    }

    // POST: api/kargo/ai (Herkese açık - AI ile kargo oluşturma)
    [HttpPost("ai")]
    public async Task<IActionResult> AiIleOlustur([FromBody] AiKargoIstek istek)
    {
        if (string.IsNullOrWhiteSpace(istek.Metin))
            return BadRequest(new { mesaj = "Lütfen gönderi bilgilerini yazın." });

        AiKargoAnalizSonucu analiz;
        try
        {
            analiz = await _geminiService.KargoMetniAnalizEtAsync(istek.Metin);
        }
        catch (Exception ex)
        {
            return StatusCode(502, new { mesaj = "AI analiz servisine ulaşılamadı.", detay = ex.Message });
        }

        // Türkçe karakter duyarlı ilçe eşleştirme (19 kayıt olduğu için bellekte eşleştirme en güvenlisi)
        var tr = CultureInfo.GetCultureInfo("tr-TR");
        var ilceler = await _context.Ilceler.ToListAsync();
        var ilce = ilceler.FirstOrDefault(i =>
            string.Equals(i.Ad, analiz.IlceAdi, StringComparison.OrdinalIgnoreCase) ||
            i.Ad.ToLower(tr).Contains((analiz.IlceAdi ?? "").ToLower(tr)))
            ?? ilceler.First(i => i.Id == 1); // Eşleşmezse varsayılan Konak

        var paketTipi = Enum.TryParse<PaketTipi>(analiz.PaketTipi, true, out var parsedTip)
            ? parsedTip
            : PaketTipi.Koli;

        // benzersiz uret
        string takipKodu;
        do
        {
            takipKodu = _lojistik.TakipKoduUret();
        } while (await _context.Kargolar.AnyAsync(k => k.TakipKodu == takipKodu));

        var ucret = _lojistik.UcretHesapla(
            ilce,
            analiz.AgirlikKg,
            analiz.Desi,
            analiz.KirilacakMi,
            analiz.EkspresMi,
            analiz.SogukZincirMi,
            analiz.HavaKargoVarisKodu
        );

        var kargo = new KargoEmri
        {
            TakipKodu = takipKodu,
            TeslimatPin = _lojistik.TeslimatPinUret(),
            GondericiAd = string.IsNullOrWhiteSpace(analiz.GondericiAd) ? "Bireysel Gönderici" : analiz.GondericiAd,
            GondericiTelefon = analiz.GondericiTelefon,
            AliciAd = string.IsNullOrWhiteSpace(analiz.AliciAd) ? "Belirtilmedi" : analiz.AliciAd,
            AliciTelefon = analiz.AliciTelefon,
            AcikAdres = analiz.AcikAdres,
            IcerikAciklamasi = analiz.IcerikAciklamasi,
            PaketTipi = paketTipi,
            AgirlikKg = analiz.AgirlikKg > 0 ? analiz.AgirlikKg : 1.0,
            Desi = analiz.Desi > 0 ? analiz.Desi : 1.0,
            KirilacakMi = analiz.KirilacakMi,
            EkspresMi = analiz.EkspresMi,
            SogukZincirMi = analiz.SogukZincirMi,
            HavaKargoVarisKodu = analiz.HavaKargoVarisKodu,
            Ucret = ucret,
            Durum = KargoDurumu.Alindi,
            TahminiTeslimatTarihi = _lojistik.TahminiTeslimatHesapla(ilce, analiz.EkspresMi),
            HamAiMetni = istek.Metin,
            AiMusteriUyarisi = analiz.AiMusteriUyarisi,
            AiOperasyonNotu = analiz.AiOperasyonNotu,
            IlceId = ilce.Id,
            Hareketler = new List<KargoHareketi>
            {
                new KargoHareketi
                {
                    Durum = KargoDurumu.Alindi,
                    Aciklama = string.IsNullOrWhiteSpace(analiz.HavaKargoVarisKodu)
                        ? $"Kargo kaydı oluşturuldu. Konak hub kabulü bekleniyor ({ilce.Ad} / {ilce.Koridor} Koridoru)."
                        : $"Hava kargo aktarma kaydı oluşturuldu (ADB → {analiz.HavaKargoVarisKodu})."
                }
            }
        };

        _context.Kargolar.Add(kargo);
        await _context.SaveChangesAsync();

        return Ok(new
        {
            kargo.Id,
            kargo.TakipKodu,
            kargo.TeslimatPin,
            kargo.GondericiAd,
            kargo.AliciAd,
            Ilce = ilce.Ad,
            Koridor = ilce.Koridor.ToString(),
            kargo.AcikAdres,
            kargo.IcerikAciklamasi,
            PaketTipi = kargo.PaketTipi.ToString(),
            kargo.AgirlikKg,
            kargo.Desi,
            kargo.KirilacakMi,
            kargo.EkspresMi,
            kargo.SogukZincirMi,
            kargo.HavaKargoVarisKodu,
            kargo.Ucret,
            Durum = kargo.Durum.ToString(),
            kargo.TahminiTeslimatTarihi,
            kargo.AiMusteriUyarisi
        });
    }

    // GET: api/kargo/takip/VL-10482 
    [HttpGet("takip/{takipKodu}")]
    public async Task<IActionResult> TakipEt(string takipKodu)
    {
        var kargo = await _context.Kargolar
            .Include(k => k.Ilce)
            .Include(k => k.DagitimRotasi).ThenInclude(r => r!.Arac)
            .Include(k => k.Hareketler.OrderBy(h => h.ZamanDamgasi))
            .FirstOrDefaultAsync(k => k.TakipKodu == takipKodu.Trim().ToUpper());

        if (kargo == null)
            return NotFound(new { mesaj = "Bu takip koduna ait gönderi bulunamadı." });

        return Ok(new
        {
            kargo.TakipKodu,
            kargo.GondericiAd,
            kargo.AliciAd,
            Ilce = kargo.Ilce.Ad,
            Koridor = kargo.Ilce.Koridor.ToString(),
            kargo.Ilce.Enlem,
            kargo.Ilce.Boylam,
            kargo.IcerikAciklamasi,
            PaketTipi = kargo.PaketTipi.ToString(),
            kargo.AgirlikKg,
            kargo.Desi,
            kargo.KirilacakMi,
            kargo.EkspresMi,
            kargo.SogukZincirMi,
            kargo.HavaKargoVarisKodu,
            kargo.Ucret,
            Durum = kargo.Durum.ToString(),
            DurumKodu = (int)kargo.Durum,
            kargo.OlusturmaTarihi,
            kargo.TahminiTeslimatTarihi,
            kargo.AiMusteriUyarisi,
            AtananArac = kargo.DagitimRotasi?.Arac != null
                ? $"{kargo.DagitimRotasi.Arac.Plaka} ({kargo.DagitimRotasi.Arac.MarkaModel})"
                : null,
            Hareketler = kargo.Hareketler.Select(h => new
            {
                Durum = h.Durum.ToString(),
                h.Aciklama,
                h.ZamanDamgasi
            })
        });
    }

    // GET: api/kargo 
    [Authorize]
    [HttpGet]
    public async Task<IActionResult> TumKargolar([FromQuery] string? durum, [FromQuery] string? koridor)
    {
        var query = _context.Kargolar
            .Include(k => k.Ilce)
            .Include(k => k.DagitimRotasi).ThenInclude(r => r!.Arac)
            .AsQueryable();

        if (!string.IsNullOrWhiteSpace(durum) && Enum.TryParse<KargoDurumu>(durum, true, out var d))
            query = query.Where(k => k.Durum == d);

        if (!string.IsNullOrWhiteSpace(koridor) && Enum.TryParse<KoridorTipi>(koridor, true, out var c))
            query = query.Where(k => k.Ilce.Koridor == c);

        var liste = await query
            .OrderByDescending(k => k.OlusturmaTarihi)
            .Select(k => new
            {
                k.Id,
                k.TakipKodu,
                k.TeslimatPin,
                k.GondericiAd,
                k.AliciAd,
                k.AliciTelefon,
                Ilce = k.Ilce.Ad,
                Koridor = k.Ilce.Koridor.ToString(),
                k.AcikAdres,
                k.IcerikAciklamasi,
                PaketTipi = k.PaketTipi.ToString(),
                k.AgirlikKg,
                k.Desi,
                k.KirilacakMi,
                k.EkspresMi,
                k.SogukZincirMi,
                k.HavaKargoVarisKodu,
                k.Ucret,
                Durum = k.Durum.ToString(),
                k.AiMusteriUyarisi,
                k.AiOperasyonNotu,
                SeferKodu = k.DagitimRotasi != null ? k.DagitimRotasi.SeferKodu : null,
                AracPlaka = k.DagitimRotasi != null ? k.DagitimRotasi.Arac.Plaka : null,
                k.OlusturmaTarihi,
                k.TahminiTeslimatTarihi
            })
            .ToListAsync();

        return Ok(liste);
    }

    // PATCH: api/kargo/5/durum 
    [Authorize]
    [HttpPatch("{id}/durum")]
    public async Task<IActionResult> DurumGuncelle(int id, [FromBody] DurumGuncelleRequest request)
    {
        var kargo = await _context.Kargolar.FindAsync(id);
        if (kargo == null)
            return NotFound(new { mesaj = "Kargo bulunamadı." });

        if (!Enum.TryParse<KargoDurumu>(request.YeniDurum, true, out var yeniDurum))
            return BadRequest(new { mesaj = "Geçersiz kargo durumu." });

        if (yeniDurum == KargoDurumu.TeslimEdildi && !string.IsNullOrWhiteSpace(request.TeslimatPin))
        {
            if (request.TeslimatPin.Trim() != kargo.TeslimatPin)
                return BadRequest(new { mesaj = "Teslimat PIN kodu hatalı." });
        }

        int? kullaniciId = int.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var uid) ? uid : null;

        kargo.Durum = yeniDurum;
        _context.KargoHareketleri.Add(new KargoHareketi
        {
            KargoEmriId = kargo.Id,
            Durum = yeniDurum,
            Aciklama = string.IsNullOrWhiteSpace(request.Aciklama)
                ? $"Gönderi durumu '{yeniDurum}' olarak güncellendi."
                : request.Aciklama,
            IslemYapanKullaniciId = kullaniciId
        });

        await _context.SaveChangesAsync();

        return Ok(new { mesaj = "Durum güncellendi.", kargo.TakipKodu, Durum = kargo.Durum.ToString() });
    }

    // GET: api/kargo/ozet 
    [Authorize]
    [HttpGet("ozet")]
    public async Task<IActionResult> OzetGetir()
    {
        var kargolar = await _context.Kargolar.ToListAsync();
        var musaitArac = await _context.Araclar.CountAsync(a => a.MusaitMi);
        var toplamArac = await _context.Araclar.CountAsync();

        return Ok(new
        {
            ToplamKargo = kargolar.Count,
            Bekleyen = kargolar.Count(k => k.Durum == KargoDurumu.Alindi || k.Durum == KargoDurumu.Aktarmada),
            Dagitimda = kargolar.Count(k => k.Durum == KargoDurumu.Dagitimda),
            TeslimEdilen = kargolar.Count(k => k.Durum == KargoDurumu.TeslimEdildi),
            ToplamCiro = kargolar.Where(k => k.Durum != KargoDurumu.IptalEdildi).Sum(k => k.Ucret),
            MusaitAracSayisi = musaitArac,
            ToplamAracSayisi = toplamArac
        });
    }
}