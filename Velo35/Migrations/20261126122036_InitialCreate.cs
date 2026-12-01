using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

#pragma warning disable CA1814 // Prefer jagged arrays over multidimensional

namespace Velo35.Migrations
{
    /// <inheritdoc />
    public partial class InitialCreate : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "Araclar",
                columns: table => new
                {
                    Id = table.Column<int>(type: "INTEGER", nullable: false)
                        .Annotation("Sqlite:Autoincrement", true),
                    Plaka = table.Column<string>(type: "TEXT", nullable: false),
                    MarkaModel = table.Column<string>(type: "TEXT", nullable: false),
                    Tip = table.Column<int>(type: "INTEGER", nullable: false),
                    KapasiteKg = table.Column<double>(type: "REAL", nullable: false),
                    SogukZincirVarMi = table.Column<bool>(type: "INTEGER", nullable: false),
                    MusaitMi = table.Column<bool>(type: "INTEGER", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_Araclar", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "Ilceler",
                columns: table => new
                {
                    Id = table.Column<int>(type: "INTEGER", nullable: false)
                        .Annotation("Sqlite:Autoincrement", true),
                    Ad = table.Column<string>(type: "TEXT", nullable: false),
                    Sehir = table.Column<string>(type: "TEXT", nullable: false),
                    Koridor = table.Column<int>(type: "INTEGER", nullable: false),
                    KonakMesafeKm = table.Column<double>(type: "REAL", nullable: false),
                    Enlem = table.Column<double>(type: "REAL", nullable: false),
                    Boylam = table.Column<double>(type: "REAL", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_Ilceler", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "IletisimTalepleri",
                columns: table => new
                {
                    Id = table.Column<int>(type: "INTEGER", nullable: false)
                        .Annotation("Sqlite:Autoincrement", true),
                    AdSoyadFirma = table.Column<string>(type: "TEXT", nullable: false),
                    Eposta = table.Column<string>(type: "TEXT", nullable: false),
                    Mesaj = table.Column<string>(type: "TEXT", nullable: false),
                    OkunduMu = table.Column<bool>(type: "INTEGER", nullable: false),
                    OlusturmaTarihi = table.Column<DateTime>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_IletisimTalepleri", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "Kullanicilar",
                columns: table => new
                {
                    Id = table.Column<int>(type: "INTEGER", nullable: false)
                        .Annotation("Sqlite:Autoincrement", true),
                    AdSoyad = table.Column<string>(type: "TEXT", nullable: false),
                    Eposta = table.Column<string>(type: "TEXT", nullable: false),
                    SifreHash = table.Column<string>(type: "TEXT", nullable: false),
                    Rol = table.Column<int>(type: "INTEGER", nullable: false),
                    AktifMi = table.Column<bool>(type: "INTEGER", nullable: false),
                    OlusturmaTarihi = table.Column<DateTime>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_Kullanicilar", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "DagitimRotalari",
                columns: table => new
                {
                    Id = table.Column<int>(type: "INTEGER", nullable: false)
                        .Annotation("Sqlite:Autoincrement", true),
                    SeferKodu = table.Column<string>(type: "TEXT", nullable: false),
                    Koridor = table.Column<int>(type: "INTEGER", nullable: false),
                    ToplamMesafeKm = table.Column<double>(type: "REAL", nullable: false),
                    TahminiSureDakika = table.Column<int>(type: "INTEGER", nullable: false),
                    TamamlandiMi = table.Column<bool>(type: "INTEGER", nullable: false),
                    OlusturmaTarihi = table.Column<DateTime>(type: "TEXT", nullable: false),
                    AracId = table.Column<int>(type: "INTEGER", nullable: false),
                    OlusturanKullaniciId = table.Column<int>(type: "INTEGER", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_DagitimRotalari", x => x.Id);
                    table.ForeignKey(
                        name: "FK_DagitimRotalari_Araclar_AracId",
                        column: x => x.AracId,
                        principalTable: "Araclar",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_DagitimRotalari_Kullanicilar_OlusturanKullaniciId",
                        column: x => x.OlusturanKullaniciId,
                        principalTable: "Kullanicilar",
                        principalColumn: "Id");
                });

            migrationBuilder.CreateTable(
                name: "Kargolar",
                columns: table => new
                {
                    Id = table.Column<int>(type: "INTEGER", nullable: false)
                        .Annotation("Sqlite:Autoincrement", true),
                    TakipKodu = table.Column<string>(type: "TEXT", nullable: false),
                    TeslimatPin = table.Column<string>(type: "TEXT", nullable: false),
                    GondericiAd = table.Column<string>(type: "TEXT", nullable: false),
                    GondericiTelefon = table.Column<string>(type: "TEXT", nullable: true),
                    AliciAd = table.Column<string>(type: "TEXT", nullable: false),
                    AliciTelefon = table.Column<string>(type: "TEXT", nullable: true),
                    AcikAdres = table.Column<string>(type: "TEXT", nullable: false),
                    IcerikAciklamasi = table.Column<string>(type: "TEXT", nullable: false),
                    PaketTipi = table.Column<int>(type: "INTEGER", nullable: false),
                    AgirlikKg = table.Column<double>(type: "REAL", nullable: false),
                    Desi = table.Column<double>(type: "REAL", nullable: false),
                    KirilacakMi = table.Column<bool>(type: "INTEGER", nullable: false),
                    EkspresMi = table.Column<bool>(type: "INTEGER", nullable: false),
                    SogukZincirMi = table.Column<bool>(type: "INTEGER", nullable: false),
                    HavaKargoVarisKodu = table.Column<string>(type: "TEXT", nullable: true),
                    Ucret = table.Column<decimal>(type: "TEXT", nullable: false),
                    Durum = table.Column<int>(type: "INTEGER", nullable: false),
                    OlusturmaTarihi = table.Column<DateTime>(type: "TEXT", nullable: false),
                    TahminiTeslimatTarihi = table.Column<DateTime>(type: "TEXT", nullable: true),
                    HamAiMetni = table.Column<string>(type: "TEXT", nullable: true),
                    AiMusteriUyarisi = table.Column<string>(type: "TEXT", nullable: true),
                    AiOperasyonNotu = table.Column<string>(type: "TEXT", nullable: true),
                    IlceId = table.Column<int>(type: "INTEGER", nullable: false),
                    DagitimRotasiId = table.Column<int>(type: "INTEGER", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_Kargolar", x => x.Id);
                    table.ForeignKey(
                        name: "FK_Kargolar_DagitimRotalari_DagitimRotasiId",
                        column: x => x.DagitimRotasiId,
                        principalTable: "DagitimRotalari",
                        principalColumn: "Id");
                    table.ForeignKey(
                        name: "FK_Kargolar_Ilceler_IlceId",
                        column: x => x.IlceId,
                        principalTable: "Ilceler",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "KargoHareketleri",
                columns: table => new
                {
                    Id = table.Column<int>(type: "INTEGER", nullable: false)
                        .Annotation("Sqlite:Autoincrement", true),
                    Durum = table.Column<int>(type: "INTEGER", nullable: false),
                    Aciklama = table.Column<string>(type: "TEXT", nullable: false),
                    ZamanDamgasi = table.Column<DateTime>(type: "TEXT", nullable: false),
                    KargoEmriId = table.Column<int>(type: "INTEGER", nullable: false),
                    IslemYapanKullaniciId = table.Column<int>(type: "INTEGER", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_KargoHareketleri", x => x.Id);
                    table.ForeignKey(
                        name: "FK_KargoHareketleri_Kargolar_KargoEmriId",
                        column: x => x.KargoEmriId,
                        principalTable: "Kargolar",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_KargoHareketleri_Kullanicilar_IslemYapanKullaniciId",
                        column: x => x.IslemYapanKullaniciId,
                        principalTable: "Kullanicilar",
                        principalColumn: "Id");
                });

            migrationBuilder.InsertData(
                table: "Araclar",
                columns: new[] { "Id", "KapasiteKg", "MarkaModel", "MusaitMi", "Plaka", "SogukZincirVarMi", "Tip" },
                values: new object[,]
                {
                    { 1, 25.0, "Honda PCX 125", true, "35 VLO 001", false, 1 },
                    { 2, 25.0, "Honda PCX 125", true, "35 VLO 002", false, 1 },
                    { 3, 25.0, "Yamaha NMAX 155", true, "35 VLO 003", false, 1 },
                    { 4, 800.0, "Ford Transit Custom", true, "35 VLO 004", false, 2 },
                    { 5, 800.0, "Ford Transit Custom", true, "35 VLO 005", false, 2 },
                    { 6, 1200.0, "Fiat Ducato Maxi", true, "35 VLO 006", false, 2 },
                    { 7, 1200.0, "Mercedes-Benz Sprinter", true, "35 VLO 007", false, 2 },
                    { 8, 2500.0, "Iveco Daily", true, "35 VLO 008", false, 3 },
                    { 9, 3000.0, "Isuzu NPR", true, "35 VLO 009", false, 3 },
                    { 10, 3500.0, "Mitsubishi Fuso Canter", true, "35 VLO 010", false, 3 },
                    { 11, 600.0, "Mercedes-Benz Sprinter Frigo", true, "35 VLO 011", true, 4 },
                    { 12, 600.0, "Ford Transit Frigo", true, "35 VLO 012", true, 4 }
                });

            migrationBuilder.InsertData(
                table: "Ilceler",
                columns: new[] { "Id", "Ad", "Boylam", "Enlem", "KonakMesafeKm", "Koridor", "Sehir" },
                values: new object[,]
                {
                    { 1, "Konak", 27.128699999999998, 38.419199999999996, 1.5, 1, "İzmir" },
                    { 2, "Bayraklı", 27.166899999999998, 38.462200000000003, 7.4000000000000004, 2, "İzmir" },
                    { 3, "Karşıyaka", 27.111899999999999, 38.456099999999999, 11.199999999999999, 2, "İzmir" },
                    { 4, "Çiğli", 27.061599999999999, 38.496200000000002, 18.5, 2, "İzmir" },
                    { 5, "Menemen", 27.070599999999999, 38.606699999999996, 32.0, 2, "İzmir" },
                    { 6, "Aliağa", 26.972200000000001, 38.799399999999999, 58.0, 2, "İzmir" },
                    { 7, "Buca", 27.1753, 38.3887, 9.5999999999999996, 3, "İzmir" },
                    { 8, "Bornova", 27.213799999999999, 38.469700000000003, 10.800000000000001, 3, "İzmir" },
                    { 9, "Kemalpaşa", 27.417200000000001, 38.426400000000001, 29.5, 3, "İzmir" },
                    { 10, "Karabağlar", 27.133800000000001, 38.374600000000001, 5.7999999999999998, 4, "İzmir" },
                    { 11, "Gaziemir", 27.128, 38.322800000000001, 13.800000000000001, 4, "İzmir" },
                    { 12, "Menderes", 27.133299999999998, 38.2547, 23.0, 4, "İzmir" },
                    { 13, "Torbalı", 27.362200000000001, 38.155799999999999, 46.0, 4, "İzmir" },
                    { 14, "Balçova", 27.043900000000001, 38.391100000000002, 9.1999999999999993, 5, "İzmir" },
                    { 15, "Narlıdere", 26.996400000000001, 38.3964, 14.5, 5, "İzmir" },
                    { 16, "Güzelbahçe", 26.890599999999999, 38.371099999999998, 24.5, 5, "İzmir" },
                    { 17, "Urla", 26.763999999999999, 38.322899999999997, 38.5, 5, "İzmir" },
                    { 18, "Seferihisar", 26.838899999999999, 38.196899999999999, 47.0, 5, "İzmir" },
                    { 19, "ADB Havalimanı Kargo Terminali", 27.157, 38.292400000000001, 18.199999999999999, 4, "İzmir" }
                });

            migrationBuilder.CreateIndex(
                name: "IX_Araclar_Plaka",
                table: "Araclar",
                column: "Plaka",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_DagitimRotalari_AracId",
                table: "DagitimRotalari",
                column: "AracId");

            migrationBuilder.CreateIndex(
                name: "IX_DagitimRotalari_OlusturanKullaniciId",
                table: "DagitimRotalari",
                column: "OlusturanKullaniciId");

            migrationBuilder.CreateIndex(
                name: "IX_DagitimRotalari_SeferKodu",
                table: "DagitimRotalari",
                column: "SeferKodu",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_KargoHareketleri_IslemYapanKullaniciId",
                table: "KargoHareketleri",
                column: "IslemYapanKullaniciId");

            migrationBuilder.CreateIndex(
                name: "IX_KargoHareketleri_KargoEmriId",
                table: "KargoHareketleri",
                column: "KargoEmriId");

            migrationBuilder.CreateIndex(
                name: "IX_Kargolar_DagitimRotasiId",
                table: "Kargolar",
                column: "DagitimRotasiId");

            migrationBuilder.CreateIndex(
                name: "IX_Kargolar_IlceId",
                table: "Kargolar",
                column: "IlceId");

            migrationBuilder.CreateIndex(
                name: "IX_Kargolar_TakipKodu",
                table: "Kargolar",
                column: "TakipKodu",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_Kullanicilar_Eposta",
                table: "Kullanicilar",
                column: "Eposta",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "IletisimTalepleri");

            migrationBuilder.DropTable(
                name: "KargoHareketleri");

            migrationBuilder.DropTable(
                name: "Kargolar");

            migrationBuilder.DropTable(
                name: "DagitimRotalari");

            migrationBuilder.DropTable(
                name: "Ilceler");

            migrationBuilder.DropTable(
                name: "Araclar");

            migrationBuilder.DropTable(
                name: "Kullanicilar");
        }
    }
}
