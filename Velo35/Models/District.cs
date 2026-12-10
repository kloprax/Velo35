namespace Velo35.Models;

public class District
{
    public int Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public string City { get; set; } = "İzmir";
    public CorridorType Corridor { get; set; }
    public double DistanceFromKonakKm { get; set; }
    public double Latitude { get; set; }
    public double Longitude { get; set; }
}
