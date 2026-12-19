namespace Velo35.DTOs;

public record CreateRouteRequest(string Corridor); // Central, North, East, South, West

public record MorningDispatchRequest(
    List<string>? Corridors = null,
    bool IncludeAiBrief = true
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
