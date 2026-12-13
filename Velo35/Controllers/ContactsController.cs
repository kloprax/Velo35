using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using Velo35.Data;
using Velo35.DTOs;
using Velo35.Models;

namespace Velo35.Controllers;

[ApiController]
[Route("api/[controller]")]
public class ContactsController : ControllerBase
{
    private readonly VeloDbContext _context;

    public ContactsController(VeloDbContext context)
    {
        _context = context;
    }

    // POST: api/contacts
    [HttpPost]
    [EnableRateLimiting("public-contact")]
    public async Task<IActionResult> SubmitRequest([FromBody] CreateContactRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.FullNameOrCompany) || string.IsNullOrWhiteSpace(request.Email))
            return BadRequest(new { message = "Ad/Firma ve E-posta alanları zorunludur." });

        var contactRequest = new ContactRequest
        {
            FullNameOrCompany = request.FullNameOrCompany.Trim(),
            Email = request.Email.Trim(),
            Message = request.Message.Trim()
        };

        _context.ContactRequests.Add(contactRequest);
        await _context.SaveChangesAsync();

        return Ok(new { message = "Talebiniz alındı, en kısa sürede dönüş yapacağız.", contactRequest.Id });
    }

    // GET: api/contacts
    [Authorize(Roles = "Admin")]
    [HttpGet]
    public async Task<IActionResult> GetRequests()
    {
        var requests = await _context.ContactRequests
            .OrderByDescending(r => r.CreatedAt)
            .ToListAsync();

        return Ok(requests);
    }

    // PATCH: api/contacts/5/read
    [Authorize(Roles = "Admin")]
    [HttpPatch("{id}/read")]
    public async Task<IActionResult> MarkAsRead(int id)
    {
        var contactRequest = await _context.ContactRequests.FindAsync(id);
        if (contactRequest == null)
            return NotFound(new { message = "Talep bulunamadı." });

        contactRequest.IsRead = true;
        await _context.SaveChangesAsync();

        return Ok(new { message = "Talep okundu olarak işaretlendi." });
    }
}
