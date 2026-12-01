namespace Velo35.DTOs;

public record RotaOlusturRequest(string Koridor); // izmir alt ust yukari orta emirhan doldr

public record AracEkleRequest(
    string Plaka,
    string MarkaModel,
    string Tip, 
    double KapasiteKg,
    bool SogukZincirVarMi
);

public record IletisimOlusturRequest(
    string AdSoyadFirma,
    string Eposta,
    string Mesaj
);