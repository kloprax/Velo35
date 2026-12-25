using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Velo35.Services;

/// <summary>
/// Synthesizes calm, natural Turkish speech via Gemini TTS REST API (default: gemini-3.8-flash-lite-tts / Vindemiatrix).
/// Uses a bounded 64-entry SHA-256 in-memory cache so repeated playback consumes zero extra quota.
/// </summary>
public class GeminiTtsService
{
    private const string DefaultModel = "gemini-3.8-flash-lite-tts";
    private const string FallbackModel = "gemini-3.8-flash-tts";
    private const string DefaultVoiceName = "Vindemiatrix";
    private const int DefaultSampleRate = 24000;
    private const int MaxCacheEntries = 64;

    private readonly HttpClient _httpClient;
    private readonly IConfiguration _config;
    private readonly ILogger<GeminiTtsService> _logger;
    private readonly ConcurrentDictionary<string, (byte[] Bytes, string ContentType)> _audioCache = new();
    private readonly ConcurrentQueue<string> _cacheOrder = new();

    public GeminiTtsService(HttpClient httpClient, IConfiguration config, ILogger<GeminiTtsService> logger)
    {
        _httpClient = httpClient;
        _config = config;
        _logger = logger;
    }

    public bool IsConfigured => !string.IsNullOrWhiteSpace(GetApiKey());

    public async Task<(byte[] Bytes, string ContentType)?> SynthesizeTurkishAudioAsync(string text, CancellationToken ct = default)
    {
        if (!IsConfigured || string.IsNullOrWhiteSpace(text))
            return null;

        var normalized = AzureSpeechService.FormatForSpeech(text);
        if (string.IsNullOrWhiteSpace(normalized))
            return null;

        var primaryModel = GetModel();
        var voice = GetVoiceName();
        var cacheKey = ComputeCacheKey(primaryModel, voice, normalized);
        if (_audioCache.TryGetValue(cacheKey, out var cached))
            return cached;

        var result = await RequestAudioAsync(primaryModel, voice, normalized, ct);
        if (result == null && string.Equals(primaryModel, DefaultModel, StringComparison.OrdinalIgnoreCase))
        {
            _logger.LogInformation("Gemini TTS primary model ({Model}) failed; trying fallback model ({Fallback}).", primaryModel, FallbackModel);
            result = await RequestAudioAsync(FallbackModel, voice, normalized, ct);
        }

        if (result == null)
            return null;

        CacheAudio(cacheKey, result.Value);
        return result;
    }

    private async Task<(byte[] Bytes, string ContentType)?> RequestAudioAsync(string model, string voice, string text, CancellationToken ct)
    {
        var apiKey = GetApiKey()!;
        var url = $"https://generativelanguage.googleapis.com/v1beta/models/{Uri.EscapeDataString(model)}:generateContent?key={Uri.EscapeDataString(apiKey)}";

        var payload = new
        {
            contents = new[]
            {
                new
                {
                    parts = new[] { new { text } }
                }
            },
            generationConfig = new
            {
                responseModalities = new[] { "AUDIO" },
                speechConfig = new
                {
                    voiceConfig = new
                    {
                        prebuiltVoiceConfig = new { voiceName = voice }
                    }
                }
            }
        };

        try
        {
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeoutCts.CancelAfter(TimeSpan.FromSeconds(20));

            using var request = new HttpRequestMessage(HttpMethod.Post, url)
            {
                Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json")
            };

            using var response = await _httpClient.SendAsync(request, timeoutCts.Token);
            if (!response.IsSuccessStatusCode)
            {
                var errSnippet = await response.Content.ReadAsStringAsync(timeoutCts.Token);
                if (errSnippet.Length > 200) errSnippet = errSnippet[..200];
                _logger.LogWarning("Gemini TTS ({Model}/{Voice}) failed ({StatusCode}): {Error}", model, voice, (int)response.StatusCode, errSnippet);
                return null;
            }

            var json = await response.Content.ReadAsStringAsync(timeoutCts.Token);
            using var doc = JsonDocument.Parse(json);
            if (!doc.RootElement.TryGetProperty("candidates", out var candidates) ||
                candidates.GetArrayLength() == 0 ||
                !candidates[0].TryGetProperty("content", out var content) ||
                !content.TryGetProperty("parts", out var parts) ||
                parts.GetArrayLength() == 0 ||
                !parts[0].TryGetProperty("inlineData", out var inlineData) ||
                !inlineData.TryGetProperty("data", out var dataProp))
            {
                _logger.LogWarning("Gemini TTS ({Model}/{Voice}) returned no inline audio data.", model, voice);
                return null;
            }

            var base64 = dataProp.GetString();
            if (string.IsNullOrWhiteSpace(base64))
                return null;

            var mime = inlineData.TryGetProperty("mimeType", out var mimeProp)
                ? mimeProp.GetString() ?? "audio/L16;rate=24000"
                : "audio/L16;rate=24000";

            var rawBytes = Convert.FromBase64String(base64);
            if (rawBytes.Length == 0)
                return null;

            if (mime.Contains("wav", StringComparison.OrdinalIgnoreCase))
                return (rawBytes, "audio/wav");

            if (mime.Contains("mpeg", StringComparison.OrdinalIgnoreCase) || mime.Contains("mp3", StringComparison.OrdinalIgnoreCase))
                return (rawBytes, "audio/mpeg");

            var sampleRate = ParseSampleRateFromMime(mime);
            var wavBytes = WrapPcmAsWav(rawBytes, sampleRate);
            return (wavBytes, "audio/wav");
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Gemini TTS ({Model}/{Voice}) request error.", model, voice);
            return null;
        }
    }

    internal static int ParseSampleRateFromMime(string? mimeType)
    {
        if (string.IsNullOrWhiteSpace(mimeType))
            return DefaultSampleRate;

        var match = Regex.Match(mimeType, @"rate\s*=\s*(\d+)", RegexOptions.IgnoreCase);
        return match.Success && int.TryParse(match.Groups[1].Value, out var rate) && rate >= 8000 && rate <= 96000
            ? rate
            : DefaultSampleRate;
    }

    internal static byte[] WrapPcmAsWav(byte[] pcmBytes, int sampleRate = DefaultSampleRate, short channels = 1, short bitsPerSample = 16)
    {
        var byteRate = sampleRate * channels * (bitsPerSample / 8);
        var blockAlign = (short)(channels * (bitsPerSample / 8));

        using var ms = new MemoryStream(44 + pcmBytes.Length);
        using var bw = new BinaryWriter(ms, Encoding.ASCII, leaveOpen: true);
        bw.Write(Encoding.ASCII.GetBytes("RIFF"));
        bw.Write(36 + pcmBytes.Length);
        bw.Write(Encoding.ASCII.GetBytes("WAVE"));
        bw.Write(Encoding.ASCII.GetBytes("fmt "));
        bw.Write(16);
        bw.Write((short)1); // PCM
        bw.Write(channels);
        bw.Write(sampleRate);
        bw.Write(byteRate);
        bw.Write(blockAlign);
        bw.Write(bitsPerSample);
        bw.Write(Encoding.ASCII.GetBytes("data"));
        bw.Write(pcmBytes.Length);
        bw.Write(pcmBytes);
        bw.Flush();
        return ms.ToArray();
    }

    private void CacheAudio(string key, (byte[] Bytes, string ContentType) item)
    {
        if (_audioCache.TryAdd(key, item))
        {
            _cacheOrder.Enqueue(key);
            while (_audioCache.Count > MaxCacheEntries && _cacheOrder.TryDequeue(out var oldest))
                _audioCache.TryRemove(oldest, out _);
        }
    }

    private static string ComputeCacheKey(string model, string voice, string text)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes($"{model}|{voice}|{text}"));
        return Convert.ToHexString(hash);
    }

    private string? GetApiKey() => _config["Gemini:ApiKey"]?.Trim();

    private string GetModel()
    {
        var configured = _config["GeminiTts:Model"]?.Trim();
        return string.IsNullOrWhiteSpace(configured) ? DefaultModel : configured;
    }

    private string GetVoiceName()
    {
        var configured = _config["GeminiTts:VoiceName"]?.Trim();
        return string.IsNullOrWhiteSpace(configured) ? DefaultVoiceName : configured;
    }
}
