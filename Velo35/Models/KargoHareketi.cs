namespace Velo35.Models;

public class KargoHareketi
{
    public int Id { get; set; }
    public KargoDurumu Durum { get; set; }
    public string Aciklama { get; set; } = string.Empty; // acıklama dondur
    public DateTime ZamanDamgasi { get; set; } = DateTime.UtcNow;

    public int KargoEmriId { get; set; }
    public KargoEmri KargoEmri { get; set; } = null!;

    public int? IslemYapanKullaniciId { get; set; }
    public Kullanici? IslemYapanKullanici { get; set; }
}