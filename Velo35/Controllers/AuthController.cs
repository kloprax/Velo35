using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Velo35.Data;
using Velo35.DTOs;
using Velo35.Models;
using Velo35.Services;

namespace Velo35.Controllers;

[ApiController]
[Route("api/[controller]")]
public class AuthController : ControllerBase
{
    private readonly VeloDbContext _context;
    private readonly JwtService _jwtService;
    private readonly PasswordHasher<Kullanici> _hasher = new();

    public AuthController(VeloDbContext context, JwtService jwtService)
    {
        _context = context;
        _jwtService = jwtService;
    }

    // POST: api/auth/login
    [HttpPost("login")]
    public async Task<ActionResult<LoginResponse>> Login([FromBody] LoginRequest request)
    {
        var kullanici = await _context.Kullanicilar
            .FirstOrDefaultAsync(k => k.Eposta == request.Eposta && k.AktifMi);

        if (kullanici == null)
            return Unauthorized(new { mesaj = "E-posta veya şifre hatalı." });

        var sonuc = _hasher.VerifyHashedPassword(kullanici, kullanici.SifreHash, request.Sifre);
        if (sonuc == PasswordVerificationResult.Failed)
            return Unauthorized(new { mesaj = "E-posta veya şifre hatalı." });

        var token = _jwtService.TokenUret(kullanici);

        return Ok(new LoginResponse(
            token,
            kullanici.Id,
            kullanici.AdSoyad,
            kullanici.Eposta,
            kullanici.Rol.ToString()
        ));
    }

    // GET: api/auth/me (Giriş yapan kişinin bilgisini döner)
    [Authorize]
    [HttpGet("me")]
    public IActionResult Me()
    {
        return Ok(new
        {
            Id = User.FindFirstValue(ClaimTypes.NameIdentifier),
            AdSoyad = User.FindFirstValue(ClaimTypes.Name),
            Eposta = User.FindFirstValue(ClaimTypes.Email),
            Rol = User.FindFirstValue(ClaimTypes.Role)
        });
    }

    // GET: api/auth/personeller (Sadece Admin)
    [Authorize(Roles = "Admin")]
    [HttpGet("personeller")]
    public async Task<IActionResult> PersonelleriGetir()
    {
        var liste = await _context.Kullanicilar
            .Select(k => new { k.Id, k.AdSoyad, k.Eposta, Rol = k.Rol.ToString(), k.AktifMi, k.OlusturmaTarihi })
            .ToListAsync();

        return Ok(liste);
    }

    // POST: api/auth/personel-ekle (Sadece Admin)
    [Authorize(Roles = "Admin")]
    [HttpPost("personel-ekle")]
    public async Task<IActionResult> PersonelEkle([FromBody] PersonelOlusturRequest request)
    {
        if (await _context.Kullanicilar.AnyAsync(k => k.Eposta == request.Eposta))
            return BadRequest(new { mesaj = "Bu e-posta zaten kayıtlı." });

        var rol = Enum.TryParse<KullaniciRolu>(request.Rol, true, out var parsedRol)
            ? parsedRol
            : KullaniciRolu.Personel;

        var yeniKullanici = new Kullanici
        {
            AdSoyad = request.AdSoyad,
            Eposta = request.Eposta,
            Rol = rol,
            AktifMi = true
        };
        yeniKullanici.SifreHash = _hasher.HashPassword(yeniKullanici, request.Sifre);

        _context.Kullanicilar.Add(yeniKullanici);
        await _context.SaveChangesAsync();

        return Ok(new { mesaj = "Kullanıcı oluşturuldu.", yeniKullanici.Id, yeniKullanici.Eposta, Rol = rol.ToString() });
    }
}