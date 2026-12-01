using Microsoft.EntityFrameworkCore;
using Velo35.Models;

namespace Velo35.Data;

public class VeloDbContext : DbContext
{
    public VeloDbContext(DbContextOptions<VeloDbContext> options) : base(options)
    {
    }

    public DbSet<Kullanici> Kullanicilar => Set<Kullanici>();
    public DbSet<Ilce> Ilceler => Set<Ilce>();
    public DbSet<Arac> Araclar => Set<Arac>();
    public DbSet<DagitimRotasi> DagitimRotalari => Set<DagitimRotasi>();
    public DbSet<KargoEmri> Kargolar => Set<KargoEmri>();
    public DbSet<KargoHareketi> KargoHareketleri => Set<KargoHareketi>();
    public DbSet<IletisimTalebi> IletisimTalepleri => Set<IletisimTalebi>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);

        modelBuilder.Entity<KargoEmri>().HasIndex(k => k.TakipKodu).IsUnique();
        modelBuilder.Entity<Kullanici>().HasIndex(u => u.Eposta).IsUnique();
        modelBuilder.Entity<Arac>().HasIndex(a => a.Plaka).IsUnique();
        modelBuilder.Entity<DagitimRotasi>().HasIndex(r => r.SeferKodu).IsUnique();

        // 18 İzmir İlçesi + 19. Nokta: ADB Havalimanı Kargo Terminali
        modelBuilder.Entity<Ilce>().HasData(
            // Merkez
            new Ilce { Id = 1, Ad = "Konak", Sehir = "İzmir", Koridor = KoridorTipi.Merkez, KonakMesafeKm = 1.5, Enlem = 38.4192, Boylam = 27.1287 },

            // Kuzey Koridoru
            new Ilce { Id = 2, Ad = "Bayraklı", Sehir = "İzmir", Koridor = KoridorTipi.Kuzey, KonakMesafeKm = 7.4, Enlem = 38.4622, Boylam = 27.1669 },
            new Ilce { Id = 3, Ad = "Karşıyaka", Sehir = "İzmir", Koridor = KoridorTipi.Kuzey, KonakMesafeKm = 11.2, Enlem = 38.4561, Boylam = 27.1119 },
            new Ilce { Id = 4, Ad = "Çiğli", Sehir = "İzmir", Koridor = KoridorTipi.Kuzey, KonakMesafeKm = 18.5, Enlem = 38.4962, Boylam = 27.0616 },
            new Ilce { Id = 5, Ad = "Menemen", Sehir = "İzmir", Koridor = KoridorTipi.Kuzey, KonakMesafeKm = 32.0, Enlem = 38.6067, Boylam = 27.0706 },
            new Ilce { Id = 6, Ad = "Aliağa", Sehir = "İzmir", Koridor = KoridorTipi.Kuzey, KonakMesafeKm = 58.0, Enlem = 38.7994, Boylam = 26.9722 },

            // Doğu Koridoru
            new Ilce { Id = 7, Ad = "Buca", Sehir = "İzmir", Koridor = KoridorTipi.Dogu, KonakMesafeKm = 9.6, Enlem = 38.3887, Boylam = 27.1753 },
            new Ilce { Id = 8, Ad = "Bornova", Sehir = "İzmir", Koridor = KoridorTipi.Dogu, KonakMesafeKm = 10.8, Enlem = 38.4697, Boylam = 27.2138 },
            new Ilce { Id = 9, Ad = "Kemalpaşa", Sehir = "İzmir", Koridor = KoridorTipi.Dogu, KonakMesafeKm = 29.5, Enlem = 38.4264, Boylam = 27.4172 },

            // Güney Koridoru & Hava Kargo Aktarma
            new Ilce { Id = 10, Ad = "Karabağlar", Sehir = "İzmir", Koridor = KoridorTipi.Guney, KonakMesafeKm = 5.8, Enlem = 38.3746, Boylam = 27.1338 },
            new Ilce { Id = 11, Ad = "Gaziemir", Sehir = "İzmir", Koridor = KoridorTipi.Guney, KonakMesafeKm = 13.8, Enlem = 38.3228, Boylam = 27.1280 },
            new Ilce { Id = 12, Ad = "Menderes", Sehir = "İzmir", Koridor = KoridorTipi.Guney, KonakMesafeKm = 23.0, Enlem = 38.2547, Boylam = 27.1333 },
            new Ilce { Id = 13, Ad = "Torbalı", Sehir = "İzmir", Koridor = KoridorTipi.Guney, KonakMesafeKm = 46.0, Enlem = 38.1558, Boylam = 27.3622 },

            // Batı (Yarımada) Koridoru
            new Ilce { Id = 14, Ad = "Balçova", Sehir = "İzmir", Koridor = KoridorTipi.Bati, KonakMesafeKm = 9.2, Enlem = 38.3911, Boylam = 27.0439 },
            new Ilce { Id = 15, Ad = "Narlıdere", Sehir = "İzmir", Koridor = KoridorTipi.Bati, KonakMesafeKm = 14.5, Enlem = 38.3964, Boylam = 26.9964 },
            new Ilce { Id = 16, Ad = "Güzelbahçe", Sehir = "İzmir", Koridor = KoridorTipi.Bati, KonakMesafeKm = 24.5, Enlem = 38.3711, Boylam = 26.8906 },
            new Ilce { Id = 17, Ad = "Urla", Sehir = "İzmir", Koridor = KoridorTipi.Bati, KonakMesafeKm = 38.5, Enlem = 38.3229, Boylam = 26.7640 },
            new Ilce { Id = 18, Ad = "Seferihisar", Sehir = "İzmir", Koridor = KoridorTipi.Bati, KonakMesafeKm = 47.0, Enlem = 38.1969, Boylam = 26.8389 },

            // Hava Kargo Aktarma Merkezi
            new Ilce { Id = 19, Ad = "ADB Havalimanı Kargo Terminali", Sehir = "İzmir", Koridor = KoridorTipi.Guney, KonakMesafeKm = 18.2, Enlem = 38.2924, Boylam = 27.1570 }
        );

        // 12 Araçlık Velo35 Filosu (35 VLO 001 - 012)
        modelBuilder.Entity<Arac>().HasData(
            new Arac { Id = 1, Plaka = "35 VLO 001", MarkaModel = "Honda PCX 125", Tip = AracTipi.Motokurye, KapasiteKg = 25, SogukZincirVarMi = false, MusaitMi = true },
            new Arac { Id = 2, Plaka = "35 VLO 002", MarkaModel = "Honda PCX 125", Tip = AracTipi.Motokurye, KapasiteKg = 25, SogukZincirVarMi = false, MusaitMi = true },
            new Arac { Id = 3, Plaka = "35 VLO 003", MarkaModel = "Yamaha NMAX 155", Tip = AracTipi.Motokurye, KapasiteKg = 25, SogukZincirVarMi = false, MusaitMi = true },

            new Arac { Id = 4, Plaka = "35 VLO 004", MarkaModel = "Ford Transit Custom", Tip = AracTipi.Panelvan, KapasiteKg = 800, SogukZincirVarMi = false, MusaitMi = true },
            new Arac { Id = 5, Plaka = "35 VLO 005", MarkaModel = "Ford Transit Custom", Tip = AracTipi.Panelvan, KapasiteKg = 800, SogukZincirVarMi = false, MusaitMi = true },
            new Arac { Id = 6, Plaka = "35 VLO 006", MarkaModel = "Fiat Ducato Maxi", Tip = AracTipi.Panelvan, KapasiteKg = 1200, SogukZincirVarMi = false, MusaitMi = true },
            new Arac { Id = 7, Plaka = "35 VLO 007", MarkaModel = "Mercedes-Benz Sprinter", Tip = AracTipi.Panelvan, KapasiteKg = 1200, SogukZincirVarMi = false, MusaitMi = true },

            new Arac { Id = 8, Plaka = "35 VLO 008", MarkaModel = "Iveco Daily", Tip = AracTipi.Kamyonet, KapasiteKg = 2500, SogukZincirVarMi = false, MusaitMi = true },
            new Arac { Id = 9, Plaka = "35 VLO 009", MarkaModel = "Isuzu NPR", Tip = AracTipi.Kamyonet, KapasiteKg = 3000, SogukZincirVarMi = false, MusaitMi = true },
            new Arac { Id = 10, Plaka = "35 VLO 010", MarkaModel = "Mitsubishi Fuso Canter", Tip = AracTipi.Kamyonet, KapasiteKg = 3500, SogukZincirVarMi = false, MusaitMi = true },

            new Arac { Id = 11, Plaka = "35 VLO 011", MarkaModel = "Mercedes-Benz Sprinter Frigo", Tip = AracTipi.Frigorifik, KapasiteKg = 600, SogukZincirVarMi = true, MusaitMi = true },
            new Arac { Id = 12, Plaka = "35 VLO 012", MarkaModel = "Ford Transit Frigo", Tip = AracTipi.Frigorifik, KapasiteKg = 600, SogukZincirVarMi = true, MusaitMi = true }
        );
    }
}