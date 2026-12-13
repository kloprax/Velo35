using Velo35.Models;

namespace Velo35.Services;

public record FeeBreakdown(
    decimal BaseFee,
    decimal DistanceFee,
    decimal VolumeFee,
    decimal BillableWeight,
    decimal FragileFee,
    decimal ExpressExtraFee,
    decimal ColdChainFee,
    decimal AirCargoFee,
    decimal TotalFee
);

public class LogisticsEngine
{
    public string GenerateTrackingCode() => $"VL-{Random.Shared.Next(10000, 99999)}";

    public string GenerateDeliveryPin() => Random.Shared.Next(1000, 9999).ToString();

    public FeeBreakdown CalculateFeeBreakdown(
        District district,
        double weightKg,
        double volumetricWeight,
        bool isFragile,
        bool isExpress,
        bool isColdChain,
        string? airCargoDestinationCode)
    {
        decimal baseFee = 85m;
        decimal billableWeight = Math.Round((decimal)Math.Max(weightKg, volumetricWeight), 2);
        decimal distanceFee = Math.Round((decimal)district.DistanceFromKonakKm * 3.5m, 2);
        decimal volumeFee = Math.Round(billableWeight * 18m, 2);
        decimal fragileFee = isFragile ? 45m : 0m;

        decimal subtotalBeforeExpress = baseFee + distanceFee + volumeFee + fragileFee;
        decimal expressExtraFee = isExpress ? Math.Round(subtotalBeforeExpress * 0.4m, 2) : 0m;
        decimal coldChainFee = isColdChain ? 120m : 0m;
        decimal airCargoFee = !string.IsNullOrWhiteSpace(airCargoDestinationCode) ? 250m : 0m;

        decimal total = Math.Round(subtotalBeforeExpress + expressExtraFee + coldChainFee + airCargoFee, 2);

        return new FeeBreakdown(
            baseFee,
            distanceFee,
            volumeFee,
            billableWeight,
            fragileFee,
            expressExtraFee,
            coldChainFee,
            airCargoFee,
            total
        );
    }

    public decimal CalculateFee(
        District district,
        double weightKg,
        double volumetricWeight,
        bool isFragile,
        bool isExpress,
        bool isColdChain,
        string? airCargoDestinationCode)
    {
        return CalculateFeeBreakdown(
            district,
            weightKg,
            volumetricWeight,
            isFragile,
            isExpress,
            isColdChain,
            airCargoDestinationCode).TotalFee;
    }

    public VehicleType RecommendVehicleType(
        double weightKg,
        double volumetricWeight,
        PackageType packageType,
        bool isColdChain)
    {
        if (isColdChain)
            return VehicleType.Refrigerated;

        if (packageType == PackageType.Pallet || weightKg > 1200 || volumetricWeight > 1200)
            return VehicleType.Truck;

        if (weightKg <= 25 && volumetricWeight <= 20 && packageType != PackageType.Pallet)
            return VehicleType.Motorcycle;

        return VehicleType.Van;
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
        ShipmentStatus.PendingApproval => "Onay Bekliyor",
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
