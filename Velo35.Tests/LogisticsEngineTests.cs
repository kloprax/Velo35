using Velo35.Models;
using Velo35.Services;
using Xunit;

namespace Velo35.Tests;

public class LogisticsEngineTests
{
    private readonly LogisticsEngine _engine = new();

    private static District MakeDistrict(int id, string name, CorridorType corridor, double distanceKm, double lat = 38.45, double lon = 27.12) => new()
    {
        Id = id,
        Name = name,
        City = "İzmir",
        Corridor = corridor,
        DistanceFromKonakKm = distanceKm,
        Latitude = lat,
        Longitude = lon
    };

    private static List<Vehicle> MakeFleet(bool includeSecureCourier = true)
    {
        var list = new List<Vehicle>
        {
            new() { Id = 1, LicensePlate = "35 VLO 001", MakeModel = "Honda PCX 125", Type = VehicleType.Motorcycle, CapacityKg = 25, IsAvailable = true },
            new() { Id = 4, LicensePlate = "35 VLO 004", MakeModel = "Ford Transit Custom", Type = VehicleType.Van, CapacityKg = 800, IsAvailable = true },
            new() { Id = 11, LicensePlate = "35 VLO 011", MakeModel = "Mercedes-Benz Sprinter Frigo", Type = VehicleType.Refrigerated, CapacityKg = 600, HasColdChain = true, IsAvailable = true }
        };
        if (includeSecureCourier)
            list.Add(new Vehicle { Id = 13, LicensePlate = "35 VLO 013", MakeModel = "Ford Transit Courier", Type = VehicleType.SecureCourier, CapacityKg = 500, IsAvailable = true });
        return list;
    }

    [Fact]
    public void FragileLabel_IsFree_AndDoesNotIncreaseTotalFee()
    {
        var karsiyaka = MakeDistrict(3, "Karşıyaka", CorridorType.North, 11.2);
        var normal = _engine.CalculateFeeBreakdown(karsiyaka, 2, 2, isFragile: false, isExpress: false, isColdChain: false, null);
        var fragile = _engine.CalculateFeeBreakdown(karsiyaka, 2, 2, isFragile: true, isExpress: false, isColdChain: false, null);

        Assert.Equal(0m, fragile.FragileFee);
        Assert.Equal(normal.TotalFee, fragile.TotalFee);
    }

    [Fact]
    public void Envelope_LightWeight_BillsAtExactWeightWithoutHalfKgClamp()
    {
        var karsiyaka = MakeDistrict(3, "Karşıyaka", CorridorType.North, 11.2);
        var breakdown = _engine.CalculateFeeBreakdown(karsiyaka, 0.2, 0.2, false, false, false, null, PackageType.Envelope);

        Assert.Equal(0.2m, breakdown.BillableWeight);
        Assert.True(breakdown.IsEnvelopeTariff);
    }

    [Fact]
    public void RecommendVehicleType_Respects25KmMotorcycleLimit()
    {
        Assert.Equal(VehicleType.Motorcycle, _engine.RecommendVehicleType(2, 2, PackageType.Box, false, 25.0));
        Assert.Equal(VehicleType.Van, _engine.RecommendVehicleType(2, 2, PackageType.Box, false, 25.1));
    }

    [Fact]
    public void RecommendVehicleType_AssignsVanForBulkyDesi_AndRefrigeratedForColdChain()
    {
        Assert.Equal(VehicleType.Van, _engine.RecommendVehicleType(5, 150, PackageType.Box, false, 5.0));
        Assert.Equal(VehicleType.Refrigerated, _engine.RecommendVehicleType(1, 1, PackageType.Box, true, 3.0));
        Assert.Equal(VehicleType.Truck, _engine.RecommendVehicleType(100, 100, PackageType.Pallet, false, 10.0));
    }

    [Fact]
    public void RecommendVehicleType_AssignsSecureCourierForHighSecurityShipments()
    {
        var rec = _engine.RecommendVehicleType(2, 2, PackageType.Box, false, 11.2, isHighSecurity: true);
        Assert.Equal(VehicleType.SecureCourier, rec);

        var envBreakdown = _engine.CalculateFeeBreakdown(
            MakeDistrict(1, "Konak", CorridorType.Central, 1.5),
            0.5, 0.5, false, false, false, null, PackageType.Envelope, isHighSecurity: true);
        Assert.Equal(VehicleType.SecureCourier, envBreakdown.VehicleType);
        Assert.False(envBreakdown.IsEnvelopeTariff);
    }

    [Fact]
    public void SelectSuitableVehicle_PrefersSecureCourier_FallsBackToVanNeverMotorcycle()
    {
        var highSecWithCourier = _engine.SelectSuitableVehicle(MakeFleet(includeSecureCourier: true), 2, false, false, 11.2, 2, 2, requiresHighSecurity: true);
        Assert.Equal(VehicleType.SecureCourier, highSecWithCourier!.Type);

        var highSecFallback = _engine.SelectSuitableVehicle(MakeFleet(includeSecureCourier: false), 2, false, false, 11.2, 2, 2, requiresHighSecurity: true);
        Assert.NotNull(highSecFallback);
        Assert.Equal(VehicleType.Van, highSecFallback!.Type);

        var normalVehicle = _engine.SelectSuitableVehicle(MakeFleet(includeSecureCourier: true), 2, false, false, 11.2, 2, 2, requiresHighSecurity: false);
        Assert.Equal(VehicleType.Motorcycle, normalVehicle!.Type);
    }

    [Fact]
    public void TieredVolumeFee_IsMonotonicAndUsesLowerMarginalRate()
    {
        Assert.Equal(80m, LogisticsEngine.CalculateTieredVolumeFee(5m));
        Assert.Equal(145m, LogisticsEngine.CalculateTieredVolumeFee(10m));
    }

    [Theory]
    [InlineData("IST", "Bölge 1", 320, 18, 12)]
    [InlineData("ESB", "Bölge 2", 390, 22, 15)]
    [InlineData("TZX", "Bölge 3", 460, 26, 18)]
    public void AirCargoTariff_AppliesThreeZonesAndFiftyKgThreshold(string code, string expectedZone, decimal baseFee, decimal rateLow, decimal rateHigh)
    {
        var adb = MakeDistrict(19, "ADB Havalimanı Kargo Terminali", CorridorType.South, 18.2);
        var b40 = _engine.CalculateFeeBreakdown(adb, 40, 40, false, false, false, code);
        var b60 = _engine.CalculateFeeBreakdown(adb, 60, 60, false, false, false, code);

        Assert.Equal(expectedZone, b40.AirCargoZoneLabel);
        Assert.Equal(baseFee + (40m * rateLow), b40.AirCargoFee);
        Assert.Equal(baseFee + (50m * rateLow) + (10m * rateHigh), b60.AirCargoFee);
    }

    [Fact]
    public void DirectExpressDoorPickup_DoesNotChargeHubPickupKm()
    {
        var bornova = MakeDistrict(8, "Bornova", CorridorType.East, 10.8, 38.4697, 27.2138);
        var karsiyaka = MakeDistrict(3, "Karşıyaka", CorridorType.North, 11.2, 38.4561, 27.1119);

        var directExpress = _engine.CalculateFeeBreakdown(karsiyaka, 3, 3, false, true, false, null, PackageType.Box, true, bornova);
        var standardPickup = _engine.CalculateFeeBreakdown(karsiyaka, 3, 3, false, false, false, null, PackageType.Box, true, bornova);

        Assert.Equal(40m, directExpress.PickupFee); // Motorcycle base pickup fee only
        Assert.True(standardPickup.PickupFee > directExpress.PickupFee);
    }

    [Theory]
    [InlineData(PackageType.Envelope, 2.5, 1.0, false)]
    [InlineData(PackageType.Envelope, 1.0, 2.5, false)]
    [InlineData(PackageType.Box, 101.0, 10.0, false)]
    [InlineData(PackageType.Box, 10.0, 301.0, false)]
    [InlineData(PackageType.Pallet, 3501.0, 100.0, false)]
    [InlineData(PackageType.Box, 0.0, 1.0, false)]
    [InlineData(PackageType.Box, -2.0, 1.0, false)]
    [InlineData(PackageType.Envelope, 0.2, 0.2, true)]
    [InlineData(PackageType.Box, 25.0, 40.0, true)]
    [InlineData(PackageType.Pallet, 1200.0, 1500.0, true)]
    public void ValidatePackageSpecs_EnforcesLimits(PackageType pkg, double kg, double desi, bool expectedValid)
    {
        var ok = LogisticsEngine.ValidatePackageSpecs(pkg, kg, desi, out _, out _, out _);
        Assert.Equal(expectedValid, ok);
    }

    [Theory]
    [InlineData(PackageType.Envelope, 46, 20, 5, false)]
    [InlineData(PackageType.Box, 0, 20, 20, false)]
    [InlineData(PackageType.Box, 201, 20, 20, false)]
    [InlineData(PackageType.Box, 40, 30, 20, true)]
    public void ValidatePackageDimensions_EnforcesEdgeAndPositiveLimits(PackageType pkg, double l, double w, double h, bool expectedValid)
    {
        var err = LogisticsEngine.ValidatePackageDimensions(pkg, l, w, h);
        Assert.Equal(expectedValid, err == null);
    }

    [Fact]
    public void DeliveryEstimate_SundayStandardDefersToNextBusinessDay_WhileExpressRuns()
    {
        var karsiyaka = MakeDistrict(3, "Karşıyaka", CorridorType.North, 11.2);
        var sundayMorningUtc = new DateTime(2026, 12, 27, 6, 30, 0, DateTimeKind.Utc); // Sunday 09:30 TR

        var standard = _engine.CalculateDeliveryEstimate(karsiyaka, false, PackageType.Box, 2, 2, false, null, false, null, sundayMorningUtc);
        var express = _engine.CalculateDeliveryEstimate(karsiyaka, true, PackageType.Box, 2, 2, false, null, false, null, sundayMorningUtc);

        Assert.Equal(DayOfWeek.Monday, standard.EstimatedDeliveryUtc.AddHours(3).DayOfWeek);
        Assert.Equal(DayOfWeek.Sunday, express.EstimatedDeliveryUtc.AddHours(3).DayOfWeek);
    }

    [Fact]
    public void DeliveryEstimate_WeekdayPostCutoff_DefersStandardToNextDay()
    {
        var karsiyaka = MakeDistrict(3, "Karşıyaka", CorridorType.North, 11.2);
        var monday10Tr = new DateTime(2026, 12, 28, 7, 0, 0, DateTimeKind.Utc);
        var monday14Tr = new DateTime(2026, 12, 28, 11, 0, 0, DateTimeKind.Utc);

        var beforeCutoff = _engine.CalculateDeliveryEstimate(karsiyaka, false, PackageType.Box, 2, 2, false, null, false, null, monday10Tr);
        var afterCutoff = _engine.CalculateDeliveryEstimate(karsiyaka, false, PackageType.Box, 2, 2, false, null, false, null, monday14Tr);

        Assert.Equal(DayOfWeek.Monday, beforeCutoff.EstimatedDeliveryUtc.AddHours(3).DayOfWeek);
        Assert.Equal(DayOfWeek.Tuesday, afterCutoff.EstimatedDeliveryUtc.AddHours(3).DayOfWeek);
    }

    [Fact]
    public void DeliveryEstimate_AirCargoAfterCutoff_DefersToNextFlight()
    {
        var adb = MakeDistrict(19, "ADB Havalimanı Kargo Terminali", CorridorType.South, 18.2);
        var tuesday09Tr = new DateTime(2026, 12, 29, 6, 0, 0, DateTimeKind.Utc);
        var tuesday12Tr = new DateTime(2026, 12, 29, 9, 0, 0, DateTimeKind.Utc);

        var beforeAir = _engine.CalculateDeliveryEstimate(adb, true, PackageType.Box, 2, 2, false, "IST", false, null, tuesday09Tr);
        var afterAir = _engine.CalculateDeliveryEstimate(adb, true, PackageType.Box, 2, 2, false, "IST", false, null, tuesday12Tr);

        Assert.Equal(DayOfWeek.Tuesday, beforeAir.EstimatedDeliveryUtc.AddHours(3).DayOfWeek);
        Assert.Equal(DayOfWeek.Wednesday, afterAir.EstimatedDeliveryUtc.AddHours(3).DayOfWeek);
    }
}
