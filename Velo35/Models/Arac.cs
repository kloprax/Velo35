namespace Velo35.Models;

public class Arac
{
    public int Id { get; set; }
    public string Plaka { get; set; } = string.Empty;
    public string MarkaModel { get; set; } = string.Empty;
    public AracTipi Tip { get; set; }
    public double KapasiteKg { get; set; }
    public bool SogukZincirVarMi { get; set; }
    public bool MusaitMi { get; set; } = true;
}