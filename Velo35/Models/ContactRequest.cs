namespace Velo35.Models;

public class ContactRequest
{
    public int Id { get; set; }
    public string FullNameOrCompany { get; set; } = string.Empty;
    public string Email { get; set; } = string.Empty;
    public string Message { get; set; } = string.Empty;
    public bool IsRead { get; set; } = false;
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    // Velo AI iletişim talebi ön eleme (triage) alanları
    public string? AiTriageLabel { get; set; }
    public string? AiTriageReason { get; set; }
    public DateTime? AiTriagedAt { get; set; }
}
