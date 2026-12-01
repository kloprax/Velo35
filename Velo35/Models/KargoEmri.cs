namespace Velo35.Models;

public class KargoEmri
{
    public int Id { get; set; }
    public string TakipKodu { get; set; } = string.Empty;   
    public string TeslimatPin { get; set; } = string.Empty; 

    
    public string GondericiAd { get; set; } = "Bireysel Gönderici";
    public string? GondericiTelefon { get; set; }
    public string AliciAd { get; set; } = string.Empty;
    public string? AliciTelefon { get; set; }
    public string AcikAdres { get; set; } = string.Empty;

    public string IcerikAciklamasi { get; set; } = string.Empty;
    public PaketTipi PaketTipi { get; set; } = PaketTipi.Koli;
    public double AgirlikKg { get; set; } = 1.0;
    public double Desi { get; set; } = 1.0;
    public bool KirilacakMi { get; set; }
    public bool EkspresMi { get; set; }
    public bool SogukZincirMi { get; set; }
    public string? HavaKargoVarisKodu { get; set; }        

   
    public decimal Ucret { get; set; }
    public KargoDurumu Durum { get; set; } = KargoDurumu.Alindi;
    public DateTime OlusturmaTarihi { get; set; } = DateTime.UtcNow;
    public DateTime? TahminiTeslimatTarihi { get; set; }

    // ai seffaflik
    public string? HamAiMetni { get; set; }
    public string? AiMusteriUyarisi { get; set; }
    public string? AiOperasyonNotu { get; set; }

    
    public int IlceId { get; set; }
    public Ilce Ilce { get; set; } = null!;

    public int? DagitimRotasiId { get; set; }
    public DagitimRotasi? DagitimRotasi { get; set; }

    public List<KargoHareketi> Hareketler { get; set; } = new();
}