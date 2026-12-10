namespace Velo35.Models;

public class Vehicle
{
    public int Id { get; set; }
    public string LicensePlate { get; set; } = string.Empty;
    public string MakeModel { get; set; } = string.Empty;
    public VehicleType Type { get; set; }
    public double CapacityKg { get; set; }
    public bool HasColdChain { get; set; }
    public bool IsAvailable { get; set; } = true;
}
