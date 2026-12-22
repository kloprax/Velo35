using System.Security.Cryptography;
using Velo35.Models;

namespace Velo35.Services;

public record DeliveryEstimate(
    DateTime EstimatedDeliveryUtc,
    double EstimatedDurationHours,
    string EstimatedDurationLabel,
    string DispatchNote
);

public record FeeBreakdown(
    VehicleType VehicleType,
    bool IsEnvelopeTariff,
    bool IsTieredDistance,
    decimal BaseFee,
    double EffectiveDistanceKm,
    decimal DistanceRatePerKm,
    decimal DistanceFee,
    bool IsDoorPickup,
    string? OriginDistrictName,
    decimal PickupFee,
    decimal VolumeFee,
    decimal BillableWeight,
    decimal FragileFee,
    decimal ColdChainFee,
    string? AirCargoZoneLabel,
    decimal AirCargoFee,
    decimal ExpressExtraFee,
    decimal DieselReferencePrice,
    decimal FuelSurchargeRate,
    decimal FuelSurchargeFee,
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

    // Kapalı beta fiyatlandırma sabitleri (taban 60 ₺/L motorin referansı, kilitli beta yakıt 80 ₺/L -> %8 yakıt katkı payı)
    public const decimal BaseDieselBenchmarkTryPerLiter = 60m;
    public const decimal LockedDieselPriceTryPerLiter = 80m;
    public const double MotorcycleMaxDistanceKm = 25.0;

    private static decimal RoundCurrency(decimal value) =>
        Math.Round(value, 2, MidpointRounding.AwayFromZero);

    public static decimal GetFuelSurchargeRate(decimal dieselPricePerLiter = LockedDieselPriceTryPerLiter)
    {
        if (dieselPricePerLiter <= BaseDieselBenchmarkTryPerLiter)
            return 0m;

        return Math.Round(
            ((dieselPricePerLiter - BaseDieselBenchmarkTryPerLiter) / BaseDieselBenchmarkTryPerLiter) * 0.24m,
            4,
            MidpointRounding.AwayFromZero);
    }

    public static (decimal BaseFee, decimal DistanceRatePerKm, decimal CorridorOver25RatePerKm) GetVehicleTariff(VehicleType vehicleType) => vehicleType switch
    {
        VehicleType.Motorcycle => (95m, 4.0m, 4.0m),
        VehicleType.Van => (135m, 5.5m, 2.5m),
        VehicleType.SecureCourier => (165m, 6.0m, 3.0m),
        VehicleType.Refrigerated => (190m, 7.5m, 3.5m),
        VehicleType.Truck => (320m, 11.0m, 6.0m),
        _ => (135m, 5.5m, 2.5m)
    };

    public static (decimal PickupBaseFee, decimal PickupRatePerKm) GetPickupTariff(VehicleType vehicleType) => vehicleType switch
    {
        VehicleType.Motorcycle => (40m, 2.0m),
        VehicleType.Van => (65m, 3.0m),
        VehicleType.SecureCourier => (75m, 3.0m),
        VehicleType.Refrigerated => (85m, 3.5m),
        VehicleType.Truck => (120m, 5.0m),
        _ => (65m, 3.0m)
    };

    // İki ilçe merkezi arası karayolu mesafe tahmini (Haversine × 1.28 gerçek yol katsayısı)
    public static double EstimateRoadDistanceKm(District origin, District destination)
    {
        if (origin.Id == destination.Id)
            return 4.5;

        const double earthRadiusKm = 6371.0;
        double dLat = (destination.Latitude - origin.Latitude) * Math.PI / 180.0;
        double dLon = (destination.Longitude - origin.Longitude) * Math.PI / 180.0;
        double lat1 = origin.Latitude * Math.PI / 180.0;
        double lat2 = destination.Latitude * Math.PI / 180.0;

        double a = Math.Sin(dLat / 2) * Math.Sin(dLat / 2)
                 + Math.Cos(lat1) * Math.Cos(lat2) * Math.Sin(dLon / 2) * Math.Sin(dLon / 2);
        double c = 2 * Math.Atan2(Math.Sqrt(a), Math.Sqrt(1 - a));
        double roadKm = earthRadiusKm * c * 1.28;
        return Math.Max(3.0, Math.Round(roadKm, 1, MidpointRounding.AwayFromZero));
    }

    // Dilimli (kademeli) ağırlık/desi tarifesi: küçük pakette maliyeti korur, palet/tonajda şişmeyi önler
    public static decimal CalculateTieredVolumeFee(decimal billableWeight)
    {
        if (billableWeight <= 0m) return 0m;

        decimal remaining = billableWeight;
        decimal total = 0m;

        decimal t1 = Math.Min(remaining, 5m);
        total += t1 * 16m;
        remaining -= t1;

        if (remaining > 0m)
        {
            decimal t2 = Math.Min(remaining, 15m); // 5 - 20
            total += t2 * 13m;
            remaining -= t2;
        }

        if (remaining > 0m)
        {
            decimal t3 = Math.Min(remaining, 80m); // 20 - 100
            total += t3 * 10m;
            remaining -= t3;
        }

        if (remaining > 0m)
        {
            decimal t4 = Math.Min(remaining, 400m); // 100 - 500
            total += t4 * 5.5m;
            remaining -= t4;
        }

        if (remaining > 0m)
        {
            total += remaining * 2.5m; // 500+
        }

        return RoundCurrency(total);
    }

    public static (string ZoneLabel, decimal BaseFee, decimal RateUpTo50, decimal RateAbove50) GetAirCargoZoneTariff(string destinationCode)
    {
        var code = destinationCode.Trim().ToUpperInvariant();
        return code switch
        {
            "IST" or "BJV" or "DLM" => ("Bölge 1", 320m, 18m, 12m),
            "ESB" or "AYT" or "ASR" or "COV" => ("Bölge 2", 390m, 22m, 15m),
            _ => ("Bölge 3", 460m, 26m, 18m)
        };
    }

    public FeeBreakdown CalculateFeeBreakdown(
        District district,
        double weightKg,
        double volumetricWeight,
        bool isFragile,
        bool isExpress,
        bool isColdChain,
        string? airCargoDestinationCode,
        PackageType packageType = PackageType.Box,
        bool isDoorPickup = false,
        District? originDistrict = null,
        bool isHighSecurity = false)
    {
        bool hasDoorPickup = isDoorPickup && originDistrict != null;
        bool isAirCargo = !string.IsNullOrWhiteSpace(airCargoDestinationCode);
        bool isDirectPointToPointExpress = hasDoorPickup && isExpress && !isAirCargo;

        double effectiveDistanceKm = isDirectPointToPointExpress
            ? EstimateRoadDistanceKm(originDistrict!, district)
            : district.DistanceFromKonakKm;

        double maxOperationalLegKm = hasDoorPickup
            ? Math.Max(originDistrict!.DistanceFromKonakKm, effectiveDistanceKm)
            : effectiveDistanceKm;

        var vehicleType = RecommendVehicleType(
            weightKg,
            volumetricWeight,
            packageType,
            isColdChain,
            maxOperationalLegKm,
            isHighSecurity);

        bool isStandardEnvelope = packageType == PackageType.Envelope && !isExpress && !isColdChain && !isHighSecurity;
        var (vehBaseFee, vehKmRate, vehOver25KmRate) = GetVehicleTariff(vehicleType);
        decimal billableWeight = RoundCurrency((decimal)Math.Max(weightKg, volumetricWeight));

        decimal baseFee;
        decimal distanceRatePerKm;
        decimal distanceFee;
        bool isTieredDistance = false;

        if (isStandardEnvelope)
        {
            // Standart (12:00 paylaşımlı) evrak/zarf tarifesi: araçta yer kaplamadığı için paylaşımlı koridor ücreti
            baseFee = 85m;
            distanceRatePerKm = 1.1m;
            distanceFee = RoundCurrency((decimal)effectiveDistanceKm * distanceRatePerKm);
        }
        else
        {
            baseFee = vehBaseFee;
            distanceRatePerKm = vehKmRate;
            if (!isExpress && effectiveDistanceKm > MotorcycleMaxDistanceKm && vehOver25KmRate < vehKmRate)
            {
                isTieredDistance = true;
                decimal first25 = (decimal)MotorcycleMaxDistanceKm * vehKmRate;
                decimal extraKm = (decimal)(effectiveDistanceKm - MotorcycleMaxDistanceKm) * vehOver25KmRate;
                distanceFee = RoundCurrency(first25 + extraKm);
            }
            else
            {
                distanceFee = RoundCurrency((decimal)effectiveDistanceKm * distanceRatePerKm);
            }
        }

        decimal pickupFee = 0m;
        if (hasDoorPickup)
        {
            if (isStandardEnvelope)
            {
                pickupFee = RoundCurrency(30m + ((decimal)originDistrict!.DistanceFromKonakKm * 1.2m));
            }
            else
            {
                var (pickupBase, pickupPerKm) = GetPickupTariff(vehicleType);
                // İzmir içi Ekspres doğrudan kapıdan kapıya gider (ek şube çekim km'si almaz); Standart & Hava Kargo şube çekim mesafesini ekler
                pickupFee = isDirectPointToPointExpress
                    ? pickupBase
                    : RoundCurrency(pickupBase + ((decimal)originDistrict!.DistanceFromKonakKm * pickupPerKm));
            }
        }

        decimal volumeFee = CalculateTieredVolumeFee(billableWeight);
        decimal fragileFee = 0m;
        decimal coldChainFee = isColdChain ? 180m : 0m;

        string? airZoneLabel = null;
        decimal airCargoFee = 0m;
        if (isAirCargo)
        {
            var zone = GetAirCargoZoneTariff(airCargoDestinationCode!);
            airZoneLabel = zone.ZoneLabel;
            decimal first50 = Math.Min(billableWeight, 50m);
            decimal above50 = Math.Max(0m, billableWeight - 50m);
            airCargoFee = RoundCurrency(zone.BaseFee + (first50 * zone.RateUpTo50) + (above50 * zone.RateAbove50));
        }

        decimal subtotalBeforeExpress = baseFee + distanceFee + pickupFee + volumeFee + fragileFee + coldChainFee + airCargoFee;
        decimal expressExtraFee = isExpress ? RoundCurrency(subtotalBeforeExpress * 0.30m) : 0m;

        decimal subtotalBeforeFuel = subtotalBeforeExpress + expressExtraFee;
        decimal fuelRate = GetFuelSurchargeRate(LockedDieselPriceTryPerLiter);
        decimal fuelSurchargeFee = RoundCurrency(subtotalBeforeFuel * fuelRate);

        decimal total = RoundCurrency(subtotalBeforeFuel + fuelSurchargeFee);

        return new FeeBreakdown(
            vehicleType,
            isStandardEnvelope,
            isTieredDistance,
            baseFee,
            effectiveDistanceKm,
            distanceRatePerKm,
            distanceFee,
            hasDoorPickup,
            hasDoorPickup ? originDistrict!.Name : null,
            pickupFee,
            volumeFee,
            billableWeight,
            fragileFee,
            coldChainFee,
            airZoneLabel,
            airCargoFee,
            expressExtraFee,
            LockedDieselPriceTryPerLiter,
            fuelRate,
            fuelSurchargeFee,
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
        string? airCargoDestinationCode,
        PackageType packageType = PackageType.Box,
        bool isDoorPickup = false,
        District? originDistrict = null,
        bool isHighSecurity = false)
    {
        return CalculateFeeBreakdown(
            district,
            weightKg,
            volumetricWeight,
            isFragile,
            isExpress,
            isColdChain,
            airCargoDestinationCode,
            packageType,
            isDoorPickup,
            originDistrict,
            isHighSecurity).TotalFee;
    }

    public VehicleType RecommendVehicleType(
        double weightKg,
        double volumetricWeight,
        PackageType packageType,
        bool isColdChain,
        double distanceFromKonakKm = 0,
        bool isHighSecurity = false)
    {
        if (isColdChain)
            return VehicleType.Refrigerated;

        if (packageType == PackageType.Pallet || weightKg > 1200 || volumetricWeight > 1200)
            return VehicleType.Truck;

        // Yüksek güvenlikli / değerli gönderiler (ruhsatlı silah, mücevher vb.) motokurye ile taşınmaz; Özel Sevk (Ford Transit Courier) atanır
        if (isHighSecurity)
            return (weightKg <= 500 && volumetricWeight <= 500) ? VehicleType.SecureCourier : VehicleType.Van;

        // 25 km üzerindeki dış ilçelerde (Menemen, Kemalpaşa, Urla, Çeşme vb.) paket ağırlığından bağımsız motokurye çıkarılmaz
        if (distanceFromKonakKm <= MotorcycleMaxDistanceKm && weightKg <= 25 && volumetricWeight <= 20)
            return VehicleType.Motorcycle;

        return VehicleType.Van;
    }

    // Gerçekçi operasyon saatleri (TR UTC+3 — kalıcı GMT+3)
    private static readonly TimeSpan TurkeyOffset = TimeSpan.FromHours(3);
    private static readonly TimeSpan IntakeOpenTime = new(8, 30, 0);
    private static readonly TimeSpan IntakeCloseTime = new(20, 0, 0);
    private static readonly TimeSpan ExpressDeliveryLatestTime = new(21, 30, 0);
    private static readonly TimeSpan StandardCutoffTime = new(11, 30, 0);          // 12:00 şube çıkışına 30 dk yükleme kesimi
    private static readonly TimeSpan StandardWaveDepartureTime = new(12, 0, 0);
    private static readonly TimeSpan AirExpressCutoffTime = new(10, 30, 0);        // 11:00 havalimanı aracına 30 dk yükleme kesimi
    private static readonly string[] TrShortDays = ["Paz", "Pzt", "Sal", "Çar", "Per", "Cum", "Cmt"];

    private static DateTime AdvanceBusinessDays(DateTime date, int businessDays)
    {
        var current = date.Date;
        int added = 0;
        while (added < businessDays)
        {
            current = current.AddDays(1);
            if (current.DayOfWeek != DayOfWeek.Sunday)
                added++;
        }
        return current;
    }

    private static DateTime RoundUpTo5Minutes(DateTime dt)
    {
        var baseDt = new DateTime(dt.Year, dt.Month, dt.Day, dt.Hour, dt.Minute, 0, dt.Kind);
        if (dt.Second > 0 || dt.Millisecond > 0)
            baseDt = baseDt.AddMinutes(1);

        int rem = baseDt.Minute % 5;
        return rem == 0 ? baseDt : baseDt.AddMinutes(5 - rem);
    }

    private static string FormatDayTag(DateTime targetDate, DateTime todayDate)
    {
        int diff = (targetDate.Date - todayDate.Date).Days;
        if (diff <= 0) return "Bugün";
        if (diff == 1) return "Yarın";
        return TrShortDays[(int)targetDate.DayOfWeek];
    }

    private static string FormatShortDuration(int totalMinutes)
    {
        int rounded = Math.Max(15, ((totalMinutes + 4) / 5) * 5);
        int hours = rounded / 60;
        int mins = rounded % 60;
        if (hours == 0) return $"~{mins} dk";
        if (mins == 0) return $"~{hours} saat";
        return $"~{hours} sa {mins:D2} dk";
    }

    public DeliveryEstimate CalculateDeliveryEstimate(
        District district,
        bool isExpress,
        PackageType packageType = PackageType.Box,
        double weightKg = 1.0,
        double volumetricWeight = 1.0,
        bool isColdChain = false,
        string? airCargoDestinationCode = null,
        bool isDoorPickup = false,
        District? originDistrict = null,
        DateTime? nowUtcOverride = null)
    {
        var nowUtc = nowUtcOverride?.ToUniversalTime() ?? DateTime.UtcNow;
        var nowTr = DateTime.SpecifyKind(nowUtc + TurkeyOffset, DateTimeKind.Unspecified);
        var todayTr = nowTr.Date;

        bool hasDoorPickup = isDoorPickup && originDistrict != null;
        double originKm = hasDoorPickup ? Math.Max(0, originDistrict!.DistanceFromKonakKm) : 0;

        // 1. Şehir Dışı Hava Kargo: Şube aracı 11:00'de çıkar (şube kesim 10:30, adresten alım 09:30 / uzak 08:30), 12:00'de ADB uçağına verilir
        if (!string.IsNullOrWhiteSpace(airCargoDestinationCode))
        {
            var code = airCargoDestinationCode.Trim().ToUpperInvariant();
            DateTime flightDate;
            if (isExpress)
            {
                var airCutoff = !hasDoorPickup
                    ? AirExpressCutoffTime
                    : (originKm <= MotorcycleMaxDistanceKm ? new TimeSpan(9, 30, 0) : IntakeOpenTime);
                flightDate = nowTr.TimeOfDay < airCutoff ? todayTr : todayTr.AddDays(1);
            }
            else
            {
                flightDate = AdvanceBusinessDays(todayTr, 1);
            }

            var flightDayTag = FormatDayTag(flightDate, todayTr);
            var pickupSuffix = hasDoorPickup ? $" · {originDistrict!.Name} alımlı" : "";
            DateTime etaTr;
            string dispatchNote;

            if (code == "IST")
            {
                etaTr = flightDate + (isExpress ? new TimeSpan(18, 30, 0) : new TimeSpan(19, 0, 0));
                dispatchNote = $"{flightDayTag} 11:00 şube aracı · 12:00 uçağı{pickupSuffix}";
            }
            else
            {
                var (zoneLabel, _, _, _) = GetAirCargoZoneTariff(code);
                bool isFarEastZone = zoneLabel == "Bölge 3";
                DateTime deliveryDate = isExpress
                    ? flightDate.AddDays(1)
                    : AdvanceBusinessDays(flightDate, 1);

                var deliveryClock = isFarEastZone
                    ? (isExpress ? new TimeSpan(14, 0, 0) : new TimeSpan(15, 0, 0))
                    : (isExpress ? new TimeSpan(10, 30, 0) : new TimeSpan(11, 30, 0));

                etaTr = deliveryDate + deliveryClock;
                dispatchNote = $"{flightDayTag} 12:00 uçağı · İstanbul aktarmalı{pickupSuffix}";
            }

            var etaUtcAir = DateTime.SpecifyKind(etaTr - TurkeyOffset, DateTimeKind.Utc);
            var hoursAir = Math.Max(1.0, Math.Round((etaUtcAir - nowUtc).TotalHours, 1));
            var labelAir = $"{FormatDayTag(etaTr.Date, todayTr)} {etaTr:HH:mm}";
            return new DeliveryEstimate(etaUtcAir, hoursAir, labelAir, dispatchNote);
        }

        bool isDirectExpress = hasDoorPickup && isExpress;
        double effectiveKm = isDirectExpress
            ? EstimateRoadDistanceKm(originDistrict!, district)
            : Math.Max(0, district.DistanceFromKonakKm);
        double maxOperationalKm = hasDoorPickup ? Math.Max(originKm, effectiveKm) : effectiveKm;
        var vehicleType = RecommendVehicleType(weightKg, volumetricWeight, packageType, isColdChain, maxOperationalKm);

        // 2. İzmir İçi Ekspres: Pazar dahil haftanın 7 günü, 08:30–20:00 kabul penceresinde anlık çıkış
        if (isExpress)
        {
            double transitMinutes;
            if (isDirectExpress)
            {
                // Adresten alım: Kurye göndericiye yaklaşır + teslim alır + doğrudan alıcı ilçeye sürer
                double pickupApproachMin = vehicleType switch
                {
                    VehicleType.Motorcycle => 25.0 + (originKm / 35.0) * 60.0,
                    VehicleType.Truck => 45.0 + (originKm / 45.0) * 60.0,
                    _ => 30.0 + (originKm / 55.0) * 60.0
                };
                double directDeliverMin = vehicleType switch
                {
                    VehicleType.Motorcycle => 15.0 + (effectiveKm / 32.0) * 60.0,
                    VehicleType.Truck => 45.0 + (effectiveKm / 45.0) * 60.0,
                    _ => 20.0 + (effectiveKm / 55.0) * 60.0
                };
                transitMinutes = pickupApproachMin + directDeliverMin;
            }
            else
            {
                transitMinutes = vehicleType switch
                {
                    VehicleType.Motorcycle => 45.0 + (effectiveKm / 32.0) * 60.0,
                    VehicleType.Refrigerated => 60.0 + (effectiveKm / 55.0) * 60.0,
                    VehicleType.Truck => 90.0 + (effectiveKm / 45.0) * 60.0,
                    _ => 60.0 + (effectiveKm / 55.0) * 60.0
                };
            }

            DateTime departTr;
            bool immediateDispatch = false;

            if (nowTr.TimeOfDay < IntakeOpenTime)
            {
                departTr = todayTr + IntakeOpenTime;
            }
            else if (nowTr.TimeOfDay >= IntakeCloseTime)
            {
                departTr = todayTr.AddDays(1) + IntakeOpenTime;
            }
            else
            {
                var candidateEta = RoundUpTo5Minutes(nowTr.AddMinutes(transitMinutes));
                if (candidateEta.Date > todayTr || candidateEta.TimeOfDay > ExpressDeliveryLatestTime)
                {
                    departTr = todayTr.AddDays(1) + IntakeOpenTime;
                }
                else
                {
                    departTr = nowTr;
                    immediateDispatch = true;
                }
            }

            var etaTr = RoundUpTo5Minutes(departTr.AddMinutes(transitMinutes));
            var etaUtcExp = DateTime.SpecifyKind(etaTr - TurkeyOffset, DateTimeKind.Utc);
            var hoursExp = Math.Max(0.5, Math.Round((etaUtcExp - nowUtc).TotalHours, 1));
            var originLabel = hasDoorPickup ? $"{originDistrict!.Name} alımlı · " : "";

            if (immediateDispatch)
            {
                var label = FormatShortDuration((int)Math.Ceiling(transitMinutes));
                var note = nowTr.DayOfWeek == DayOfWeek.Sunday
                    ? $"Pazar anlık ekspres · {originLabel}tahmini {etaTr:HH:mm}"
                    : $"Anlık ekspres · {originLabel}tahmini {etaTr:HH:mm}";
                return new DeliveryEstimate(etaUtcExp, hoursExp, label, note);
            }
            else
            {
                var dayTag = FormatDayTag(etaTr.Date, todayTr);
                var label = $"{dayTag} {etaTr:HH:mm}";
                var note = $"{dayTag} 08:30 ilk ekspres · {originLabel}çıkış";
                return new DeliveryEstimate(etaUtcExp, hoursExp, label, note.TrimEnd('·', ' '));
            }
        }

        // 3. İzmir İçi Standart: Pzt–Cmt 12:00 dağıtım dalgası (şube kesim 11:30, adresten alım yakın 10:30 / uzak 09:30)
        var stdCutoff = !hasDoorPickup
            ? StandardCutoffTime
            : (originKm <= MotorcycleMaxDistanceKm ? new TimeSpan(10, 30, 0) : new TimeSpan(9, 30, 0));

        DateTime dispatchDate;
        if (nowTr.DayOfWeek == DayOfWeek.Sunday)
        {
            dispatchDate = todayTr.AddDays(1);
        }
        else if (nowTr.TimeOfDay < stdCutoff)
        {
            dispatchDate = todayTr;
        }
        else
        {
            dispatchDate = AdvanceBusinessDays(todayTr, 1);
        }

        double waveTransitMinutes = vehicleType switch
        {
            VehicleType.Motorcycle => 60.0 + (effectiveKm / 30.0) * 60.0,
            VehicleType.Refrigerated => 65.0 + (effectiveKm / 52.0) * 60.0,
            VehicleType.Truck => 105.0 + (effectiveKm / 42.0) * 60.0,
            _ => 75.0 + (effectiveKm / 52.0) * 60.0
        };

        var waveEtaTr = RoundUpTo5Minutes(dispatchDate + StandardWaveDepartureTime + TimeSpan.FromMinutes(waveTransitMinutes));
        if (waveEtaTr.TimeOfDay > IntakeCloseTime)
            waveEtaTr = dispatchDate + new TimeSpan(19, 30, 0);

        var etaUtcStd = DateTime.SpecifyKind(waveEtaTr - TurkeyOffset, DateTimeKind.Utc);
        var hoursStd = Math.Max(1.0, Math.Round((etaUtcStd - nowUtc).TotalHours, 1));
        var waveDayTag = FormatDayTag(waveEtaTr.Date, todayTr);
        var stdLabel = $"{waveDayTag} {waveEtaTr:HH:mm}";
        var stdNote = hasDoorPickup
            ? $"{waveDayTag} 12:00 çıkışı · {originDistrict!.Name} alımlı"
            : $"{waveDayTag} 12:00 dağıtım çıkışı";

        return new DeliveryEstimate(etaUtcStd, hoursStd, stdLabel, stdNote);
    }

    public DateTime CalculateEstimatedDelivery(
        District district,
        bool isExpress,
        PackageType packageType = PackageType.Box,
        double weightKg = 1.0,
        double volumetricWeight = 1.0,
        bool isColdChain = false,
        string? airCargoDestinationCode = null,
        bool isDoorPickup = false,
        District? originDistrict = null)
    {
        return CalculateDeliveryEstimate(
            district,
            isExpress,
            packageType,
            weightKg,
            volumetricWeight,
            isColdChain,
            airCargoDestinationCode,
            isDoorPickup,
            originDistrict).EstimatedDeliveryUtc;
    }

    public Vehicle? SelectSuitableVehicle(
        IEnumerable<Vehicle> vehicles,
        double totalWeightKg,
        bool requiresColdChain,
        bool hasPallet,
        double maxStopDistanceKm = 0,
        double totalBillableLoad = 0,
        double maxStopDesi = 0,
        bool requiresHighSecurity = false)
    {
        var candidates = vehicles.Where(v => v.IsAvailable && v.CapacityKg >= totalWeightKg);

        if (requiresHighSecurity || maxStopDistanceKm > MotorcycleMaxDistanceKm || maxStopDesi > 20 || totalBillableLoad > 25)
        {
            candidates = candidates.Where(v => v.Type != VehicleType.Motorcycle);
        }

        if (requiresColdChain)
        {
            return candidates.Where(v => v.HasColdChain)
                             .OrderBy(v => v.CapacityKg)
                             .FirstOrDefault();
        }

        if (hasPallet || maxStopDesi > 1200 || totalBillableLoad > 1200)
        {
            return candidates.Where(v => v.Type == VehicleType.Truck || v.Type == VehicleType.Van)
                             .OrderByDescending(v => v.Type == VehicleType.Truck)
                             .ThenBy(v => v.CapacityKg)
                             .FirstOrDefault();
        }

        if (requiresHighSecurity)
        {
            return candidates.Where(v => v.Type == VehicleType.SecureCourier)
                             .OrderBy(v => v.CapacityKg)
                             .FirstOrDefault()
                   ?? candidates.Where(v => !v.HasColdChain)
                                .OrderBy(v => v.CapacityKg)
                                .FirstOrDefault()
                   ?? candidates.OrderBy(v => v.CapacityKg).FirstOrDefault();
        }

        return candidates.Where(v => !v.HasColdChain && v.Type != VehicleType.SecureCourier)
                         .OrderBy(v => v.CapacityKg)
                         .FirstOrDefault()
               ?? candidates.Where(v => !v.HasColdChain)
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
        VehicleType.SecureCourier => "Özel Sevk",
        _ => type.ToString()
    };
}
