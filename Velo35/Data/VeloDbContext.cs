using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;
using Velo35.Models;

namespace Velo35.Data;

public class VeloDbContext : DbContext
{
    public VeloDbContext(DbContextOptions<VeloDbContext> options) : base(options)
    {
    }

    public DbSet<User> Users => Set<User>();
    public DbSet<District> Districts => Set<District>();
    public DbSet<Vehicle> Vehicles => Set<Vehicle>();
    public DbSet<DeliveryRoute> DeliveryRoutes => Set<DeliveryRoute>();
    public DbSet<ShipmentOrder> Shipments => Set<ShipmentOrder>();
    public DbSet<ShipmentEvent> ShipmentEvents => Set<ShipmentEvent>();
    public DbSet<ContactRequest> ContactRequests => Set<ContactRequest>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);

        modelBuilder.Entity<User>(entity =>
        {
            entity.ToTable("Kullanicilar");
            entity.HasKey(u => u.Id).HasName("PK_Kullanicilar");
            entity.Property(u => u.Id).HasColumnName("Id");
            entity.Property(u => u.FullName).HasColumnName("AdSoyad");
            entity.Property(u => u.Email).HasColumnName("Eposta");
            entity.Property(u => u.PasswordHash).HasColumnName("SifreHash");
            entity.Property(u => u.Role).HasColumnName("Rol");
            entity.Property(u => u.IsActive).HasColumnName("AktifMi");
            entity.Property(u => u.CreatedAt).HasColumnName("OlusturmaTarihi");
            entity.HasIndex(u => u.Email).IsUnique().HasDatabaseName("IX_Kullanicilar_Eposta");
        });

        modelBuilder.Entity<District>(entity =>
        {
            entity.ToTable("Ilceler");
            entity.HasKey(d => d.Id).HasName("PK_Ilceler");
            entity.Property(d => d.Id).HasColumnName("Id");
            entity.Property(d => d.Name).HasColumnName("Ad");
            entity.Property(d => d.City).HasColumnName("Sehir");
            entity.Property(d => d.Corridor).HasColumnName("Koridor");
            entity.Property(d => d.DistanceFromKonakKm).HasColumnName("KonakMesafeKm");
            entity.Property(d => d.Latitude).HasColumnName("Enlem");
            entity.Property(d => d.Longitude).HasColumnName("Boylam");

            // All 30 İzmir districts + ADB Airport Cargo Terminal (31 service points)
            entity.HasData(
                // Central
                new District { Id = 1, Name = "Konak", City = "İzmir", Corridor = CorridorType.Central, DistanceFromKonakKm = 1.5, Latitude = 38.4192, Longitude = 27.1287 },

                // North Corridor
                new District { Id = 2, Name = "Bayraklı", City = "İzmir", Corridor = CorridorType.North, DistanceFromKonakKm = 7.4, Latitude = 38.4622, Longitude = 27.1669 },
                new District { Id = 3, Name = "Karşıyaka", City = "İzmir", Corridor = CorridorType.North, DistanceFromKonakKm = 11.2, Latitude = 38.4561, Longitude = 27.1119 },
                new District { Id = 4, Name = "Çiğli", City = "İzmir", Corridor = CorridorType.North, DistanceFromKonakKm = 18.5, Latitude = 38.4962, Longitude = 27.0616 },
                new District { Id = 5, Name = "Menemen", City = "İzmir", Corridor = CorridorType.North, DistanceFromKonakKm = 32.0, Latitude = 38.6067, Longitude = 27.0706 },
                new District { Id = 6, Name = "Aliağa", City = "İzmir", Corridor = CorridorType.North, DistanceFromKonakKm = 58.0, Latitude = 38.7994, Longitude = 26.9722 },
                new District { Id = 20, Name = "Foça", City = "İzmir", Corridor = CorridorType.North, DistanceFromKonakKm = 69.0, Latitude = 38.6703, Longitude = 26.7564 },
                new District { Id = 21, Name = "Bergama", City = "İzmir", Corridor = CorridorType.North, DistanceFromKonakKm = 105.0, Latitude = 39.1214, Longitude = 27.1799 },
                new District { Id = 22, Name = "Dikili", City = "İzmir", Corridor = CorridorType.North, DistanceFromKonakKm = 119.0, Latitude = 39.0736, Longitude = 26.8897 },
                new District { Id = 23, Name = "Kınık", City = "İzmir", Corridor = CorridorType.North, DistanceFromKonakKm = 124.0, Latitude = 39.0867, Longitude = 27.3814 },

                // East Corridor
                new District { Id = 7, Name = "Buca", City = "İzmir", Corridor = CorridorType.East, DistanceFromKonakKm = 9.6, Latitude = 38.3887, Longitude = 27.1753 },
                new District { Id = 8, Name = "Bornova", City = "İzmir", Corridor = CorridorType.East, DistanceFromKonakKm = 10.8, Latitude = 38.4697, Longitude = 27.2138 },
                new District { Id = 9, Name = "Kemalpaşa", City = "İzmir", Corridor = CorridorType.East, DistanceFromKonakKm = 29.5, Latitude = 38.4264, Longitude = 27.4172 },
                new District { Id = 24, Name = "Bayındır", City = "İzmir", Corridor = CorridorType.East, DistanceFromKonakKm = 78.0, Latitude = 38.2186, Longitude = 27.6481 },
                new District { Id = 25, Name = "Ödemiş", City = "İzmir", Corridor = CorridorType.East, DistanceFromKonakKm = 113.0, Latitude = 38.2289, Longitude = 27.9711 },
                new District { Id = 26, Name = "Beydağ", City = "İzmir", Corridor = CorridorType.East, DistanceFromKonakKm = 140.0, Latitude = 38.0844, Longitude = 28.2094 },
                new District { Id = 27, Name = "Kiraz", City = "İzmir", Corridor = CorridorType.East, DistanceFromKonakKm = 142.0, Latitude = 38.2308, Longitude = 28.2044 },

                // South Corridor & Air Cargo Transfer
                new District { Id = 10, Name = "Karabağlar", City = "İzmir", Corridor = CorridorType.South, DistanceFromKonakKm = 5.8, Latitude = 38.3746, Longitude = 27.1338 },
                new District { Id = 11, Name = "Gaziemir", City = "İzmir", Corridor = CorridorType.South, DistanceFromKonakKm = 13.8, Latitude = 38.3228, Longitude = 27.1280 },
                new District { Id = 12, Name = "Menderes", City = "İzmir", Corridor = CorridorType.South, DistanceFromKonakKm = 23.0, Latitude = 38.2547, Longitude = 27.1333 },
                new District { Id = 13, Name = "Torbalı", City = "İzmir", Corridor = CorridorType.South, DistanceFromKonakKm = 46.0, Latitude = 38.1558, Longitude = 27.3622 },
                new District { Id = 28, Name = "Selçuk", City = "İzmir", Corridor = CorridorType.South, DistanceFromKonakKm = 75.0, Latitude = 37.9508, Longitude = 27.3686 },
                new District { Id = 29, Name = "Tire", City = "İzmir", Corridor = CorridorType.South, DistanceFromKonakKm = 84.0, Latitude = 38.0894, Longitude = 27.7347 },

                // West (Peninsula) Corridor
                new District { Id = 14, Name = "Balçova", City = "İzmir", Corridor = CorridorType.West, DistanceFromKonakKm = 9.2, Latitude = 38.3911, Longitude = 27.0439 },
                new District { Id = 15, Name = "Narlıdere", City = "İzmir", Corridor = CorridorType.West, DistanceFromKonakKm = 14.5, Latitude = 38.3964, Longitude = 26.9964 },
                new District { Id = 16, Name = "Güzelbahçe", City = "İzmir", Corridor = CorridorType.West, DistanceFromKonakKm = 24.5, Latitude = 38.3711, Longitude = 26.8906 },
                new District { Id = 17, Name = "Urla", City = "İzmir", Corridor = CorridorType.West, DistanceFromKonakKm = 38.5, Latitude = 38.3229, Longitude = 26.7640 },
                new District { Id = 18, Name = "Seferihisar", City = "İzmir", Corridor = CorridorType.West, DistanceFromKonakKm = 47.0, Latitude = 38.1969, Longitude = 26.8389 },
                new District { Id = 30, Name = "Çeşme", City = "İzmir", Corridor = CorridorType.West, DistanceFromKonakKm = 85.0, Latitude = 38.3236, Longitude = 26.3028 },
                new District { Id = 31, Name = "Karaburun", City = "İzmir", Corridor = CorridorType.West, DistanceFromKonakKm = 102.0, Latitude = 38.6383, Longitude = 26.5128 },

                // Air Cargo Transfer Hub
                new District { Id = 19, Name = "ADB Havalimanı Kargo Terminali", City = "İzmir", Corridor = CorridorType.South, DistanceFromKonakKm = 18.2, Latitude = 38.2924, Longitude = 27.1570 }
            );
        });

        modelBuilder.Entity<Vehicle>(entity =>
        {
            entity.ToTable("Araclar");
            entity.HasKey(v => v.Id).HasName("PK_Araclar");
            entity.Property(v => v.Id).HasColumnName("Id");
            entity.Property(v => v.LicensePlate).HasColumnName("Plaka");
            entity.Property(v => v.MakeModel).HasColumnName("MarkaModel");
            entity.Property(v => v.Type).HasColumnName("Tip");
            entity.Property(v => v.CapacityKg).HasColumnName("KapasiteKg");
            entity.Property(v => v.HasColdChain).HasColumnName("SogukZincirVarMi");
            entity.Property(v => v.IsAvailable).HasColumnName("MusaitMi");
            entity.HasIndex(v => v.LicensePlate).IsUnique().HasDatabaseName("IX_Araclar_Plaka");

            // 16-vehicle Velo35 fleet (35 VLO 001 - 016)
            entity.HasData(
                new Vehicle { Id = 1, LicensePlate = "35 VLO 001", MakeModel = "Honda PCX 125", Type = VehicleType.Motorcycle, CapacityKg = 25, HasColdChain = false, IsAvailable = true },
                new Vehicle { Id = 2, LicensePlate = "35 VLO 002", MakeModel = "Honda PCX 125", Type = VehicleType.Motorcycle, CapacityKg = 25, HasColdChain = false, IsAvailable = true },
                new Vehicle { Id = 3, LicensePlate = "35 VLO 003", MakeModel = "Yamaha NMAX 155", Type = VehicleType.Motorcycle, CapacityKg = 25, HasColdChain = false, IsAvailable = true },

                new Vehicle { Id = 4, LicensePlate = "35 VLO 004", MakeModel = "Ford Transit Custom", Type = VehicleType.Van, CapacityKg = 800, HasColdChain = false, IsAvailable = true },
                new Vehicle { Id = 5, LicensePlate = "35 VLO 005", MakeModel = "Ford Transit Custom", Type = VehicleType.Van, CapacityKg = 800, HasColdChain = false, IsAvailable = true },
                new Vehicle { Id = 6, LicensePlate = "35 VLO 006", MakeModel = "Fiat Ducato Maxi", Type = VehicleType.Van, CapacityKg = 1200, HasColdChain = false, IsAvailable = true },
                new Vehicle { Id = 7, LicensePlate = "35 VLO 007", MakeModel = "Mercedes-Benz Sprinter", Type = VehicleType.Van, CapacityKg = 1200, HasColdChain = false, IsAvailable = true },

                new Vehicle { Id = 8, LicensePlate = "35 VLO 008", MakeModel = "Iveco Daily", Type = VehicleType.Truck, CapacityKg = 2500, HasColdChain = false, IsAvailable = true },
                new Vehicle { Id = 9, LicensePlate = "35 VLO 009", MakeModel = "Isuzu NPR", Type = VehicleType.Truck, CapacityKg = 3000, HasColdChain = false, IsAvailable = true },
                new Vehicle { Id = 10, LicensePlate = "35 VLO 010", MakeModel = "Mitsubishi Fuso Canter", Type = VehicleType.Truck, CapacityKg = 3500, HasColdChain = false, IsAvailable = true },

                new Vehicle { Id = 11, LicensePlate = "35 VLO 011", MakeModel = "Mercedes-Benz Sprinter Frigo", Type = VehicleType.Refrigerated, CapacityKg = 600, HasColdChain = true, IsAvailable = true },
                new Vehicle { Id = 12, LicensePlate = "35 VLO 012", MakeModel = "Ford Transit Frigo", Type = VehicleType.Refrigerated, CapacityKg = 600, HasColdChain = true, IsAvailable = true },

                new Vehicle { Id = 13, LicensePlate = "35 VLO 013", MakeModel = "Ford Transit Courier", Type = VehicleType.SecureCourier, CapacityKg = 500, HasColdChain = false, IsAvailable = true },
                new Vehicle { Id = 14, LicensePlate = "35 VLO 014", MakeModel = "Ford Transit Courier", Type = VehicleType.SecureCourier, CapacityKg = 500, HasColdChain = false, IsAvailable = true },
                new Vehicle { Id = 15, LicensePlate = "35 VLO 015", MakeModel = "Ford Transit Courier", Type = VehicleType.SecureCourier, CapacityKg = 500, HasColdChain = false, IsAvailable = true },
                new Vehicle { Id = 16, LicensePlate = "35 VLO 016", MakeModel = "Ford Transit Courier", Type = VehicleType.SecureCourier, CapacityKg = 500, HasColdChain = false, IsAvailable = true }
            );
        });

        modelBuilder.Entity<DeliveryRoute>(entity =>
        {
            entity.ToTable("DagitimRotalari");
            entity.HasKey(r => r.Id).HasName("PK_DagitimRotalari");
            entity.Property(r => r.Id).HasColumnName("Id");
            entity.Property(r => r.DispatchCode).HasColumnName("SeferKodu");
            entity.Property(r => r.Corridor).HasColumnName("Koridor");
            entity.Property(r => r.TotalDistanceKm).HasColumnName("ToplamMesafeKm");
            entity.Property(r => r.EstimatedDurationMinutes).HasColumnName("TahminiSureDakika");
            entity.Property(r => r.IsCompleted).HasColumnName("TamamlandiMi");
            entity.Property(r => r.CreatedAt).HasColumnName("OlusturmaTarihi");
            entity.Property(r => r.RouteGeometryJson).HasColumnName("RouteGeometryJson");
            entity.Property(r => r.AiDispatchBrief).HasColumnName("AiDispatchBrief");
            entity.Property(r => r.OptimizationProvider).HasColumnName("OptimizationProvider");
            entity.Property(r => r.VehicleId).HasColumnName("AracId");
            entity.Property(r => r.CreatedByUserId).HasColumnName("OlusturanKullaniciId");
            entity.Property(r => r.AssignedCourierId).HasColumnName("AtananDagiticiId");

            entity.HasIndex(r => r.DispatchCode).IsUnique().HasDatabaseName("IX_DagitimRotalari_SeferKodu");
            entity.HasIndex(r => r.VehicleId).HasDatabaseName("IX_DagitimRotalari_AracId");
            entity.HasIndex(r => r.CreatedByUserId).HasDatabaseName("IX_DagitimRotalari_OlusturanKullaniciId");
            entity.HasIndex(r => r.AssignedCourierId).HasDatabaseName("IX_DagitimRotalari_AtananDagiticiId");

            entity.HasOne(r => r.Vehicle)
                .WithMany()
                .HasForeignKey(r => r.VehicleId)
                .HasConstraintName("FK_DagitimRotalari_Araclar_AracId");

            entity.HasOne(r => r.CreatedByUser)
                .WithMany()
                .HasForeignKey(r => r.CreatedByUserId)
                .HasConstraintName("FK_DagitimRotalari_Kullanicilar_OlusturanKullaniciId");

            entity.HasOne(r => r.AssignedCourier)
                .WithMany()
                .HasForeignKey(r => r.AssignedCourierId)
                .OnDelete(DeleteBehavior.SetNull)
                .HasConstraintName("FK_DagitimRotalari_Kullanicilar_AtananDagiticiId");
        });

        modelBuilder.Entity<ShipmentOrder>(entity =>
        {
            entity.ToTable("Kargolar");
            entity.HasKey(s => s.Id).HasName("PK_Kargolar");
            entity.Property(s => s.Id).HasColumnName("Id");
            entity.Property(s => s.TrackingCode).HasColumnName("TakipKodu");
            entity.Property(s => s.DeliveryPin).HasColumnName("TeslimatPin");
            entity.Property(s => s.SenderName).HasColumnName("GondericiAd");
            entity.Property(s => s.SenderPhone).HasColumnName("GondericiTelefon");
            entity.Property(s => s.RecipientName).HasColumnName("AliciAd");
            entity.Property(s => s.RecipientPhone).HasColumnName("AliciTelefon");
            entity.Property(s => s.RecipientEmail).HasColumnName("AliciEposta");
            entity.Property(s => s.PinEmailSentAt).HasColumnName("PinEmailSentAt");
            entity.Property(s => s.FailedPinAttempts).HasColumnName("HataliPinDenemeSayisi").HasDefaultValue(0);
            entity.Property(s => s.PinLockedUntilUtc).HasColumnName("PinKilitBitisTarihi");
            entity.Property(s => s.StreetAddress).HasColumnName("AcikAdres");
            entity.Property(s => s.ContentDescription).HasColumnName("IcerikAciklamasi");
            entity.Property(s => s.PackageType).HasColumnName("PaketTipi");
            entity.Property(s => s.WeightKg).HasColumnName("AgirlikKg");
            entity.Property(s => s.VolumetricWeight).HasColumnName("Desi");
            entity.Property(s => s.IsFragile).HasColumnName("KirilacakMi");
            entity.Property(s => s.IsExpress).HasColumnName("EkspresMi");
            entity.Property(s => s.IsColdChain).HasColumnName("SogukZincirMi");
            entity.Property(s => s.AirCargoDestinationCode).HasColumnName("HavaKargoVarisKodu");
            entity.Property(s => s.IsDoorPickup).HasColumnName("AdrestenAlimMi").HasDefaultValue(false);
            entity.Property(s => s.OriginDistrictId).HasColumnName("CikisIlceId");
            entity.Property(s => s.PickupAddress).HasColumnName("AlimAdresi");
            entity.Property(s => s.IsPickedUp).HasColumnName("KapidanAlindiMi").HasDefaultValue(true);
            entity.Property(s => s.DeliveryAttemptCount).HasColumnName("DagitimDenemeSayisi").HasDefaultValue(0);
            entity.Property(s => s.IsAirportHandedOver).HasColumnName("HavalimaniDevredildiMi").HasDefaultValue(false);
            entity.Property(s => s.Fee).HasColumnName("Ucret");
            entity.Property(s => s.Status).HasColumnName("Durum");
            entity.Property(s => s.CreatedAt).HasColumnName("OlusturmaTarihi");
            entity.Property(s => s.EstimatedDeliveryAt).HasColumnName("TahminiTeslimatTarihi");
            entity.Property(s => s.RawAiInput).HasColumnName("HamAiMetni");
            entity.Property(s => s.AiCustomerWarning).HasColumnName("AiMusteriUyarisi");
            entity.Property(s => s.AiOperationNote).HasColumnName("AiOperasyonNotu");
            entity.Property(s => s.SubmissionSource).HasColumnName("SubmissionSource");
            entity.Property(s => s.RequesterIp).HasColumnName("RequesterIp");
            entity.Property(s => s.ApprovedAt).HasColumnName("ApprovedAt");
            entity.Property(s => s.ApprovedByUserId).HasColumnName("ApprovedByUserId");
            entity.Property(s => s.GeocodedLatitude).HasColumnName("GeocodedLatitude");
            entity.Property(s => s.GeocodedLongitude).HasColumnName("GeocodedLongitude");
            entity.Property(s => s.GeocodeSource).HasColumnName("GeocodeSource");
            entity.Property(s => s.RouteStopOrder).HasColumnName("RouteStopOrder");
            entity.Property(s => s.LegDistanceKm).HasColumnName("LegDistanceKm");
            entity.Property(s => s.LegDurationMinutes).HasColumnName("LegDurationMinutes");
            entity.Property(s => s.DistrictId).HasColumnName("IlceId");
            entity.Property(s => s.DeliveryRouteId).HasColumnName("DagitimRotasiId");

            entity.HasIndex(s => s.TrackingCode).IsUnique().HasDatabaseName("IX_Kargolar_TakipKodu");
            entity.HasIndex(s => s.DistrictId).HasDatabaseName("IX_Kargolar_IlceId");
            entity.HasIndex(s => s.DeliveryRouteId).HasDatabaseName("IX_Kargolar_DagitimRotasiId");

            entity.HasOne(s => s.District)
                .WithMany()
                .HasForeignKey(s => s.DistrictId)
                .HasConstraintName("FK_Kargolar_Ilceler_IlceId");

            entity.HasOne(s => s.OriginDistrict)
                .WithMany()
                .HasForeignKey(s => s.OriginDistrictId)
                .OnDelete(DeleteBehavior.NoAction)
                .HasConstraintName("FK_Kargolar_Ilceler_CikisIlceId");

            entity.HasOne(s => s.DeliveryRoute)
                .WithMany(r => r.Shipments)
                .HasForeignKey(s => s.DeliveryRouteId)
                .HasConstraintName("FK_Kargolar_DagitimRotalari_DagitimRotasiId");
        });

        modelBuilder.Entity<ShipmentEvent>(entity =>
        {
            entity.ToTable("KargoHareketleri");
            entity.HasKey(e => e.Id).HasName("PK_KargoHareketleri");
            entity.Property(e => e.Id).HasColumnName("Id");
            entity.Property(e => e.Status).HasColumnName("Durum");
            entity.Property(e => e.Description).HasColumnName("Aciklama");
            entity.Property(e => e.Timestamp).HasColumnName("ZamanDamgasi");
            entity.Property(e => e.ShipmentOrderId).HasColumnName("KargoEmriId");
            entity.Property(e => e.PerformedByUserId).HasColumnName("IslemYapanKullaniciId");

            entity.HasIndex(e => e.ShipmentOrderId).HasDatabaseName("IX_KargoHareketleri_KargoEmriId");
            entity.HasIndex(e => e.PerformedByUserId).HasDatabaseName("IX_KargoHareketleri_IslemYapanKullaniciId");

            entity.HasOne(e => e.ShipmentOrder)
                .WithMany(s => s.Events)
                .HasForeignKey(e => e.ShipmentOrderId)
                .HasConstraintName("FK_KargoHareketleri_Kargolar_KargoEmriId");

            entity.HasOne(e => e.PerformedByUser)
                .WithMany()
                .HasForeignKey(e => e.PerformedByUserId)
                .HasConstraintName("FK_KargoHareketleri_Kullanicilar_IslemYapanKullaniciId");
        });

        modelBuilder.Entity<ContactRequest>(entity =>
        {
            entity.ToTable("IletisimTalepleri");
            entity.HasKey(c => c.Id).HasName("PK_IletisimTalepleri");
            entity.Property(c => c.Id).HasColumnName("Id");
            entity.Property(c => c.FullNameOrCompany).HasColumnName("AdSoyadFirma");
            entity.Property(c => c.Email).HasColumnName("Eposta");
            entity.Property(c => c.Message).HasColumnName("Mesaj");
            entity.Property(c => c.IsRead).HasColumnName("OkunduMu");
            entity.Property(c => c.CreatedAt).HasColumnName("OlusturmaTarihi");
            entity.Property(c => c.AiTriageLabel).HasColumnName("AiTriageLabel");
            entity.Property(c => c.AiTriageReason).HasColumnName("AiTriageReason");
            entity.Property(c => c.AiTriagedAt).HasColumnName("AiTriagedAt");
        });

        // SQLite tarihleri timezone bilgisi olmadan sakladığı için okurken UTC Kind ata
        var utcDateTimeConverter = new ValueConverter<DateTime, DateTime>(
            v => v.Kind == DateTimeKind.Utc ? v : v.ToUniversalTime(),
            v => DateTime.SpecifyKind(v, DateTimeKind.Utc));

        var nullableUtcDateTimeConverter = new ValueConverter<DateTime?, DateTime?>(
            v => v.HasValue ? (v.Value.Kind == DateTimeKind.Utc ? v.Value : v.Value.ToUniversalTime()) : v,
            v => v.HasValue ? DateTime.SpecifyKind(v.Value, DateTimeKind.Utc) : v);

        foreach (var entityType in modelBuilder.Model.GetEntityTypes())
        {
            foreach (var property in entityType.GetProperties())
            {
                if (property.ClrType == typeof(DateTime))
                    property.SetValueConverter(utcDateTimeConverter);
                else if (property.ClrType == typeof(DateTime?))
                    property.SetValueConverter(nullableUtcDateTimeConverter);
            }
        }
    }
}
