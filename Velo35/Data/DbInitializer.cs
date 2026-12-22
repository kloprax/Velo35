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

        // Creates the full schema on fresh installs; no-op when velo35.db already exists
        context.Database.EnsureCreated();

        EnsureExtendedSchema(context);
        EnsureAllIzmirDistricts(context);
        EnsureSecureCourierFleet(context);
        CleanupExpiredPendingShipments(context);

        var isDevelopment = app.Environment.IsDevelopment();
        var config = app.Configuration;
        var adminEmail = (config["Seed:AdminEmail"] ?? "admin@velo35.com").Trim().ToLowerInvariant();
        var configuredAdminPassword = config["Seed:AdminPassword"];
        var hasher = new PasswordHasher<User>();

        if (!context.Users.Any())
        {
            var adminPassword = !string.IsNullOrWhiteSpace(configuredAdminPassword)
                ? configuredAdminPassword.Trim()
                : (isDevelopment ? "Admin123!" : null);

            if (!string.IsNullOrWhiteSpace(adminPassword))
            {
                var admin = new User
                {
                    FullName = "Sistem Yöneticisi",
                    Email = adminEmail,
                    Role = UserRole.Admin,
                    IsActive = true
                };
                admin.PasswordHash = hasher.HashPassword(admin, adminPassword);
                context.Users.Add(admin);
            }

            if (isDevelopment)
            {
                var staff = new User
                {
                    FullName = "Operasyon Personeli",
                    Email = "personel@velo35.com",
                    Role = UserRole.Staff,
                    IsActive = true
                };
                staff.PasswordHash = hasher.HashPassword(staff, "Personel123!");
                context.Users.Add(staff);
            }

            if (context.ChangeTracker.HasChanges())
                context.SaveChanges();
        }

        if (isDevelopment && !context.Users.Any(u => u.Email == "dagitici@velo35.com"))
        {
            var courier = new User
            {
                FullName = "Saha Dağıtıcısı",
                Email = "dagitici@velo35.com",
                Role = UserRole.Courier,
                IsActive = true
            };
            courier.PasswordHash = hasher.HashPassword(courier, "Dagitici123!");

            context.Users.Add(courier);
            context.SaveChanges();
        }
    }

    private static void EnsureExtendedSchema(VeloDbContext context)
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
                ["OptimizationProvider"] = "TEXT NULL",
                ["AtananDagiticiId"] = "INTEGER NULL"
            });

            EnsureColumns(connection, "Kargolar", new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
            {
                ["GeocodedLatitude"] = "REAL NULL",
                ["GeocodedLongitude"] = "REAL NULL",
                ["GeocodeSource"] = "TEXT NULL",
                ["RouteStopOrder"] = "INTEGER NULL",
                ["LegDistanceKm"] = "REAL NULL",
                ["LegDurationMinutes"] = "INTEGER NULL",
                ["SubmissionSource"] = "TEXT NULL",
                ["RequesterIp"] = "TEXT NULL",
                ["ApprovedAt"] = "TEXT NULL",
                ["ApprovedByUserId"] = "INTEGER NULL",
                ["AliciEposta"] = "TEXT NULL",
                ["PinEmailSentAt"] = "TEXT NULL",
                ["HataliPinDenemeSayisi"] = "INTEGER NOT NULL DEFAULT 0",
                ["PinKilitBitisTarihi"] = "TEXT NULL",
                ["AdrestenAlimMi"] = "INTEGER NOT NULL DEFAULT 0",
                ["CikisIlceId"] = "INTEGER NULL",
                ["AlimAdresi"] = "TEXT NULL",
                ["KapidanAlindiMi"] = "INTEGER NOT NULL DEFAULT 1",
                ["DagitimDenemeSayisi"] = "INTEGER NOT NULL DEFAULT 0",
                ["HavalimaniDevredildiMi"] = "INTEGER NOT NULL DEFAULT 0"
            });

            EnsureColumns(connection, "IletisimTalepleri", new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
            {
                ["AiTriageLabel"] = "TEXT NULL",
                ["AiTriageReason"] = "TEXT NULL",
                ["AiTriagedAt"] = "TEXT NULL"
            });
        }
        finally
        {
            if (shouldClose)
                connection.Close();
        }
    }

    private static void EnsureAllIzmirDistricts(VeloDbContext context)
    {
        var additionalDistricts = new[]
        {
            new District { Id = 20, Name = "Foça", City = "İzmir", Corridor = CorridorType.North, DistanceFromKonakKm = 69.0, Latitude = 38.6703, Longitude = 26.7564 },
            new District { Id = 21, Name = "Bergama", City = "İzmir", Corridor = CorridorType.North, DistanceFromKonakKm = 105.0, Latitude = 39.1214, Longitude = 27.1799 },
            new District { Id = 22, Name = "Dikili", City = "İzmir", Corridor = CorridorType.North, DistanceFromKonakKm = 119.0, Latitude = 39.0736, Longitude = 26.8897 },
            new District { Id = 23, Name = "Kınık", City = "İzmir", Corridor = CorridorType.North, DistanceFromKonakKm = 124.0, Latitude = 39.0867, Longitude = 27.3814 },
            new District { Id = 24, Name = "Bayındır", City = "İzmir", Corridor = CorridorType.East, DistanceFromKonakKm = 78.0, Latitude = 38.2186, Longitude = 27.6481 },
            new District { Id = 25, Name = "Ödemiş", City = "İzmir", Corridor = CorridorType.East, DistanceFromKonakKm = 113.0, Latitude = 38.2289, Longitude = 27.9711 },
            new District { Id = 26, Name = "Beydağ", City = "İzmir", Corridor = CorridorType.East, DistanceFromKonakKm = 140.0, Latitude = 38.0844, Longitude = 28.2094 },
            new District { Id = 27, Name = "Kiraz", City = "İzmir", Corridor = CorridorType.East, DistanceFromKonakKm = 142.0, Latitude = 38.2308, Longitude = 28.2044 },
            new District { Id = 28, Name = "Selçuk", City = "İzmir", Corridor = CorridorType.South, DistanceFromKonakKm = 75.0, Latitude = 37.9508, Longitude = 27.3686 },
            new District { Id = 29, Name = "Tire", City = "İzmir", Corridor = CorridorType.South, DistanceFromKonakKm = 84.0, Latitude = 38.0894, Longitude = 27.7347 },
            new District { Id = 30, Name = "Çeşme", City = "İzmir", Corridor = CorridorType.West, DistanceFromKonakKm = 85.0, Latitude = 38.3236, Longitude = 26.3028 },
            new District { Id = 31, Name = "Karaburun", City = "İzmir", Corridor = CorridorType.West, DistanceFromKonakKm = 102.0, Latitude = 38.6383, Longitude = 26.5128 }
        };

        var existingIds = context.Districts.Select(d => d.Id).ToHashSet();
        var missing = additionalDistricts.Where(d => !existingIds.Contains(d.Id)).ToList();
        if (missing.Count > 0)
        {
            context.Districts.AddRange(missing);
            context.SaveChanges();
        }
    }

    private static void EnsureSecureCourierFleet(VeloDbContext context)
    {
        var desiredPlates = new[] { "35 VLO 013", "35 VLO 014", "35 VLO 015", "35 VLO 016" };
        var existingPlates = context.Vehicles
            .Select(v => v.LicensePlate)
            .ToList()
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

        var missing = desiredPlates
            .Where(plate => !existingPlates.Contains(plate))
            .Select(plate => new Vehicle
            {
                LicensePlate = plate,
                MakeModel = "Ford Transit Courier",
                Type = VehicleType.SecureCourier,
                CapacityKg = 500,
                HasColdChain = false,
                IsAvailable = true
            })
            .ToList();

        if (missing.Count > 0)
        {
            context.Vehicles.AddRange(missing);
            context.SaveChanges();
        }
    }

    private static void CleanupExpiredPendingShipments(VeloDbContext context)
    {
        var cutoff = DateTime.UtcNow.AddHours(-48);
        var expired = context.Shipments
            .Include(s => s.Events)
            .Where(s =>
                (s.Status == ShipmentStatus.PendingApproval && s.CreatedAt < cutoff) ||
                (s.Status == ShipmentStatus.Cancelled &&
                 s.SubmissionSource == "ManualRejected" &&
                 (s.ApprovedAt ?? s.CreatedAt) < cutoff))
            .ToList();

        if (expired.Count == 0)
            return;

        foreach (var item in expired)
        {
            if (item.Events.Count > 0)
                context.ShipmentEvents.RemoveRange(item.Events);
        }

        context.Shipments.RemoveRange(expired);
        context.SaveChanges();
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
