namespace Velo35.DTOs;

public record LoginRequest(string Eposta, string Sifre);

public record LoginResponse(
    string Token,
    int Id,
    string AdSoyad,
    string Eposta,
    string Rol
);

public record PersonelOlusturRequest(
    string AdSoyad,
    string Eposta,
    string Sifre,
    string Rol = "Personel" 
);