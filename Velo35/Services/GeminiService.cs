using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Velo35.DTOs;

namespace Velo35.Services;

public class GeminiService
{
    private const string DefaultModel = "gemini-3.5-flash-lite";

    private readonly HttpClient _httpClient;
    private readonly IConfiguration _config;
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNameCaseInsensitive = true,
        NumberHandling = JsonNumberHandling.AllowReadingFromString
    };

    private static readonly Dictionary<string, string> AllowedImageExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        [".jpg"] = "image/jpeg",
        [".jpeg"] = "image/jpeg",
        [".png"] = "image/png",
        [".webp"] = "image/webp",
        [".gif"] = "image/gif",
        [".heic"] = "image/heic",
        [".heif"] = "image/heif"
    };

    private static readonly HashSet<string> AllowedImageMimeTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        "image/jpeg",
        "image/png",
        "image/webp",
        "image/gif",
        "image/heic",
        "image/heif"
    };

    private static readonly Dictionary<string, string> AllowedAudioExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        [".webm"] = "audio/webm",
        [".ogg"] = "audio/ogg",
        [".oga"] = "audio/ogg",
        [".opus"] = "audio/ogg",
        [".m4a"] = "audio/mp4",
        [".mp4"] = "audio/mp4",
        [".mp3"] = "audio/mpeg",
        [".wav"] = "audio/wav",
        [".aac"] = "audio/aac",
        [".flac"] = "audio/flac"
    };

    private static readonly HashSet<string> AllowedAudioMimeTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        "audio/webm",
        "audio/ogg",
        "audio/mp4",
        "audio/mpeg",
        "audio/wav",
        "audio/aac",
        "audio/flac"
    };

    public GeminiService(HttpClient httpClient, IConfiguration config)
    {
        _httpClient = httpClient;
        _config = config;
    }

    public static string? NormalizeImageMimeType(string? contentType, string? fileName)
    {
        var baseMime = ExtractBaseMimeType(contentType) switch
        {
            "image/jpg" or "image/pjpeg" => "image/jpeg",
            var mime => mime
        };

        if (!string.IsNullOrEmpty(baseMime) && AllowedImageMimeTypes.Contains(baseMime))
            return baseMime;

        var extension = Path.GetExtension(fileName ?? string.Empty);
        return AllowedImageExtensions.TryGetValue(extension, out var mapped) ? mapped : null;
    }

    public static string? NormalizeAudioMimeType(string? contentType, string? fileName)
    {
        var baseMime = ExtractBaseMimeType(contentType) switch
        {
            "audio/x-m4a" or "audio/m4a" or "video/mp4" => "audio/mp4",
            "video/webm" => "audio/webm",
            "audio/mp3" or "audio/x-mpeg" => "audio/mpeg",
            "audio/x-wav" or "audio/wave" or "audio/vnd.wave" => "audio/wav",
            "audio/opus" or "application/ogg" => "audio/ogg",
            var mime => mime
        };

        if (!string.IsNullOrEmpty(baseMime) && AllowedAudioMimeTypes.Contains(baseMime))
            return baseMime;

        var extension = Path.GetExtension(fileName ?? string.Empty);
        return AllowedAudioExtensions.TryGetValue(extension, out var mapped) ? mapped : null;
    }

    public Task<AiShipmentAnalysisResult> AnalyzeShipmentTextAsync(string userText, CancellationToken ct = default)
        => AnalyzeShipmentAsync(userText, null, null, ct);

    public async Task<AiShipmentAnalysisResult> AnalyzeShipmentAsync(
        string? userText,
        IReadOnlyList<MediaAttachment>? images,
        MediaAttachment? audio,
        CancellationToken ct = default)
    {
        var systemInstruction = """
        Sen İzmir merkezli Velo35 lojistik firmasının çok modlu (metin, görsel ve ses) yapay zeka kargo kabul asistanısın.
        Kullanıcıdan gelen Türkçe metin, fotoğraf(lar) (ürün/paket fotoğrafı, el yazısı adres notu, fatura, ekran görüntüsü veya kargo etiketi) ve/veya Türkçe ses kaydını birlikte analiz edip SADECE geçerli bir JSON nesnesi döndür.

        Geçerli İzmir ilçeleri listesi:
        Konak, Bayraklı, Karşıyaka, Çiğli, Menemen, Aliağa, Buca, Bornova, Kemalpaşa, Karabağlar, Gaziemir, Menderes, Torbalı, Balçova, Narlıdere, Güzelbahçe, Urla, Seferihisar, ADB Havalimanı Kargo Terminali.

        Kurallar:
        1. Görsel varsa üzerindeki tüm yazıları (gönderici, alıcı, telefon, açık adres, ilçe, fatura/sipariş bilgisi, kırılacak veya soğuk zincir ibareleri) dikkatlice oku. Ayrıca fotoğraftaki nesneyi veya paketi görsel olarak değerlendirip içeriği, paket tipini, tahmini ağırlığı ve desiyi gerçekçi belirle.
        2. Ses kaydı varsa Türkçe konuşmayı dikkatlice dinleyip tüm gönderi ayrıntılarını çıkar. Metin, görsel ve ses birlikte verildiyse tüm bilgileri birleştir; çelişki varsa kullanıcının açıkça yazdığı metni önceliklendir.
        3. Gönderi İzmir dışı bir şehre (İstanbul, Ankara, Antalya, yurtdışı vb.) uçakla/hava kargo ile gidecekse districtName değerini kesinlikle "ADB Havalimanı Kargo Terminali" yap ve airCargoDestinationCode alanına 3 harfli IATA kodunu yaz (IST, ESB, AYT vb.). Şehir içi ise airCargoDestinationCode null olsun.
        4. packageType sadece "Envelope" (zarf), "Box" (koli) veya "Pallet" (palet) olabilir.
        5. weightKg veya volumetricWeight (desi) belirtilmediyse içeriğe/görsele göre gerçekçi tahmin yap (ör: zarf 0.2 kg / 0.5 desi, laptop 3 kg / 4 desi). Her iki sayı da 0'dan büyük olsun.
        6. aiCustomerWarning kuralları:
           - Laptop, telefon, monitör, tablet gibi elektronik cihaz varsa (metinde, seste veya görselde): "Elektronik cihazlar sigortasız taşınmaktadır. Darbe emici orijinal paketleme sorumluluğu göndericiye aittir."
           - Cam, porselen, seramik veya kırılgan ürün varsa isFragile true yap ve uygun paketleme uyarısı yaz.
           - İlaç, aşı, medikal soğuk ürün veya bozulabilir gıda varsa isColdChain true yap ve soğuk zincir muhafaza uyarısı yaz.
           - Özel risk yoksa null bırak.
        7. aiOperationNote: Alıcı adı, alıcı telefonu, kapı numarası veya açık adres eksikse (özellikle yalnızca ürün fotoğrafı yüklendiyse) kurye için kısa not düş.
        8. transcribedSummary: Ses kaydı ve/veya görsel gönderildiyse, ses dökümünü ve görselden okunan/görülen temel gönderi bilgilerini 1-2 cümlelik net Türkçe özet olarak yaz. Sadece metin gönderildiyse null bırakabilirsin.

        Beklenen JSON alanları:
        {
          "senderName": "string",
          "senderPhone": "string veya null",
          "recipientName": "string",
          "recipientPhone": "string veya null",
          "districtName": "string",
          "streetAddress": "string",
          "contentDescription": "string",
          "packageType": "Envelope | Box | Pallet",
          "weightKg": 1.0,
          "volumetricWeight": 1.0,
          "isFragile": false,
          "isExpress": false,
          "isColdChain": false,
          "airCargoDestinationCode": "string veya null",
          "aiCustomerWarning": "string veya null",
          "aiOperationNote": "string veya null",
          "transcribedSummary": "string veya null"
        }
        """;

        var parts = new List<object>();

        var promptText = string.IsNullOrWhiteSpace(userText)
            ? "Eklenen görsel ve/veya ses kaydındaki tüm kargo bilgilerini analiz edip yalnızca istenen JSON nesnesini döndür."
            : userText.Trim();
        parts.Add(new { text = promptText });

        if (images != null)
        {
            foreach (var image in images)
            {
                parts.Add(new
                {
                    inline_data = new
                    {
                        mime_type = image.MimeType,
                        data = Convert.ToBase64String(image.Data)
                    }
                });
            }
        }

        if (audio != null)
        {
            parts.Add(new
            {
                inline_data = new
                {
                    mime_type = audio.MimeType,
                    data = Convert.ToBase64String(audio.Data)
                }
            });
        }

        var payload = new
        {
            system_instruction = new
            {
                parts = new[] { new { text = systemInstruction } }
            },
            contents = new[]
            {
                new { parts }
            },
            generationConfig = new
            {
                responseMimeType = "application/json",
                maxOutputTokens = 8192,
                thinkingConfig = new
                {
                    thinkingLevel = "LOW"
                }
            }
        };

        var rawText = await GenerateContentAsync(payload, ct);
        var jsonText = StripMarkdownFences(rawText);

        if (string.IsNullOrWhiteSpace(jsonText))
            throw new Exception("Gemini boş yanıt döndürdü.");

        var result = JsonSerializer.Deserialize<AiShipmentAnalysisResult>(jsonText, JsonOptions);
        return result ?? throw new Exception("Gemini yanıtı kargo modeline çevrilemedi.");
    }

    public async Task<string> TranscribeAudioAsync(MediaAttachment audio, CancellationToken ct = default)
    {
        var systemInstruction = """
        Sen Velo35 kargo platformu için Türkçe konuşma-metin dönüştürme asistanısın.
        Ekli ses kaydındaki insan konuşmasını anlamını bozmadan, doğru Türkçe yazım ve noktalama ile birebir yazıya dök ve SADECE {"text": "..."} biçiminde geçerli JSON döndür.
        Sık geçebilecek yer adları: İzmir, Konak, Bayraklı, Karşıyaka, Bostanlı, Çiğli, Menemen, Aliağa, Buca, Bornova, Kemalpaşa, Karabağlar, Gaziemir, Menderes, Torbalı, Balçova, Narlıdere, Güzelbahçe, Urla, Seferihisar, Adnan Menderes Havalimanı, ADB, İstanbul, Ankara, Antalya.
        Sık geçebilecek terimler: koli, zarf, palet, desi, kilogram, kırılacak, soğuk zincir, ekspres, acil, hava kargo.
        Kural: Ses kaydı sessizse, yalnızca gürültü varsa veya anlaşılır insan konuşması yoksa kesinlikle {"text": ""} döndür; kullanıcı yönergesini asla metin olarak tekrarlama.
        """;

        var payload = new
        {
            system_instruction = new
            {
                parts = new[] { new { text = systemInstruction } }
            },
            contents = new[]
            {
                new
                {
                    parts = new object[]
                    {
                        new
                        {
                            inline_data = new
                            {
                                mime_type = audio.MimeType,
                                data = Convert.ToBase64String(audio.Data)
                            }
                        },
                        new { text = "Yukarıdaki ses kaydının Türkçe dökümünü JSON olarak ver." }
                    }
                }
            },
            generationConfig = new
            {
                responseMimeType = "application/json",
                maxOutputTokens = 2048,
                thinkingConfig = new
                {
                    thinkingLevel = "LOW"
                }
            }
        };

        var rawText = await GenerateContentAsync(payload, ct);
        var jsonText = StripMarkdownFences(rawText);
        if (string.IsNullOrWhiteSpace(jsonText))
            return string.Empty;

        using var doc = JsonDocument.Parse(jsonText);
        if (doc.RootElement.TryGetProperty("text", out var textElement) && textElement.ValueKind == JsonValueKind.String)
            return (textElement.GetString() ?? string.Empty).Trim();

        return string.Empty;
    }

    private async Task<string> GenerateContentAsync(object payload, CancellationToken ct)
    {
        var apiKey = _config["Gemini:ApiKey"];
        if (string.IsNullOrWhiteSpace(apiKey))
            throw new InvalidOperationException("Gemini API anahtarı yapılandırma dosyasında tanımlı değil.");

        var model = string.IsNullOrWhiteSpace(_config["Gemini:Model"])
            ? DefaultModel
            : _config["Gemini:Model"]!.Trim();

        var url = $"https://generativelanguage.googleapis.com/v1beta/models/{Uri.EscapeDataString(model)}:generateContent?key={Uri.EscapeDataString(apiKey)}";
        using var content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");
        using var response = await _httpClient.PostAsync(url, content, ct);
        var responseString = await response.Content.ReadAsStringAsync(ct);

        if (!response.IsSuccessStatusCode)
            throw new Exception($"Gemini API hatası ({(int)response.StatusCode} {response.StatusCode}): {responseString}");

        return ExtractResponseText(responseString);
    }

    private static string ExtractResponseText(string responseString)
    {
        using var doc = JsonDocument.Parse(responseString);
        var root = doc.RootElement;

        if (!root.TryGetProperty("candidates", out var candidates) || candidates.GetArrayLength() == 0)
        {
            if (root.TryGetProperty("promptFeedback", out var feedback) &&
                feedback.TryGetProperty("blockReason", out var reason))
            {
                throw new Exception($"İstek Gemini güvenlik filtresi tarafından engellendi: {reason.GetString()}");
            }
            return string.Empty;
        }

        var firstCandidate = candidates[0];
        if (!firstCandidate.TryGetProperty("content", out var contentElement) ||
            !contentElement.TryGetProperty("parts", out var partsElement) ||
            partsElement.GetArrayLength() == 0)
        {
            return string.Empty;
        }

        var normalParts = new StringBuilder();
        string? fallbackText = null;

        foreach (var part in partsElement.EnumerateArray())
        {
            if (!part.TryGetProperty("text", out var textElement))
                continue;

            var piece = textElement.GetString();
            if (string.IsNullOrEmpty(piece))
                continue;

            fallbackText ??= piece;

            if (part.TryGetProperty("thought", out var thoughtElement) && thoughtElement.ValueKind == JsonValueKind.True)
                continue;

            normalParts.Append(piece);
        }

        return normalParts.Length > 0 ? normalParts.ToString() : (fallbackText ?? string.Empty);
    }

    private static string StripMarkdownFences(string raw)
    {
        var trimmed = raw.Trim();
        if (trimmed.StartsWith("```", StringComparison.Ordinal))
        {
            var firstNewLine = trimmed.IndexOf('\n');
            if (firstNewLine >= 0)
                trimmed = trimmed[(firstNewLine + 1)..];

            var lastFence = trimmed.LastIndexOf("```", StringComparison.Ordinal);
            if (lastFence >= 0)
                trimmed = trimmed[..lastFence];
        }

        return trimmed.Trim();
    }

    private static string ExtractBaseMimeType(string? contentType)
    {
        if (string.IsNullOrWhiteSpace(contentType))
            return string.Empty;

        var semicolonIndex = contentType.IndexOf(';');
        return (semicolonIndex >= 0 ? contentType[..semicolonIndex] : contentType).Trim().ToLowerInvariant();
    }
}
