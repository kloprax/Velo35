using Microsoft.AspNetCore.Authorization;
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
public class ContactsController : ControllerBase
{
    private const int MaxBatchTriagePerLoad = 12;

    private readonly VeloDbContext _context;
    private readonly GeminiService _geminiService;
    private readonly IHostEnvironment _env;

    public ContactsController(VeloDbContext context, GeminiService geminiService, IHostEnvironment env)
    {
        _context = context;
        _geminiService = geminiService;
        _env = env;
    }

    // POST: api/contacts
    [HttpPost]
    [EnableRateLimiting("public-contact")]
    public async Task<IActionResult> SubmitRequest([FromBody] CreateContactRequest request, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(request.FullNameOrCompany) || string.IsNullOrWhiteSpace(request.Email))
            return BadRequest(new { message = "Ad/Firma ve E-posta alanları zorunludur." });

        if (InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.FullNameOrCompany) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.Email) ||
            InputSecurityGuard.ContainsUnsafeMarkupOrScript(request.Message))
        {
            return BadRequest(new
            {
                code = "SECURITY_VIOLATION",
                message = InputSecurityGuard.DefaultRejectionMessage
            });
        }

        var contactRequest = new ContactRequest
        {
            FullNameOrCompany = request.FullNameOrCompany.Trim(),
            Email = request.Email.Trim(),
            Message = (request.Message ?? string.Empty).Trim()
        };

        _context.ContactRequests.Add(contactRequest);
        await _context.SaveChangesAsync(ct);

        // Yeni talebi panele düşmeden önce hızlıca AI ile etiketle (zaman aşımı olursa müşteri akışı kesilmez)
        try
        {
            using var triageCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            triageCts.CancelAfter(TimeSpan.FromSeconds(10));

            var triage = await _geminiService.ClassifyContactRequestAsync(
                new ContactTriageInput(
                    contactRequest.Id,
                    contactRequest.FullNameOrCompany,
                    contactRequest.Email,
                    contactRequest.Message),
                triageCts.Token);

            if (triage != null)
            {
                contactRequest.AiTriageLabel = triage.Label;
                contactRequest.AiTriageReason = triage.Reason;
                contactRequest.AiTriagedAt = DateTime.UtcNow;
                await _context.SaveChangesAsync(CancellationToken.None);
            }
        }
        catch
        {
            // Fail-open: Admin paneli açıldığında toplu AI etiketleme bu kaydı yakalar
        }

        return Ok(new { message = "Talebiniz alındı, en kısa sürede dönüş yapacağız.", contactRequest.Id });
    }

    // GET: api/contacts
    [Authorize(Roles = "Admin")]
    [HttpGet]
    public async Task<IActionResult> GetRequests(CancellationToken ct)
    {
        var requests = await _context.ContactRequests
            .OrderByDescending(r => r.CreatedAt)
            .ToListAsync(ct);

        // Panelde göstermeden önce henüz AI etiketi olmayan talepleri tek istekte etiketle
        var untriaged = requests
            .Where(r => string.IsNullOrWhiteSpace(r.AiTriageLabel))
            .Take(MaxBatchTriagePerLoad)
            .ToList();

        if (untriaged.Count > 0)
        {
            try
            {
                using var triageCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                triageCts.CancelAfter(TimeSpan.FromSeconds(15));

                var batchInputs = untriaged
                    .Select(r => new ContactTriageInput(r.Id, r.FullNameOrCompany, r.Email, r.Message))
                    .ToList();

                var results = await _geminiService.ClassifyContactRequestsBatchAsync(batchInputs, triageCts.Token);
                if (results.Count > 0)
                {
                    var now = DateTime.UtcNow;
                    foreach (var item in untriaged)
                    {
                        if (!results.TryGetValue(item.Id, out var triage))
                            continue;

                        item.AiTriageLabel = triage.Label;
                        item.AiTriageReason = triage.Reason;
                        item.AiTriagedAt = now;
                    }

                    await _context.SaveChangesAsync(ct);
                }
            }
            catch
            {
                // Fail-open: Gemini erişilemiyorsa mevcut kayıtlar yine de panelde gösterilir
            }
        }

        return Ok(requests);
    }

    // POST: api/contacts/retriage (Admin — mevcut tüm son talepleri güncel AI kurallarıyla yeniden etiketle)
    [Authorize(Roles = "Admin")]
    [HttpPost("retriage")]
    public async Task<IActionResult> RetriageRequests(CancellationToken ct)
    {
        var requests = await _context.ContactRequests
            .OrderByDescending(r => r.CreatedAt)
            .ToListAsync(ct);

        var targets = requests.Take(MaxBatchTriagePerLoad).ToList();
        if (targets.Count == 0)
            return Ok(new { message = "Analiz edilecek iletişim talebi bulunmuyor.", updatedCount = 0, requests });

        int updatedCount = 0;
        try
        {
            using var triageCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            triageCts.CancelAfter(TimeSpan.FromSeconds(24));

            var batchInputs = targets
                .Select(r => new ContactTriageInput(r.Id, r.FullNameOrCompany, r.Email, r.Message))
                .ToList();

            var results = await _geminiService.ClassifyContactRequestsBatchAsync(batchInputs, triageCts.Token);
            if (results.Count > 0)
            {
                var now = DateTime.UtcNow;
                foreach (var item in targets)
                {
                    if (!results.TryGetValue(item.Id, out var triage))
                        continue;

                    item.AiTriageLabel = triage.Label;
                    item.AiTriageReason = triage.Reason;
                    item.AiTriagedAt = now;
                    updatedCount++;
                }

                await _context.SaveChangesAsync(ct);
            }
        }
        catch (Exception ex)
        {
            return StatusCode(502, new
            {
                message = "Velo AI yeniden analiz sırasında yanıt veremedi.",
                detail = _env.IsDevelopment() ? ex.Message : null
            });
        }

        if (updatedCount == 0)
            return StatusCode(502, new { message = "Velo AI şu an yanıt döndüremedi, birkaç saniye sonra tekrar deneyin." });

        return Ok(new
        {
            message = $"{updatedCount} iletişim talebi güncel AI kurallarıyla yeniden etiketlendi.",
            updatedCount,
            requests
        });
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

    // DELETE: api/contacts/5
    [Authorize(Roles = "Admin")]
    [HttpDelete("{id}")]
    public async Task<IActionResult> DeleteRequest(int id)
    {
        var contactRequest = await _context.ContactRequests.FindAsync(id);
        if (contactRequest == null)
            return NotFound(new { message = "Talep bulunamadı." });

        _context.ContactRequests.Remove(contactRequest);
        await _context.SaveChangesAsync();

        return Ok(new { message = "İletişim talebi silindi." });
    }
}
