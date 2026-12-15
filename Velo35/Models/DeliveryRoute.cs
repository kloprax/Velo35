namespace Velo35.Models;

public class DeliveryRoute
{
    public int Id { get; set; }
    public string DispatchCode { get; set; } = string.Empty;
    public CorridorType Corridor { get; set; }
    public double TotalDistanceKm { get; set; }
    public int EstimatedDurationMinutes { get; set; }
    public bool IsCompleted { get; set; } = false;
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    // OpenRouteService + Gemini route optimization metadata
    public string? RouteGeometryJson { get; set; }
    public string? AiDispatchBrief { get; set; }
    public string? OptimizationProvider { get; set; }

    public int VehicleId { get; set; }
    public Vehicle Vehicle { get; set; } = null!;

    public int? CreatedByUserId { get; set; }
    public User? CreatedByUser { get; set; }

    public int? AssignedCourierId { get; set; }
    public User? AssignedCourier { get; set; }

    public List<ShipmentOrder> Shipments { get; set; } = new();
}
