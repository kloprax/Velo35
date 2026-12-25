using System.Collections.Concurrent;
using System.Security;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Velo35.Services;

/// <summary>
/// Synthesizes calm, clear Turkish neural speech (default: en-US-AvaMultilingualNeural) via Azure AI Speech REST API.
/// Uses a bounded in-memory MP3 cache so repeated briefing playback consumes zero extra quota.
/// </summary>
public class AzureSpeechService
{
    private const string DefaultRegion = "westeurope";
    private const string DefaultVoiceName = "en-US-AvaMultilingualNeural";
    private const string OutputFormat = "audio-24khz-48kbitrate-mono-mp3";
    private const int MaxCacheEntries = 64;

    private readonly HttpClient _httpClient;
    private readonly IConfiguration _config;
    private readonly ILogger<AzureSpeechService> _logger;
    private readonly ConcurrentDictionary<string, byte[]> _audioCache = new();
    private readonly ConcurrentQueue<string> _cacheOrder = new();

    public AzureSpeechService(HttpClient httpClient, IConfiguration config, ILogger<AzureSpeechService> logger)
    {
        _httpClient = httpClient;
        _config = config;
        _logger = logger;
    }

    public bool IsConfigured =>
        !string.IsNullOrWhiteSpace(GetKey()) && !string.IsNullOrWhiteSpace(GetRegion());

    public async Task<byte[]?> SynthesizeTurkishMp3Async(string text, CancellationToken ct = default)
    {
        if (!IsConfigured || string.IsNullOrWhiteSpace(text))
            return null;

        var normalized = FormatForSpeech(text);
        if (string.IsNullOrWhiteSpace(normalized))
            return null;

        var voice = GetVoiceName();
        var cacheKey = ComputeCacheKey(voice, normalized);
        if (_audioCache.TryGetValue(cacheKey, out var cached))
            return cached;

        var region = GetRegion();
        var endpoint = $"https://{region}.tts.speech.microsoft.com/cognitiveservices/v1";
        var ssml = BuildSsml(voice, normalized);

        try
        {
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeoutCts.CancelAfter(TimeSpan.FromSeconds(10));

            using var request = new HttpRequestMessage(HttpMethod.Post, endpoint)
            {
                Content = new StringContent(ssml, Encoding.UTF8, "application/ssml+xml")
            };
            request.Headers.TryAddWithoutValidation("Ocp-Apim-Subscription-Key", GetKey());
            request.Headers.TryAddWithoutValidation("X-Microsoft-OutputFormat", OutputFormat);
            request.Headers.TryAddWithoutValidation("User-Agent", "Velo35");

            using var response = await _httpClient.SendAsync(request, timeoutCts.Token);
            if (!response.IsSuccessStatusCode)
            {
                var errSnippet = await response.Content.ReadAsStringAsync(timeoutCts.Token);
                if (errSnippet.Length > 200) errSnippet = errSnippet[..200];
                _logger.LogWarning("Azure Speech TTS failed ({StatusCode}): {Error}", (int)response.StatusCode, errSnippet);
                return null;
            }

            var audioBytes = await response.Content.ReadAsByteArrayAsync(timeoutCts.Token);
            if (audioBytes.Length == 0)
                return null;

            CacheAudio(cacheKey, audioBytes);
            return audioBytes;
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Azure Speech TTS request error; falling back to browser voice.");
            return null;
        }
    }

    internal static string BuildSsml(string voice, string normalizedText)
    {
        var escapedVoice = SecurityElement.Escape(voice.Trim()) ?? string.Empty;
        var escapedText = SecurityElement.Escape(normalizedText) ?? normalizedText;

        if (voice.Trim().StartsWith("tr-TR-", StringComparison.OrdinalIgnoreCase))
        {
            return $"""
                <speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="tr-TR">
                  <voice xml:lang="tr-TR" name="{escapedVoice}">
                    <prosody rate="+3%">{escapedText}</prosody>
                  </voice>
                </speak>
                """;
        }

        return $"""
            <speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="tr-TR">
              <voice name="{escapedVoice}">
                <lang xml:lang="tr-TR"><prosody rate="+3%">{escapedText}</prosody></lang>
              </voice>
            </speak>
            """;
    }

    internal static string FormatForSpeech(string text)
    {
        var result = text.Trim()
            .Replace("6136/2521", "6136 ve 2521 sayılı", StringComparison.Ordinal)
            .Replace(" kg", " kilogram", StringComparison.OrdinalIgnoreCase)
            .Replace(" km", " kilometre", StringComparison.OrdinalIgnoreCase)
            .Replace(" dk", " dakika", StringComparison.OrdinalIgnoreCase)
            .Replace("·", ", ", StringComparison.Ordinal)
            .Replace(";", ", ", StringComparison.Ordinal);

        result = Regex.Replace(result, @"\bADB\s+Havalimanı\b", "Adnan Menderes Havalimanı", RegexOptions.IgnoreCase);
        result = Regex.Replace(result, @"\bADB\b", "Adnan Menderes Havalimanı", RegexOptions.IgnoreCase);
        result = Regex.Replace(result, @"Adnan Menderes Havalimanı(\s+Havalimanı)+", "Adnan Menderes Havalimanı", RegexOptions.IgnoreCase);
        result = Regex.Replace(result, @"\bHub\b", "merkez", RegexOptions.IgnoreCase);
        result = Regex.Replace(result, @"\bPIN['’]ini\b", "pinini", RegexOptions.IgnoreCase);
        result = Regex.Replace(result, @"\bPIN['’]i\b", "pini", RegexOptions.IgnoreCase);
        result = Regex.Replace(result, @"\bPIN\b", "pin", RegexOptions.IgnoreCase);

        return result;
    }

    private void CacheAudio(string key, byte[] bytes)
    {
        if (_audioCache.TryAdd(key, bytes))
        {
            _cacheOrder.Enqueue(key);
            while (_audioCache.Count > MaxCacheEntries && _cacheOrder.TryDequeue(out var oldest))
                _audioCache.TryRemove(oldest, out _);
        }
    }

    private static string ComputeCacheKey(string voice, string text)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes($"{voice}|{text}"));
        return Convert.ToHexString(hash);
    }

    private string? GetKey() => _config["AzureSpeech:Key"]?.Trim();

    private string GetRegion()
    {
        var configured = _config["AzureSpeech:Region"]?.Trim();
        return string.IsNullOrWhiteSpace(configured) ? DefaultRegion : configured;
    }

    private string GetVoiceName()
    {
        var configured = _config["AzureSpeech:VoiceName"]?.Trim();
        return string.IsNullOrWhiteSpace(configured) ? DefaultVoiceName : configured;
    }
}
