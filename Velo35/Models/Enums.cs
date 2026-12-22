namespace Velo35.Models;

public enum UserRole
{
    Admin = 1,
    Staff = 2,
    Courier = 3
}

public enum ShipmentStatus
{
    Received = 1,
    InTransit = 2,
    OutForDelivery = 3,
    Delivered = 4,
    Cancelled = 5,
    PendingApproval = 6
}

public enum CorridorType
{
    Central = 1,
    North = 2,
    East = 3,
    South = 4,
    West = 5
}

public enum PackageType
{
    Envelope = 1,
    Box = 2,
    Pallet = 3
}

public enum VehicleType
{
    Motorcycle = 1,
    Van = 2,
    Truck = 3,
    Refrigerated = 4,
    SecureCourier = 5
}
