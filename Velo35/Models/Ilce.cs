namespace Velo35.Models;

public class Ilce
{
    public int Id { get; set; }
    public string Ad { get; set; } = string.Empty;
    public string Sehir { get; set; } = "İzmir";
    public KoridorTipi Koridor { get; set; }
    public double KonakMesafeKm { get; set; }
    public double Enlem { get; set; }
    public double Boylam { get; set; }
}