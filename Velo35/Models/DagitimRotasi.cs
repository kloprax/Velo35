namespace Velo35.Models;

public class DagitimRotasi
{
    public int Id { get; set; }
    public string SeferKodu { get; set; } = string.Empty; 
    public KoridorTipi Koridor { get; set; }
    public double ToplamMesafeKm { get; set; }
    public int TahminiSureDakika { get; set; }
    public bool TamamlandiMi { get; set; } = false;
    public DateTime OlusturmaTarihi { get; set; } = DateTime.UtcNow;


    public int AracId { get; set; }
    public Arac Arac { get; set; } = null!;

    public int? OlusturanKullaniciId { get; set; }
    public Kullanici? OlusturanKullanici { get; set; }

    public List<KargoEmri> Kargolar { get; set; } = new();
}