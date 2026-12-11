using Velo35.Models;

namespace Velo35.Services;

public class LogisticsEngine
{
    public string GenerateTrackingCode() => $"VL-{Random.Shared.Next(10000, 99999)}";

    public string GenerateDeliveryPin() => Random.Shared.Next(1000, 9999).ToString();

    public decimal CalculateFee(
        District district,
        double weightKg,
        double volumetricWeight,
        bool isFragile,
        bool isExpress,
        bool isColdChain,
        string? airCargoDestinationCode)
    {
        decimal baseFee = 85m;
        decimal billableWeight = (decimal)Math.Max(weightKg, volumetricWeight);
        decimal distanceFee = (decimal)district.DistanceFromKonakKm * 3.5m;
        decimal volumeFee = billableWeight * 18m;

        decimal total = baseFee + distanceFee + volumeFee;

        if (isFragile) total += 45m;
        if (isExpress) total *= 1.4m;
        if (isColdChain) total += 120m;
        if (!string.IsNullOrWhiteSpace(airCargoDestinationCode)) total += 250m;

        return Math.Round(total, 2);
    }

    public DateTime CalculateEstimatedDelivery(District district, bool isExpress)
    {
        double baseHours = isExpress ? 2.0 : 5.0;
        double distanceHours = district.DistanceFromKonakKm / 30.0;
        return DateTime.UtcNow.AddHours(baseHours + distanceHours);
    }

    public Vehicle? SelectSuitableVehicle(
        IEnumerable<Vehicle> vehicles,
        double totalWeightKg,
        bool requiresColdChain,
        bool hasPallet)
    {
        var candidates = vehicles.Where(v => v.IsAvailable && v.CapacityKg >= totalWeightKg);

        if (requiresColdChain)
        {
            return candidates.Where(v => v.HasColdChain)
                             .OrderBy(v => v.CapacityKg)
                             .FirstOrDefault();
        }

        if (hasPallet)
        {
            return candidates.Where(v => v.Type == VehicleType.Truck || v.Type == VehicleType.Van)
                             .OrderByDescending(v => v.Type == VehicleType.Truck)
                             .ThenBy(v => v.CapacityKg)
                             .FirstOrDefault();
        }

        return candidates.Where(v => !v.HasColdChain)
                         .OrderBy(v => v.CapacityKg)
                         .FirstOrDefault()
               ?? candidates.OrderBy(v => v.CapacityKg).FirstOrDefault();
    }

    public static string GetCorridorLabel(CorridorType corridor) => corridor switch
    {
        CorridorType.Central => "Merkez",
        CorridorType.North => "Kuzey",
        CorridorType.East => "Doğu",
        CorridorType.South => "Güney",
        CorridorType.West => "Batı",
        _ => corridor.ToString()
    };

    public static string GetStatusLabel(ShipmentStatus status) => status switch
    {
        ShipmentStatus.Received => "Alındı",
        ShipmentStatus.InTransit => "Aktarmada",
        ShipmentStatus.OutForDelivery => "Dağıtımda",
        ShipmentStatus.Delivered => "Teslim Edildi",
        ShipmentStatus.Cancelled => "İptal Edildi",
        _ => status.ToString()
    };

    public static string GetVehicleTypeLabel(VehicleType type) => type switch
    {
        VehicleType.Motorcycle => "Motokurye",
        VehicleType.Van => "Panelvan",
        VehicleType.Truck => "Kamyonet",
        VehicleType.Refrigerated => "Frigorifik",
        _ => type.ToString()
    };
}
