namespace Velo35.DTOs;

public record AiKargoIstek(string Metin);

public class AiKargoAnalizSonucu
{
    public string GondericiAd { get; set; } = "Bireysel Gönderici";
    public string? GondericiTelefon { get; set; }
    public string AliciAd { get; set; } = string.Empty;
    public string? AliciTelefon { get; set; }
    public string IlceAdi { get; set; } = "Konak";
    public string AcikAdres { get; set; } = string.Empty;
    public string IcerikAciklamasi { get; set; } = string.Empty;
    public string PaketTipi { get; set; } = "Koli"; // Zarf, Koli, Palet
    public double AgirlikKg { get; set; } = 1.0;
    public double Desi { get; set; } = 1.0;
    public bool KirilacakMi { get; set; }
    public bool EkspresMi { get; set; }
    public bool SogukZincirMi { get; set; }
    public string? HavaKargoVarisKodu { get; set; } // Örn: IST, ESB, AYT
    public string? AiMusteriUyarisi { get; set; }   // Sigorta / paketleme uyarısı
    public string? AiOperasyonNotu { get; set; }    // Kurye / eksik bilgi notu
}

public record DurumGuncelleRequest(
    string YeniDurum,     // Aktarmada, Dagitimda, TeslimEdildi, IptalEdildi
    string? Aciklama,
    string? TeslimatPin   // Sadece TeslimEdildi yapılırken kontrol edilebilir
);