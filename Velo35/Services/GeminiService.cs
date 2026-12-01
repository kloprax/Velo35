using System.Text;
using System.Text.Json;
using Velo35.DTOs;

namespace Velo35.Services;

public class GeminiService
{
    private readonly HttpClient _httpClient;
    private readonly IConfiguration _config;
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNameCaseInsensitive = true
    };

    public GeminiService(HttpClient httpClient, IConfiguration config)
    {
        _httpClient = httpClient;
        _config = config;
    }

    public async Task<AiKargoAnalizSonucu> KargoMetniAnalizEtAsync(string kullaniciMetni)
    {
        var apiKey = _config["Gemini:ApiKey"];
        if (string.IsNullOrWhiteSpace(apiKey))
            throw new InvalidOperationException("Gemini API anahtarı appsettings.json içinde tanımlı değil.");

        var sistemTalimati = """
        Sen İzmir merkezli Velo35 lojistik firmasının yapay zeka kargo kabul asistanısın.
        Kullanıcının serbest Türkçe metnini analiz edip SADECE geçerli bir JSON nesnesi döndür.

        Geçerli İzmir ilçeleri listesi:
        Konak, Bayraklı, Karşıyaka, Çiğli, Menemen, Aliağa, Buca, Bornova, Kemalpaşa, Karabağlar, Gaziemir, Menderes, Torbalı, Balçova, Narlıdere, Güzelbahçe, Urla, Seferihisar, ADB Havalimanı Kargo Terminali.

        Kurallar:
        1. Gönderi İzmir dışı bir şehre (İstanbul, Ankara, Antalya, yurtdışı vb.) uçakla/hava kargo ile gidecekse IlceAdi değerini kesinlikle "ADB Havalimanı Kargo Terminali" yap ve HavaKargoVarisKodu alanına 3 harfli IATA kodunu yaz (IST, ESB, AYT, ADB dışı uygun kod). Şehir içi ise HavaKargoVarisKodu null olsun.
        2. PaketTipi sadece "Zarf", "Koli" veya "Palet" olabilir.
        3. Ağırlık veya desi belirtilmediyse içeriğe göre gerçekçi tahmin yap (ör: zarf 0.2 kg / 0.5 desi, laptop 3 kg / 4 desi).
        4. AiMusteriUyarisi kuralları:
           - Laptop, telefon, monitör gibi elektronik cihaz varsa: "Elektronik cihazlar sigortasız taşınmaktadır. Darbe emici orijinal paketleme sorumluluğu göndericiye aittir."
           - Cam, porselen, seramik varsa kırılacak işaretleyip uygun paketleme uyarısı yaz.
           - İlaç, aşı, bozulabilir gıda varsa SogukZincirMi true yap ve soğuk zincir muhafaza uyarısı yaz.
           - Özel risk yoksa null bırak.
        5. AiOperasyonNotu: Alıcı telefonu, kapı numarası veya açık adres eksikse kurye için kısa not düş (örn: "Alıcı telefonu eksik, teslimat öncesi iletişime geçilmeli").

        Beklenen JSON alanları:
        {
          "gondericiAd": "string",
          "gondericiTelefon": "string veya null",
          "aliciAd": "string",
          "aliciTelefon": "string veya null",
          "ilceAdi": "string",
          "acikAdres": "string",
          "icerikAciklamasi": "string",
          "paketTipi": "Zarf | Koli | Palet",
          "agirlikKg": 1.0,
          "desi": 1.0,
          "kirilacakMi": false,
          "ekspresMi": false,
          "sogukZincirMi": false,
          "havaKargoVarisKodu": "string veya null",
          "aiMusteriUyarisi": "string veya null",
          "aiOperasyonNotu": "string veya null"
        }
        """;

        var payload = new
        {
            system_instruction = new
            {
                parts = new[] { new { text = sistemTalimati } }
            },
            contents = new[]
            {
                new
                {
                    parts = new[] { new { text = kullaniciMetni } }
                }
            },
            generationConfig = new
            {
                responseMimeType = "application/json",
                maxOutputTokens = 8192, // Düşünme tokenları dahil olduğu için yüksek tutulmalı
                thinkingConfig = new
                {
                    thinkingLevel = "LOW" // En düşük gecikme ve maliyet için (0 yapılamaz)
                }
            }

        };

        var url = $"https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key={apiKey}";
        var content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");

        var response = await _httpClient.PostAsync(url, content);
        var responseString = await response.Content.ReadAsStringAsync();

        if (!response.IsSuccessStatusCode)
            throw new Exception($"Gemini API hatası ({response.StatusCode}): {responseString}");

        using var doc = JsonDocument.Parse(responseString);
        var jsonText = doc.RootElement
            .GetProperty("candidates")[0]
            .GetProperty("content")
            .GetProperty("parts")[0]
            .GetProperty("text")
            .GetString();

        if (string.IsNullOrWhiteSpace(jsonText))
            throw new Exception("Gemini boş yanıt döndürdü.");

        var sonuc = JsonSerializer.Deserialize<AiKargoAnalizSonucu>(jsonText, JsonOptions);
        return sonuc ?? throw new Exception("Gemini yanıtı Kargo modeline çevrilemedi.");
    }
}