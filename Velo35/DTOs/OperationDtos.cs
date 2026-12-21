namespace Velo35.DTOs;

public record CreateRouteRequest(
    string? Corridor = null,       // Central, North, East, South, West (opsiyonel eğer ShipmentIds verilmişse)
    int? VehicleId = null,         // Seçili filo aracı (null = otomatik en uygun araç; dolu = kurye/personel seçimi)
    int? CourierUserId = null,     // Belirli bir dağıtıcıya ata
    bool AutoAssignCourier = true, // Boşta aktif dağıtıcı varsa otomatik ata
    List<int>? ShipmentIds = null, // Belirli kargo(lar)ı dağıtıma çıkar (null = koridordaki hazır tüm kargolar)
    bool IncludeAiBrief = true
);

public record MorningDispatchRequest(
    List<string>? Corridors = null,
    bool IncludeAiBrief = true,
    int? VehicleId = null,
    int? CourierUserId = null,
    bool AutoAssignCourier = true
);

public record CreateVehicleRequest(
    string LicensePlate,
    string MakeModel,
    string Type, // Motorcycle, Van, Truck, Refrigerated
    double CapacityKg,
    bool HasColdChain
);

public record AssignCourierRequest(int? CourierUserId);

public record CreateContactRequest(
    string FullNameOrCompany,
    string Email,
    string Message
);

public record ContactTriageInput(
    int Id,
    string FullNameOrCompany,
    string Email,
    string Message
);

public record ContactTriageResult(
    int Id,
    string Label,
    string Reason
);
