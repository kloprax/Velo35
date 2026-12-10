namespace Velo35.DTOs;

public record LoginRequest(string Email, string Password);

public record LoginResponse(
    string Token,
    int Id,
    string FullName,
    string Email,
    string Role
);

public record CreateStaffRequest(
    string FullName,
    string Email,
    string Password,
    string Role = "Staff"
);
