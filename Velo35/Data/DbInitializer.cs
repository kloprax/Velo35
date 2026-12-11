using System.Data;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Velo35.Models;

namespace Velo35.Data;

public static class DbInitializer
{
    public static void SeedUsers(WebApplication app)
    {
        using var scope = app.Services.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<VeloDbContext>();

        EnsureRouteOptimizationSchema(context);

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

    private static void EnsureRouteOptimizationSchema(VeloDbContext context)
    {
        var connection = context.Database.GetDbConnection();
        var shouldClose = connection.State != ConnectionState.Open;
        if (shouldClose)
            connection.Open();

        try
        {
            EnsureColumns(connection, "DagitimRotalari", new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
            {
                ["RouteGeometryJson"] = "TEXT NULL",
                ["AiDispatchBrief"] = "TEXT NULL",
                ["OptimizationProvider"] = "TEXT NULL"
            });

            EnsureColumns(connection, "Kargolar", new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
            {
                ["GeocodedLatitude"] = "REAL NULL",
                ["GeocodedLongitude"] = "REAL NULL",
                ["GeocodeSource"] = "TEXT NULL",
                ["RouteStopOrder"] = "INTEGER NULL",
                ["LegDistanceKm"] = "REAL NULL",
                ["LegDurationMinutes"] = "INTEGER NULL"
            });
        }
        finally
        {
            if (shouldClose)
                connection.Close();
        }
    }

    private static void EnsureColumns(IDbConnection connection, string tableName, Dictionary<string, string> requiredColumns)
    {
        var existing = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        using (var pragmaCmd = connection.CreateCommand())
        {
            pragmaCmd.CommandText = $"PRAGMA table_info(\"{tableName}\");";
            using var reader = pragmaCmd.ExecuteReader();
            while (reader.Read())
            {
                existing.Add(reader.GetString(1));
            }
        }

        foreach (var (columnName, columnDef) in requiredColumns)
        {
            if (existing.Contains(columnName))
                continue;

            using var alterCmd = connection.CreateCommand();
            alterCmd.CommandText = $"ALTER TABLE \"{tableName}\" ADD COLUMN \"{columnName}\" {columnDef};";
            alterCmd.ExecuteNonQuery();
        }
    }
}
