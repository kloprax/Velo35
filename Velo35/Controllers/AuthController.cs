using System.Globalization;
using System.Net.Mail;
using System.Security.Claims;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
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
    private static readonly Regex StaffNamePattern = new(
        @"^[\p{L}]+(?:\.|['’-][\p{L}]+)*(?: [\p{L}]+(?:\.|['’-][\p{L}]+)*)*$",
        RegexOptions.Compiled);

    private static readonly Regex EmailPattern = new(
        @"^[a-z0-9](?:[a-z0-9._%+-]*[a-z0-9])?@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$",
        RegexOptions.Compiled);

    private static readonly Regex RepeatedLetterPattern = new(@"(\p{L})\1{2,}", RegexOptions.Compiled);
    private static readonly Regex VowelPattern = new(@"[aeıioöuüAEIİOÖUÜ]", RegexOptions.Compiled);

    private static readonly HashSet<string> BlockedKeyboardTokens = new(StringComparer.OrdinalIgnoreCase)
    {
        "asdf", "asdfg", "asdfgh", "qwer", "qwert", "qwerty", "zxcv", "zxcvb",
        "jklm", "hjkl", "sdfg", "dfgh", "fghj", "yuiop"
    };

    private readonly VeloDbContext _context;
    private readonly JwtService _jwtService;
    private readonly PasswordHasher<User> _passwordHasher = new();

    public AuthController(VeloDbContext context, JwtService jwtService)
    {
        _context = context;
        _jwtService = jwtService;
    }

    // POST: api/auth/login
    [HttpPost("login")]
    [EnableRateLimiting("auth-login")]
    public async Task<ActionResult<LoginResponse>> Login([FromBody] LoginRequest request)
    {
        var normalizedEmail = (request.Email ?? string.Empty).Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(normalizedEmail) || string.IsNullOrEmpty(request.Password))
            return Unauthorized(new { message = "E-posta veya şifre hatalı." });

        var user = await _context.Users
            .FirstOrDefaultAsync(u => u.Email.ToLower() == normalizedEmail && u.IsActive);

        if (user == null)
            return Unauthorized(new { message = "E-posta veya şifre hatalı." });

        var verificationResult = _passwordHasher.VerifyHashedPassword(user, user.PasswordHash, request.Password);
        if (verificationResult == PasswordVerificationResult.Failed)
            return Unauthorized(new { message = "E-posta veya şifre hatalı." });

        var token = _jwtService.GenerateToken(user);

        return Ok(new LoginResponse(
            token,
            user.Id,
            user.FullName,
            user.Email,
            user.Role.ToString()
        ));
    }

    // GET: api/auth/me
    [Authorize]
    [HttpGet("me")]
    public async Task<IActionResult> GetCurrentUser()
    {
        var idClaim = User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (!int.TryParse(idClaim, out var userId))
            return Unauthorized(new { message = "Geçersiz oturum." });

        var user = await _context.Users
            .AsNoTracking()
            .FirstOrDefaultAsync(u => u.Id == userId && u.IsActive);

        if (user == null)
            return Unauthorized(new { message = "Oturum artık geçerli değil." });

        return Ok(new
        {
            Id = user.Id.ToString(),
            user.FullName,
            user.Email,
            Role = user.Role.ToString()
        });
    }

    // GET: api/auth/staff
    [Authorize(Roles = "Admin")]
    [HttpGet("staff")]
    public async Task<IActionResult> GetStaff()
    {
        var staff = await _context.Users
            .OrderBy(u => u.Role)
            .ThenBy(u => u.CreatedAt)
            .Select(u => new
            {
                u.Id,
                u.FullName,
                u.Email,
                Role = u.Role.ToString(),
                u.IsActive,
                u.CreatedAt
            })
            .ToListAsync();

        return Ok(staff);
    }

    // GET: api/auth/couriers
    [Authorize(Roles = "Admin,Staff")]
    [HttpGet("couriers")]
    public async Task<IActionResult> GetCouriers()
    {
        var couriers = await _context.Users
            .Where(u => u.Role == UserRole.Courier && u.IsActive)
            .OrderBy(u => u.FullName)
            .Select(u => new
            {
                u.Id,
                u.FullName,
                u.Email
            })
            .ToListAsync();

        return Ok(couriers);
    }

    // POST: api/auth/staff
    [Authorize(Roles = "Admin")]
    [HttpPost("staff")]
    public async Task<IActionResult> CreateStaff([FromBody] CreateStaffRequest request)
    {
        var fieldErrors = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        var normalizedName = Regex.Replace((request.FullName ?? string.Empty).Trim(), @"\s+", " ");
        var normalizedEmail = (request.Email ?? string.Empty).Trim().ToLowerInvariant();
        var password = request.Password ?? string.Empty;

        if (!IsValidStaffFullName(normalizedName, out var nameError))
            fieldErrors["fullName"] = nameError!;

        if (!IsValidEmail(normalizedEmail, out var emailError))
            fieldErrors["email"] = emailError!;

        if (string.IsNullOrWhiteSpace(password) || password.Length < 6)
            fieldErrors["password"] = "Şifre en az 6 karakter olmalıdır (yalnızca boşluk olamaz).";
        else if (password.Length > 128)
            fieldErrors["password"] = "Şifre en fazla 128 karakter olabilir.";
        else if (password.Distinct().Count() < 2)
            fieldErrors["password"] = "Şifre tek bir tekrarlanan karakterden oluşamaz.";

        if (!Enum.TryParse<UserRole>((request.Role ?? string.Empty).Trim(), true, out var parsedRole) ||
            !Enum.IsDefined(parsedRole) ||
            int.TryParse((request.Role ?? string.Empty).Trim(), out _))
        {
            fieldErrors["role"] = "Geçerli bir rol seçin (Admin, Personel veya Dağıtıcı).";
        }

        if (fieldErrors.Count > 0)
        {
            return BadRequest(new
            {
                message = fieldErrors.Values.First(),
                fieldErrors
            });
        }

        if (await _context.Users.AnyAsync(u => u.Email.ToLower() == normalizedEmail))
        {
            fieldErrors["email"] = "Bu e-posta adresi zaten kayıtlı.";
            return BadRequest(new { message = fieldErrors["email"], fieldErrors });
        }

        var newUser = new User
        {
            FullName = normalizedName,
            Email = normalizedEmail,
            Role = parsedRole,
            IsActive = true
        };
        newUser.PasswordHash = _passwordHasher.HashPassword(newUser, password);

        _context.Users.Add(newUser);
        await _context.SaveChangesAsync();

        return Ok(new
        {
            message = $"{newUser.FullName} ({parsedRole switch { UserRole.Admin => "Admin", UserRole.Courier => "Dağıtıcı", _ => "Personel" }}) hesabı oluşturuldu.",
            newUser.Id,
            newUser.FullName,
            newUser.Email,
            Role = parsedRole.ToString()
        });
    }

    // DELETE: api/auth/staff/5
    [Authorize(Roles = "Admin")]
    [HttpDelete("staff/{id:int}")]
    public async Task<IActionResult> DeleteStaff(int id)
    {
        var currentIdClaim = User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (!int.TryParse(currentIdClaim, out var currentUserId))
            return Unauthorized(new { message = "Geçersiz oturum." });

        var target = await _context.Users.FirstOrDefaultAsync(u => u.Id == id);
        if (target == null)
            return NotFound(new { message = "Personel hesabı bulunamadı." });

        if (target.Id == currentUserId)
            return BadRequest(new { message = "Kendi aktif yönetici hesabınızı silemezsiniz." });

        if (target.Role == UserRole.Admin && target.IsActive)
        {
            var activeAdminCount = await _context.Users.CountAsync(u => u.Role == UserRole.Admin && u.IsActive);
            if (activeAdminCount <= 1)
                return BadRequest(new { message = "Sistemde en az bir aktif yönetici (Admin) hesabı kalmalıdır." });
        }

        // Nullable FK referanslarını temizle ki SQLite kısıt hatası oluşmasın ve aktif seferler açık havuza dönsün
        var createdRoutes = await _context.DeliveryRoutes
            .Where(r => r.CreatedByUserId == id)
            .ToListAsync();
        foreach (var route in createdRoutes)
            route.CreatedByUserId = null;

        var assignedRoutes = await _context.DeliveryRoutes
            .Where(r => r.AssignedCourierId == id)
            .ToListAsync();
        var unassignedActiveRoutes = 0;
        foreach (var route in assignedRoutes)
        {
            if (!route.IsCompleted)
                unassignedActiveRoutes++;
            route.AssignedCourierId = null;
        }

        var events = await _context.ShipmentEvents
            .Where(e => e.PerformedByUserId == id)
            .ToListAsync();
        foreach (var ev in events)
            ev.PerformedByUserId = null;

        var approvedShipments = await _context.Shipments
            .Where(s => s.ApprovedByUserId == id)
            .ToListAsync();
        foreach (var shipment in approvedShipments)
            shipment.ApprovedByUserId = null;

        var deletedName = target.FullName;
        var deletedEmail = target.Email;

        _context.Users.Remove(target);
        await _context.SaveChangesAsync();

        var suffix = unassignedActiveRoutes > 0
            ? $" Üzerindeki {unassignedActiveRoutes} aktif sefer açık sefer havuzuna alındı."
            : string.Empty;

        return Ok(new
        {
            message = $"{deletedName} ({deletedEmail}) hesabı silindi.{suffix}",
            deletedId = id,
            unassignedActiveRoutes
        });
    }

    private static bool IsValidStaffFullName(string normalizedName, out string? error)
    {
        error = null;
        if (string.IsNullOrWhiteSpace(normalizedName))
        {
            error = "Ad soyad alanı zorunludur.";
            return false;
        }

        if (normalizedName.Length < 4 || normalizedName.Length > 80)
        {
            error = "Ad soyad en az 4, en fazla 80 karakter olmalıdır.";
            return false;
        }

        if (!StaffNamePattern.IsMatch(normalizedName))
        {
            error = "Ad soyad yalnızca harflerden oluşmalıdır (noktalama, rakam veya sembol kullanılamaz).";
            return false;
        }

        var letterWords = Regex.Split(normalizedName, @"[^\p{L}]+")
            .Where(w => !string.IsNullOrWhiteSpace(w))
            .ToList();

        var significantWords = letterWords.Where(w => w.Length >= 2).ToList();
        if (significantWords.Count < 2)
        {
            error = "Lütfen geçerli bir ad ve soyad girin (Örn: Caner Demir).";
            return false;
        }

        var tr = CultureInfo.GetCultureInfo("tr-TR");
        foreach (var word in significantWords)
        {
            var lower = word.ToLower(tr);
            if (RepeatedLetterPattern.IsMatch(lower) || BlockedKeyboardTokens.Contains(lower))
            {
                error = "Lütfen rastgele karakterler yerine gerçek bir ad ve soyad girin.";
                return false;
            }

            if (lower.Length >= 4 && !VowelPattern.IsMatch(lower))
            {
                error = "Lütfen geçerli ve anlamlı bir ad ve soyad girin.";
                return false;
            }
        }

        return true;
    }

    private static bool IsValidEmail(string normalizedEmail, out string? error)
    {
        error = null;
        if (string.IsNullOrWhiteSpace(normalizedEmail))
        {
            error = "E-posta alanı zorunludur.";
            return false;
        }

        if (normalizedEmail.Length > 120 ||
            normalizedEmail.Contains("..", StringComparison.Ordinal) ||
            !EmailPattern.IsMatch(normalizedEmail))
        {
            error = "Geçerli bir e-posta adresi girin (Örn: caner@velo35.com).";
            return false;
        }

        var tld = normalizedEmail[(normalizedEmail.LastIndexOf('.') + 1)..];
        if (tld.Length < 2 || !tld.All(char.IsAsciiLetter))
        {
            error = "E-posta alan adı geçerli bir uzantı ile bitmelidir (Örn: .com, .com.tr).";
            return false;
        }

        if (!MailAddress.TryCreate(normalizedEmail, out var parsed) ||
            !string.Equals(parsed.Address, normalizedEmail, StringComparison.OrdinalIgnoreCase))
        {
            error = "Geçerli bir e-posta adresi girin (Örn: caner@velo35.com).";
            return false;
        }

        return true;
    }
}
