namespace Velo35.DTOs;

public record CreateRouteRequest(string Corridor); // Central, North, East, South, West

public record CreateVehicleRequest(
    string LicensePlate,
    string MakeModel,
    string Type, // Motorcycle, Van, Truck, Refrigerated
    double CapacityKg,
    bool HasColdChain
);

public record CreateContactRequest(
    string FullNameOrCompany,
    string Email,
    string Message
);
