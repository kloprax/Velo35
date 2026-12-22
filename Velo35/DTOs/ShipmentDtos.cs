namespace Velo35.DTOs;

public record AiShipmentRequest(string? Text);

public record MediaAttachment(byte[] Data, string MimeType, string? FileName = null);

public class AiShipmentAnalysisResult
{
    public string? SenderName { get; set; }
    public string? SenderPhone { get; set; }
    public string? RecipientName { get; set; }
    public string? RecipientPhone { get; set; }
    public string? RecipientEmail { get; set; }
    public string? DistrictName { get; set; }
    public string? StreetAddress { get; set; }
    public string? ContentDescription { get; set; }
    public string? PackageType { get; set; } // Envelope, Box, Pallet
    public double? WeightKg { get; set; }
    public double? VolumetricWeight { get; set; }
    public bool? IsFragile { get; set; }
    public bool? IsExpress { get; set; }
    public bool? IsColdChain { get; set; }
    public string? AirCargoDestinationCode { get; set; } // e.g., IST, ESB, AYT
    public bool? IsDoorPickup { get; set; }              // true when sender wants courier pickup from their address/district
    public string? OriginDistrictName { get; set; }      // İzmir origin district name when IsDoorPickup is true
    public string? PickupAddress { get; set; }           // Optional sender street address for courier pickup
    public string? AiCustomerWarning { get; set; }       // Insurance / packaging warning
    public string? AiOperationNote { get; set; }         // Courier / missing-info note
    public string? TranscribedSummary { get; set; }      // Short Turkish summary extracted from image/audio input
    public string? AssistantReply { get; set; }          // Polite contextual Turkish request when required fields are missing
    public bool? IsSuspiciousOrFake { get; set; }        // True when public input appears to be gibberish, spam, or fabricated
    public List<string>? InvalidFields { get; set; }     // Field keys rejected as fake/unrealistic (senderName, senderPhone, recipientName, recipientPhone, recipientEmail, district, streetAddress, contentDescription)
    public bool? IsProhibitedContent { get; set; }       // True when content is strictly illegal/prohibited (full-auto weapons, explosives, ammunition, narcotics)
    public string? ProhibitedReason { get; set; }        // Clear Turkish legal explanation when IsProhibitedContent is true
    public bool? RequiresBranchApproval { get; set; }    // True when legal regulated item (e.g. licensed semi-auto firearm / shotgun) requires in-person branch & license check before PIN issuance
}

public record UpdateStatusRequest(
    string NewStatus,     // PendingApproval, Received, InTransit, OutForDelivery, Delivered, Cancelled
    string? Description,
    string? DeliveryPin,  // Optional verification code checked when marking Delivered
    bool IsAirportHandover = false // True when courier hands air-cargo parcel over at ADB Airport Cargo Terminal
);

public record WeighInRequest(
    double WeightKg,
    double VolumetricWeight,
    string? PackageType = null,
    string? Note = null
);

public record BranchIntakeRequest(
    double? WeightKg = null,
    double? VolumetricWeight = null,
    string? PackageType = null,
    string? Note = null
);

public record BranchDeliverRequest(
    string? DeliveryPin = null,
    string? Note = null
);

public record PriceQuoteRequest(
    int? DistrictId,
    string? AirCargoDestinationCode,
    string PackageType = "Box",
    double WeightKg = 1.0,
    double? VolumetricWeight = null,
    double? LengthCm = null,
    double? WidthCm = null,
    double? HeightCm = null,
    bool IsFragile = false,
    bool IsExpress = false,
    bool IsColdChain = false,
    bool IsDoorPickup = false,
    int? OriginDistrictId = null
);

public record ManualShipmentRequest(
    string SenderName,
    string SenderPhone,
    string RecipientName,
    string RecipientPhone,
    int? DistrictId,
    string? AirCargoDestinationCode,
    string StreetAddress,
    string ContentDescription,
    string PackageType = "Box",
    double WeightKg = 1.0,
    double VolumetricWeight = 1.0,
    bool IsFragile = false,
    bool IsExpress = false,
    bool IsColdChain = false,
    string? CustomerNote = null,
    string? Website = null,       // Anti-spam honeypot field (must stay empty)
    long? FillDurationMs = null,  // Anti-spam minimum fill duration check (client elapsed ms)
    string? RecipientEmail = null,
    bool IsDoorPickup = false,
    int? OriginDistrictId = null,
    string? PickupAddress = null
);

public record UpdateShipmentRequest(
    string SenderName,
    string? SenderPhone,
    string RecipientName,
    string? RecipientPhone,
    int DistrictId,
    string? AirCargoDestinationCode,
    string StreetAddress,
    string ContentDescription,
    string PackageType = "Box",
    double WeightKg = 1.0,
    double VolumetricWeight = 1.0,
    bool IsFragile = false,
    bool IsExpress = false,
    bool IsColdChain = false,
    string? AiOperationNote = null,
    string? AiCustomerWarning = null,
    string? ApprovalNote = null,
    string? RecipientEmail = null,
    bool? IsDoorPickup = null,
    int? OriginDistrictId = null,
    string? PickupAddress = null
);

public record RejectShipmentRequest(string? Reason = null);

public record ResendPinRequest(bool Regenerate = false, string? RecipientEmail = null);

public record VerifyTrackingOtpRequest(string Otp);

public record BulkAiParseRequest(
    string Text,
    string? FileName = null
);

public class BulkAiParseResult
{
    public List<AiShipmentAnalysisResult>? Shipments { get; set; }
    public string? Summary { get; set; }
    public int? TotalDetectedCount { get; set; }
    public bool TruncatedToLimit { get; set; }
}

public record BulkConfirmShipmentItem(
    string SenderName,
    string SenderPhone,
    string RecipientName,
    string RecipientPhone,
    string? RecipientEmail,
    int? DistrictId,
    string? DistrictName,
    string? AirCargoDestinationCode,
    string StreetAddress,
    string ContentDescription,
    string PackageType = "Box",
    double WeightKg = 1.0,
    double VolumetricWeight = 1.0,
    bool IsFragile = false,
    bool IsExpress = false,
    bool IsColdChain = false,
    bool IsDoorPickup = false,
    int? OriginDistrictId = null,
    string? OriginDistrictName = null,
    string? PickupAddress = null,
    string? CustomerNote = null,
    string? AiCustomerWarning = null,
    string? AiOperationNote = null,
    bool RequiresBranchApproval = false
);

public record BulkAiConfirmRequest(
    List<BulkConfirmShipmentItem> Items,
    string? FileName = null
);
