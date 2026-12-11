namespace Velo35.DTOs;

public record AiShipmentRequest(string? Text);

public record MediaAttachment(byte[] Data, string MimeType, string? FileName = null);

public class AiShipmentAnalysisResult
{
    public string? SenderName { get; set; }
    public string? SenderPhone { get; set; }
    public string? RecipientName { get; set; }
    public string? RecipientPhone { get; set; }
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
    public string? AiCustomerWarning { get; set; }       // Insurance / packaging warning
    public string? AiOperationNote { get; set; }         // Courier / missing-info note
    public string? TranscribedSummary { get; set; }      // Short Turkish summary extracted from image/audio input
    public string? AssistantReply { get; set; }          // Polite contextual Turkish request when required fields are missing
    public bool? IsSuspiciousOrFake { get; set; }        // True when public input appears to be gibberish, spam, or fabricated
    public List<string>? InvalidFields { get; set; }     // Field keys rejected as fake/unrealistic (senderName, senderPhone, recipientName, recipientPhone, district, streetAddress, contentDescription)
}

public record UpdateStatusRequest(
    string NewStatus,     // Received, InTransit, OutForDelivery, Delivered, Cancelled
    string? Description,
    string? DeliveryPin   // Optional verification code checked when marking Delivered
);
