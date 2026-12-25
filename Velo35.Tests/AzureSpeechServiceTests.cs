using Velo35.Services;
using Xunit;

namespace Velo35.Tests;

public class AzureSpeechServiceTests
{
    [Fact]
    public void BuildSsml_MultilingualVoice_WrapsTurkishLangAndEscapesXml()
    {
        var ssml = AzureSpeechService.BuildSsml(
            "en-US-AvaMultilingualNeural",
            "Konak & Karşıyaka <test> \"devir\"");

        Assert.Contains("xmlns=\"http://www.w3.org/2001/10/synthesis\"", ssml);
        Assert.Contains("xml:lang=\"tr-TR\"", ssml);
        Assert.Contains("<voice name=\"en-US-AvaMultilingualNeural\">", ssml);
        Assert.Contains("<lang xml:lang=\"tr-TR\"><prosody rate=\"+3%\">", ssml);
        Assert.Contains("Konak &amp; Karşıyaka &lt;test&gt; &quot;devir&quot;", ssml);
    }

    [Fact]
    public void BuildSsml_NativeTurkishVoice_OmitsRedundantLangWrapper()
    {
        var ssml = AzureSpeechService.BuildSsml(
            "tr-TR-AhmetNeural",
            "İyi yolculuklar.");

        Assert.Contains("xmlns=\"http://www.w3.org/2001/10/synthesis\"", ssml);
        Assert.Contains("<voice xml:lang=\"tr-TR\" name=\"tr-TR-AhmetNeural\">", ssml);
        Assert.DoesNotContain("<lang xml:lang=\"tr-TR\">", ssml);
        Assert.Contains("<prosody rate=\"+3%\">İyi yolculuklar.</prosody>", ssml);
    }

    [Fact]
    public void FormatForSpeech_NormalizesLogisticsAbbreviations()
    {
        var formatted = AzureSpeechService.FormatForSpeech("6136/2521 ADB 5 kg · 12 km; 20 dk");

        Assert.Equal(
            "6136 ve 2521 sayılı Adnan Menderes Havalimanı 5 kilogram ,  12 kilometre,  20 dakika",
            formatted);
    }

    [Fact]
    public void FormatForSpeech_PreventsDoubleHavalimaniAndNormalizesHubAndPin()
    {
        var formatted = AzureSpeechService.FormatForSpeech(
            "Konak Hub çıkışlı; ADB Havalimanı Kargo Terminali devri, teslimat PIN'i gerekmez. ADB çıkışı, PIN kodu.");

        Assert.Equal(
            "Konak merkez çıkışlı,  Adnan Menderes Havalimanı Kargo Terminali devri, teslimat pini gerekmez. Adnan Menderes Havalimanı çıkışı, pin kodu.",
            formatted);
        Assert.DoesNotContain("Havalimanı Havalimanı", formatted);
    }

    [Fact]
    public void GeminiTts_ParseSampleRateFromMime_ExtractsRateOrDefaults()
    {
        Assert.Equal(24000, GeminiTtsService.ParseSampleRateFromMime(null));
        Assert.Equal(24000, GeminiTtsService.ParseSampleRateFromMime("audio/L16;codec=pcm;rate=24000"));
        Assert.Equal(16000, GeminiTtsService.ParseSampleRateFromMime("audio/pcm; rate=16000"));
        Assert.Equal(24000, GeminiTtsService.ParseSampleRateFromMime("audio/L16;rate=invalid"));
    }

    [Fact]
    public void GeminiTts_WrapPcmAsWav_ProducesValidRiffHeader()
    {
        var pcm = new byte[100];
        var wav = GeminiTtsService.WrapPcmAsWav(pcm, sampleRate: 24000);

        Assert.Equal(144, wav.Length);
        Assert.Equal("RIFF", System.Text.Encoding.ASCII.GetString(wav, 0, 4));
        Assert.Equal("WAVE", System.Text.Encoding.ASCII.GetString(wav, 8, 4));
        Assert.Equal("fmt ", System.Text.Encoding.ASCII.GetString(wav, 12, 4));
        Assert.Equal(24000, BitConverter.ToInt32(wav, 24));
        Assert.Equal("data", System.Text.Encoding.ASCII.GetString(wav, 36, 4));
        Assert.Equal(100, BitConverter.ToInt32(wav, 40));
    }
}
