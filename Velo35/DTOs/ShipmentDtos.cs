namespace Velo35.DTOs;

public record AiShipmentRequest(string? Text);

public record MediaAttachment(byte[] Data, string MimeType, string? FileName = null);

public class AiShipmentAnalysisResult
{
    public string SenderName { get; set; } = "Bireysel Gönderici";
    public string? SenderPhone { get; set; }
    public string RecipientName { get; set; } = string.Empty;
    public string? RecipientPhone { get; set; }
    public string DistrictName { get; set; } = "Konak";
    public string StreetAddress { get; set; } = string.Empty;
    public string ContentDescription { get; set; } = string.Empty;
    public string PackageType { get; set; } = "Box"; // Envelope, Box, Pallet
    public double WeightKg { get; set; } = 1.0;
    public double VolumetricWeight { get; set; } = 1.0;
    public bool IsFragile { get; set; }
    public bool IsExpress { get; set; }
    public bool IsColdChain { get; set; }
    public string? AirCargoDestinationCode { get; set; } // e.g., IST, ESB, AYT
    public string? AiCustomerWarning { get; set; }       // Insurance / packaging warning
    public string? AiOperationNote { get; set; }         // Courier / missing-info note
    public string? TranscribedSummary { get; set; }      // Short Turkish summary extracted from image/audio input
}

public record UpdateStatusRequest(
    string NewStatus,     // Received, InTransit, OutForDelivery, Delivered, Cancelled
    string? Description,
    string? DeliveryPin   // Optional verification code checked when marking Delivered
);
