using Velo35.Models;

namespace Velo35.Services;

public class LojistikMotoru
{
    public string TakipKoduUret() => $"VL-{Random.Shared.Next(10000, 99999)}";

    public string TeslimatPinUret() => Random.Shared.Next(1000, 9999).ToString();

    public decimal UcretHesapla(
        Ilce ilce,
        double agirlikKg,
        double desi,
        bool kirilacak,
        bool ekspres,
        bool sogukZincir,
        string? havaKargoVarisKodu)
    {
        decimal bazUcret = 85m;
        decimal faturaAgirlik = (decimal)Math.Max(agirlikKg, desi);
        decimal mesafeUcreti = (decimal)ilce.KonakMesafeKm * 3.5m;
        decimal hacimUcreti = faturaAgirlik * 18m;

        decimal toplam = bazUcret + mesafeUcreti + hacimUcreti;

        if (kirilacak) toplam += 45m;
        if (ekspres) toplam *= 1.4m;
        if (sogukZincir) toplam += 120m;
        if (!string.IsNullOrWhiteSpace(havaKargoVarisKodu)) toplam += 250m; 

        return Math.Round(toplam, 2);
    }

    public DateTime TahminiTeslimatHesapla(Ilce ilce, bool ekspres)
    {
        double bazSaat = ekspres ? 2.0 : 5.0;
        double mesafeEkSaat = ilce.KonakMesafeKm / 30.0;
        return DateTime.UtcNow.AddHours(bazSaat + mesafeEkSaat);
    }

    public Arac? UygunAracSec(
        IEnumerable<Arac> araclar,
        double toplamAgirlikKg,
        bool sogukZincirGerekli,
        bool paletVarMi)
    {
        var adaylar = araclar.Where(a => a.MusaitMi && a.KapasiteKg >= toplamAgirlikKg);

        if (sogukZincirGerekli)
            return adaylar.Where(a => a.SogukZincirVarMi)
                          .OrderBy(a => a.KapasiteKg)
                          .FirstOrDefault();

        if (paletVarMi)
            return adaylar.Where(a => a.Tip == AracTipi.Kamyonet || a.Tip == AracTipi.Panelvan)
                          .OrderByDescending(a => a.Tip == AracTipi.Kamyonet)
                          .ThenBy(a => a.KapasiteKg)
                          .FirstOrDefault();

      
        return adaylar.Where(a => !a.SogukZincirVarMi)
                      .OrderBy(a => a.KapasiteKg)
                      .FirstOrDefault()
               ?? adaylar.OrderBy(a => a.KapasiteKg).FirstOrDefault();
    }
}