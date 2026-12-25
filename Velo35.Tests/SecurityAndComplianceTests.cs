using Velo35.Controllers;
using Velo35.Services;
using Xunit;

namespace Velo35.Tests;

public class SecurityAndComplianceTests
{
    [Theory]
    [InlineData("<script>alert(1)</script>")]
    [InlineData("Bostanlı Mah. onerror=alert(1)")]
    [InlineData("javascript:void(0)")]
    [InlineData("data:text/html,<svg onload=1>")]
    [InlineData("document.cookie")]
    [InlineData("&lt;script&gt;alert(1)&lt;/script&gt;")]
    [InlineData("%3Cimg%20onerror=1%3E")]
    [InlineData("hello\0world")]
    public void InputSecurityGuard_RejectsUnsafePayloads(string input)
    {
        Assert.True(InputSecurityGuard.ContainsUnsafeMarkupOrScript(input));
    }

    [Theory]
    [InlineData("Bostanlı Mah. Cemal Gürsel Cd. No: 42 Daire: 5, Karşıyaka")]
    [InlineData("Ege Medikal A.Ş. - 2 kg soğuk zincir medikal numune")]
    public void InputSecurityGuard_AcceptsCleanTurkishText(string input)
    {
        Assert.False(InputSecurityGuard.ContainsUnsafeMarkupOrScript(input));
    }

    [Theory]
    [InlineData("AK-47 tüfek")]
    [InlineData("9mm mermi kutusu")]
    [InlineData("dinamit lokumu")]
    public void Compliance_BlocksProhibitedContent(string content)
    {
        var result = ShipmentsController.EvaluateManualContentCompliance(content, null);
        Assert.True(result.IsProhibited);
    }

    [Theory]
    [InlineData("Ruhsatlı Glock 17 tabanca")]
    [InlineData("Ruhsatlı yivsiz av tüfeği (mühimmatsız)")]
    public void Compliance_RoutesLicensedFirearmsToBranchApproval(string content)
    {
        var result = ShipmentsController.EvaluateManualContentCompliance(content, null);
        Assert.False(result.IsProhibited);
        Assert.True(result.IsRegulatedFirearm);
    }

    [Theory]
    [InlineData("Haşhaş ezmesi kavanoz")]
    [InlineData("Soğuk sıkım zeytinyağı seti")]
    [InlineData("Çelik mutfak bıçağı seti")]
    [InlineData("Oyuncak su tabancası")]
    public void Compliance_DoesNotFalsePositiveOnLegalItems(string content)
    {
        var result = ShipmentsController.EvaluateManualContentCompliance(content, null);
        Assert.False(result.IsProhibited);
        Assert.False(result.IsRegulatedFirearm);
    }

    [Fact]
    public void IsHighSecurityContent_DetectsFirearmsAndValuablesOnly()
    {
        Assert.True(ShipmentsController.IsHighSecurityContent("Ruhsatlı Glock 17 tabanca"));
        Assert.True(ShipmentsController.IsHighSecurityContent("Altın bilezik seti"));
        Assert.True(ShipmentsController.IsHighSecurityContent("Pırlanta yüzük"));
        Assert.False(ShipmentsController.IsHighSecurityContent("Dizüstü bilgisayar (laptop)"));
        Assert.False(ShipmentsController.IsHighSecurityContent("Roman kitap seti"));
    }

    [Theory]
    [InlineData("MEVZUAT / ŞUBE ÖN KONTROLÜ (6136/2521): Kapıdan alım YAPMAYIN.")]
    [InlineData("Şube Ön Kontrolü (6136/2521): Bu gönderi yalnızca şubeden kabul edilir.")]
    public void OperationNoteSanitizer_ReplacesBothLegacyAndCalmPreApprovalNotes(string note)
    {
        Assert.True(ShipmentsController.IsPreApprovalOperationNote(note));
        var sanitized = ShipmentsController.SanitizeOperationNoteForDispatch(note);
        Assert.Contains("tamamlandı", sanitized, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void OperationNoteSanitizer_PreservesRegularOperatorNotes()
    {
        const string normal = "Zile basmadan önce telefonla arayın.";
        Assert.False(ShipmentsController.IsPreApprovalOperationNote(normal));
        Assert.Equal(normal, ShipmentsController.SanitizeOperationNoteForDispatch(normal));
    }

    [Theory]
    [InlineData("MEVZUAT / ŞUBE ÖN KONTROLÜ (6136/2521): Kapıdan alım YAPMAYIN.")]
    [InlineData("6136/2521 şube fiziki ve ruhsat kontrolü tamamlandı; teslimatta alıcı kimlik ve PIN teyidi yapılır.")]
    public void OperationNoteSanitizer_AirCargoReplacesIdentityAndPinWithTerminalHandover(string note)
    {
        var sanitized = ShipmentsController.SanitizeOperationNoteForDispatch(note, isAirCargo: true);
        Assert.NotNull(sanitized);
        Assert.Contains("ADB Havalimanı", sanitized, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("tutanak", sanitized, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("alıcı kimlik", sanitized, StringComparison.OrdinalIgnoreCase);
    }
}
