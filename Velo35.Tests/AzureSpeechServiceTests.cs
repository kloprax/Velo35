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
}
