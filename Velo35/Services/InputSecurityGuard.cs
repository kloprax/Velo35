using System.Net;
using System.Text.RegularExpressions;

namespace Velo35.Services;

/// <summary>
/// Detects HTML/JavaScript/XSS/code injection attempts across all public and internal text inputs
/// before they reach Gemini AI or SQLite persistence.
/// </summary>
public static class InputSecurityGuard
{
    public const string DefaultRejectionMessage =
        "Girdiğiniz bilgilerde HTML etiketi veya zararlı kod parçacığı (XSS/script) tespit edildiği için güvenlik politikamız gereği işlem engellendi. Lütfen yalnızca düz metin olarak gerçek gönderi bilgilerinizi girin.";

    public const string FieldRejectionHint =
        "HTML etiketi, script veya kod parçacığı içeremez.";

    // Explicitly dangerous HTML/SVG/script tags (even unclosed, e.g. "<img src=x onerror=..." or "<svg/onload=...")
    private static readonly Regex DangerousTagRegex = new(
        @"<\s*/?\s*(?:script|iframe|object|embed|svg|img|style|link|meta|base|form|input|button|body|html|head|video|audio|source|marquee|details|math|template|applet|frame|frameset|textarea|select|option|a|div|span|xss)\b",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    // Any well-formed HTML/XML tag such as <tag attr="...">, </tag>, <tag/>
    private static readonly Regex GenericHtmlTagRegex = new(
        @"</?[a-zA-Z][a-zA-Z0-9:-]{0,24}(?:\s+[^<>\r\n]*|/)?>|<!--[\s\S]*?-->",
        RegexOptions.Compiled);

    // Inline DOM event handlers (onerror=, onload=, onclick=, etc.)
    private static readonly Regex InlineEventHandlerRegex = new(
        @"(?<![\p{L}\p{N}_])on(?:error|load|click|dblclick|mouseover|mouseenter|mouseleave|mousedown|mouseup|mousemove|focus|focusin|focusout|blur|input|change|submit|reset|keydown|keyup|keypress|pointerover|pointerenter|pointerdown|animationstart|animationend|transitionend|toggle|auxclick|contextmenu|wheel|drag|drop|copy|paste|cut|beforeinput|unload|beforeunload|pageshow|hashchange|message)\s*=",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    // Scriptable URI schemes (javascript:, vbscript:, data:text/html, data:image/svg+xml)
    private static readonly Regex DangerousSchemeRegex = new(
        @"(?:\b(?:javascript|vbscript|livescript)\s*:|\bdata\s*:\s*(?:text/html|application/xhtml\+xml|image/svg\+xml))",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    // Legacy CSS expression() or template/DOM exfiltration primitives
    private static readonly Regex ScriptPrimitiveRegex = new(
        @"(?:\bexpression\s*\(|\bdocument\s*\.\s*(?:cookie|domain|write|writeln|location|body)\b|\bwindow\s*\.\s*location\b)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    public static bool ContainsUnsafeMarkupOrScript(string? value)
        => TryDetectUnsafeInput(value, out _);

    public static bool TryDetectUnsafeInput(string? value, out string? reason)
    {
        reason = null;
        if (string.IsNullOrEmpty(value))
            return false;

        if (value.IndexOf('\0') >= 0)
        {
            reason = "Geçersiz kontrol karakteri tespit edildi.";
            return true;
        }

        if (MatchesUnsafePattern(value, out reason))
            return true;

        // Also inspect HTML-entity decoded and URL-decoded variants (e.g. &lt;script&gt;, %3Cimg%20onerror=...)
        var htmlDecoded = WebUtility.HtmlDecode(value);
        if (!string.Equals(htmlDecoded, value, StringComparison.Ordinal) &&
            MatchesUnsafePattern(htmlDecoded, out reason))
        {
            return true;
        }

        if (value.Contains('%', StringComparison.Ordinal))
        {
            try
            {
                var urlDecoded = Uri.UnescapeDataString(value);
                if (!string.Equals(urlDecoded, value, StringComparison.Ordinal) &&
                    MatchesUnsafePattern(urlDecoded, out reason))
                {
                    return true;
                }
            }
            catch
            {
                // Malformed % sequence alone is not necessarily XSS; ignore decode exception
            }
        }

        return false;
    }

    private static bool MatchesUnsafePattern(string text, out string? reason)
    {
        if (DangerousTagRegex.IsMatch(text) || GenericHtmlTagRegex.IsMatch(text))
        {
            reason = "HTML / script etiketi tespit edildi.";
            return true;
        }

        if (InlineEventHandlerRegex.IsMatch(text))
        {
            reason = "Satır içi JavaScript olay işleyicisi (event handler) tespit edildi.";
            return true;
        }

        if (DangerousSchemeRegex.IsMatch(text))
        {
            reason = "Zararlı protokol (javascript:/data:) ifadesi tespit edildi.";
            return true;
        }

        if (ScriptPrimitiveRegex.IsMatch(text))
        {
            reason = "Zararlı tarayıcı komut ifadesi tespit edildi.";
            return true;
        }

        reason = null;
        return false;
    }
}
