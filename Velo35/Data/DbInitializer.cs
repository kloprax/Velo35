using Microsoft.AspNetCore.Identity;
using Velo35.Models;

namespace Velo35.Data;

public static class DbInitializer
{
    public static void SeedUsers(WebApplication app)
    {
        using var scope = app.Services.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<VeloDbContext>();

        if (context.Kullanicilar.Any()) return;

        var hasher = new PasswordHasher<Kullanici>();

        var admin = new Kullanici
        {
            AdSoyad = "Sistem Yöneticisi",
            Eposta = "admin@velo35.com",
            Rol = KullaniciRolu.Admin,
            AktifMi = true
        };
        admin.SifreHash = hasher.HashPassword(admin, "Admin123!");

        var personel = new Kullanici
        {
            AdSoyad = "Operasyon Personeli",
            Eposta = "personel@velo35.com",
            Rol = KullaniciRolu.Personel,
            AktifMi = true
        };
        personel.SifreHash = hasher.HashPassword(personel, "Personel123!");

        context.Kullanicilar.AddRange(admin, personel);
        context.SaveChanges();
    }
}