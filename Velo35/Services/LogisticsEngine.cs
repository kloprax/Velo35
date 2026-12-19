using System.Security.Cryptography;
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

public record PackageSpecLimits(
    string Label,
    double MinWeightKg,
    double MaxWeightKg,
    double MinDesi,
    double MaxDesi,
    double MaxDimensionCm,
    string? UpgradeSuggestion
);

public class LogisticsEngine
{
    public static PackageSpecLimits GetPackageLimits(PackageType packageType) => packageType switch
    {
        PackageType.Envelope => new PackageSpecLimits("Zarf", 0.1, 2.0, 0.1, 2.0, 45.0, "Daha ağır veya büyük gönderiler için Koli ya da Palet seçin."),
        PackageType.Box => new PackageSpecLimits("Koli", 0.1, 100.0, 0.1, 300.0, 200.0, "100 kg veya 300 desi üzerindeki yükler için Palet seçin."),
        PackageType.Pallet => new PackageSpecLimits("Palet", 0.1, 3500.0, 0.1, 5000.0, 400.0, null),
        _ => new PackageSpecLimits("Koli", 0.1, 100.0, 0.1, 300.0, 200.0, "100 kg veya 300 desi üzerindeki yükler için Palet seçin.")
    };

    public static string? ValidatePackageDimensions(PackageType packageType, double lengthCm, double widthCm, double heightCm)
    {
        var limits = GetPackageLimits(packageType);
        if (double.IsNaN(lengthCm) || double.IsInfinity(lengthCm) ||
            double.IsNaN(widthCm) || double.IsInfinity(widthCm) ||
            double.IsNaN(heightCm) || double.IsInfinity(heightCm) ||
            lengthCm <= 0 || widthCm <= 0 || heightCm <= 0)
        {
            return "Paket ölçüleri 0'dan büyük olmalıdır.";
        }

        if (lengthCm > limits.MaxDimensionCm || widthCm > limits.MaxDimensionCm || heightCm > limits.MaxDimensionCm)
        {
            var hint = string.IsNullOrEmpty(limits.UpgradeSuggestion) ? string.Empty : $" {limits.UpgradeSuggestion}";
            return $"{limits.Label} ölçüleri kenar başına en fazla {limits.MaxDimensionCm:0.##} cm olabilir.{hint}";
        }

        return null;
    }

    public static bool ValidatePackageSpecs(
        PackageType packageType,
        double weightKg,
        double volumetricWeight,
        out string? weightError,
        out string? desiError,
        out string? summaryError)
    {
        var limits = GetPackageLimits(packageType);
        var hint = string.IsNullOrEmpty(limits.UpgradeSuggestion) ? string.Empty : $" {limits.UpgradeSuggestion}";
        weightError = null;
        desiError = null;

        if (double.IsNaN(weightKg) || double.IsInfinity(weightKg) || weightKg < limits.MinWeightKg)
        {
            weightError = $"Ağırlık en az {limits.MinWeightKg:0.#} kg olmalıdır.";
        }
        else if (weightKg > limits.MaxWeightKg)
        {
            weightError = $"{limits.Label} gönderileri en fazla {limits.MaxWeightKg:0.##} kg olabilir.{hint}";
        }

        if (double.IsNaN(volumetricWeight) || double.IsInfinity(volumetricWeight) || volumetricWeight < limits.MinDesi)
        {
            desiError = $"Desi en az {limits.MinDesi:0.#} olmalıdır.";
        }
        else if (volumetricWeight > limits.MaxDesi)
        {
            desiError = $"{limits.Label} gönderileri en fazla {limits.MaxDesi:0.##} desi olabilir.{hint}";
        }

        summaryError = (weightError, desiError) switch
        {
            (not null, not null) when weightKg > limits.MaxWeightKg && volumetricWeight > limits.MaxDesi =>
                $"{limits.Label} gönderileri en fazla {limits.MaxWeightKg:0.##} kg ve {limits.MaxDesi:0.##} desi olabilir.{hint}",
            (not null, _) => weightError,
            (_, not null) => desiError,
            _ => null
        };

        return summaryError == null;
    }

    public static string GetPackageTypeLabel(PackageType packageType) => GetPackageLimits(packageType).Label;

    // Karışıklığa yol açan 0/O/1/I karakterleri hariç 32'lik güvenli alfabe (32^8 ≈ 1.1 trilyon kombinasyon)
    private const string TrackingCodeAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

    public string GenerateTrackingCode()
    {
        var chars = new char[8];
        for (int i = 0; i < chars.Length; i++)
        {
            chars[i] = TrackingCodeAlphabet[RandomNumberGenerator.GetInt32(TrackingCodeAlphabet.Length)];
        }
        return $"VL-{new string(chars)}";
    }

    public string GenerateDeliveryPin() => RandomNumberGenerator.GetInt32(1000, 10000).ToString();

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
