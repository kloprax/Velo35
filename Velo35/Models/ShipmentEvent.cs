namespace Velo35.Models;

public class ShipmentEvent
{
    public int Id { get; set; }
    public ShipmentStatus Status { get; set; }
    public string Description { get; set; } = string.Empty;
    public DateTime Timestamp { get; set; } = DateTime.UtcNow;

    public int ShipmentOrderId { get; set; }
    public ShipmentOrder ShipmentOrder { get; set; } = null!;

    public int? PerformedByUserId { get; set; }
    public User? PerformedByUser { get; set; }
}
