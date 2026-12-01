namespace Velo35.Models;

public class IletisimTalebi
{
    public int Id { get; set; }
    public string AdSoyadFirma { get; set; } = string.Empty;
    public string Eposta { get; set; } = string.Empty;
    public string Mesaj { get; set; } = string.Empty;
    public bool OkunduMu { get; set; } = false;
    public DateTime OlusturmaTarihi { get; set; } = DateTime.UtcNow;
}