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
    private readonly PasswordHasher<User> _passwordHasher = new();

    public AuthController(VeloDbContext context, JwtService jwtService)
    {
        _context = context;
        _jwtService = jwtService;
    }

    // POST: api/auth/login
    [HttpPost("login")]
    public async Task<ActionResult<LoginResponse>> Login([FromBody] LoginRequest request)
    {
        var user = await _context.Users
            .FirstOrDefaultAsync(u => u.Email == request.Email && u.IsActive);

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
    public IActionResult GetCurrentUser()
    {
        return Ok(new
        {
            Id = User.FindFirstValue(ClaimTypes.NameIdentifier),
            FullName = User.FindFirstValue(ClaimTypes.Name),
            Email = User.FindFirstValue(ClaimTypes.Email),
            Role = User.FindFirstValue(ClaimTypes.Role)
        });
    }

    // GET: api/auth/staff
    [Authorize(Roles = "Admin")]
    [HttpGet("staff")]
    public async Task<IActionResult> GetStaff()
    {
        var staff = await _context.Users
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
        if (await _context.Users.AnyAsync(u => u.Email == request.Email))
            return BadRequest(new { message = "Bu e-posta zaten kayıtlı." });

        var role = Enum.TryParse<UserRole>(request.Role, true, out var parsedRole)
            ? parsedRole
            : UserRole.Staff;

        var newUser = new User
        {
            FullName = request.FullName,
            Email = request.Email,
            Role = role,
            IsActive = true
        };
        newUser.PasswordHash = _passwordHasher.HashPassword(newUser, request.Password);

        _context.Users.Add(newUser);
        await _context.SaveChangesAsync();

        return Ok(new { message = "Kullanıcı oluşturuldu.", newUser.Id, newUser.Email, Role = role.ToString() });
    }
}
