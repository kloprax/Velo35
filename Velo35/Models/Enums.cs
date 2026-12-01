namespace Velo35.Models;

public enum KullaniciRolu
{
    Admin = 1,
    Personel = 2
}

public enum KargoDurumu
{
    Alindi = 1,
    Aktarmada = 2,
    Dagitimda = 3,
    TeslimEdildi = 4,
    IptalEdildi = 5
}

public enum KoridorTipi
{
    Merkez = 1,
    Kuzey = 2,
    Dogu = 3,
    Guney = 4,
    Bati = 5
}

public enum PaketTipi
{
    Zarf = 1,
    Koli = 2,
    Palet = 3
}

public enum AracTipi
{
    Motokurye = 1,
    Panelvan = 2,
    Kamyonet = 3,
    Frigorifik = 4
}