using Microsoft.AspNetCore.Identity;
using Velo35.Models;

namespace Velo35.Data;

public static class DbInitializer
{
    public static void SeedUsers(WebApplication app)
    {
        using var scope = app.Services.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<VeloDbContext>();

        if (context.Users.Any()) return;

        var hasher = new PasswordHasher<User>();

        var admin = new User
        {
            FullName = "Sistem Yöneticisi",
            Email = "admin@velo35.com",
            Role = UserRole.Admin,
            IsActive = true
        };
        admin.PasswordHash = hasher.HashPassword(admin, "Admin123!");

        var staff = new User
        {
            FullName = "Operasyon Personeli",
            Email = "personel@velo35.com",
            Role = UserRole.Staff,
            IsActive = true
        };
        staff.PasswordHash = hasher.HashPassword(staff, "Personel123!");

        context.Users.AddRange(admin, staff);
        context.SaveChanges();
    }
}
