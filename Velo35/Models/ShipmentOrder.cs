namespace Velo35.Models;

public class ShipmentOrder
{
    public int Id { get; set; }
    public string TrackingCode { get; set; } = string.Empty;
    public string DeliveryPin { get; set; } = string.Empty;

    public string SenderName { get; set; } = "Bireysel Gönderici";
    public string? SenderPhone { get; set; }
    public string RecipientName { get; set; } = string.Empty;
    public string? RecipientPhone { get; set; }
    public string? RecipientEmail { get; set; }
    public DateTime? PinEmailSentAt { get; set; }
    public int FailedPinAttempts { get; set; }
    public DateTime? PinLockedUntilUtc { get; set; }
    public string StreetAddress { get; set; } = string.Empty;

    public string ContentDescription { get; set; } = string.Empty;
    public PackageType PackageType { get; set; } = PackageType.Box;
    public double WeightKg { get; set; } = 1.0;
    public double VolumetricWeight { get; set; } = 1.0;
    public bool IsFragile { get; set; }
    public bool IsExpress { get; set; }
    public bool IsColdChain { get; set; }
    public string? AirCargoDestinationCode { get; set; }

    // Teslim alma şekli: false = Şubeye Elden Teslim (Konak), true = Adresten Alım
    public bool IsDoorPickup { get; set; }
    public int? OriginDistrictId { get; set; }
    public District? OriginDistrict { get; set; }
    public string? PickupAddress { get; set; }
    public bool IsPickedUp { get; set; } = true;
    public int DeliveryAttemptCount { get; set; }
    public bool IsAirportHandedOver { get; set; }

    public decimal Fee { get; set; }
    public ShipmentStatus Status { get; set; } = ShipmentStatus.Received;
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime? EstimatedDeliveryAt { get; set; }

    // AI audit & transparency metadata
    public string? RawAiInput { get; set; }
    public string? AiCustomerWarning { get; set; }
    public string? AiOperationNote { get; set; }

    // Manual submission anti-spam & admin approval metadata
    public string? SubmissionSource { get; set; }
    public string? RequesterIp { get; set; }
    public DateTime? ApprovedAt { get; set; }
    public int? ApprovedByUserId { get; set; }

    // Geocoding & optimized delivery stop metadata
    public double? GeocodedLatitude { get; set; }
    public double? GeocodedLongitude { get; set; }
    public string? GeocodeSource { get; set; }
    public int? RouteStopOrder { get; set; }
    public double? LegDistanceKm { get; set; }
    public int? LegDurationMinutes { get; set; }

    public int DistrictId { get; set; }
    public District District { get; set; } = null!;

    public int? DeliveryRouteId { get; set; }
    public DeliveryRoute? DeliveryRoute { get; set; }

    public List<ShipmentEvent> Events { get; set; } = new();
}
