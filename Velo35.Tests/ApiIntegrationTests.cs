using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Xunit;

namespace Velo35.Tests;

public class Velo35ApiFactory : WebApplicationFactory<Program>, IDisposable
{
    private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"velo35-tests-{Guid.NewGuid():N}.db");

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Development");
        // UseSetting runs BEFORE Program.cs reads builder.Configuration, guaranteeing 100% isolated temp SQLite DB per factory
        builder.UseSetting("ConnectionStrings:DefaultConnection", $"Data Source={_dbPath}");
        builder.UseSetting("Email:BrevoApiKey", "");
        builder.UseSetting("OpenRouteService:ApiKey", "");
        builder.UseSetting("Gemini:ApiKey", "");
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        foreach (var ext in new[] { "", "-wal", "-shm" })
        {
            try
            {
                if (File.Exists(_dbPath + ext))
                    File.Delete(_dbPath + ext);
            }
            catch
            {
                // Best-effort cleanup of temp SQLite file on Windows
            }
        }
    }
}

public static class TestApiHelpers
{
    public static async Task<string> LoginAsync(HttpClient client, string email, string password)
    {
        var resp = await client.PostAsJsonAsync("/api/auth/login", new { email, password });
        resp.EnsureSuccessStatusCode();
        var doc = await resp.Content.ReadFromJsonAsync<JsonElement>();
        return doc.GetProperty("token").GetString()!;
    }

    public static HttpRequestMessage Authed(HttpMethod method, string url, string token, object? body = null)
    {
        var req = new HttpRequestMessage(method, url);
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        if (body != null)
            req.Content = JsonContent.Create(body);
        return req;
    }

    public static async Task<JsonElement> CreateStaffShipmentAsync(
        HttpClient client,
        string staffToken,
        int districtId = 3,
        string content = "Kitap kolisi",
        string packageType = "Box",
        double weightKg = 2,
        double volumetricWeight = 2,
        bool isFragile = false,
        bool isExpress = false,
        bool isColdChain = false,
        bool isDoorPickup = false,
        int? originDistrictId = null,
        string? pickupAddress = null,
        string? airCargoDestinationCode = null,
        string streetAddress = "Bostanlı Mah. 50 Sk. No: 12")
    {
        var resp = await client.SendAsync(Authed(HttpMethod.Post, "/api/shipments/manual/staff", staffToken, new
        {
            senderName = "Test Gönderici",
            senderPhone = "0532 222 33 44",
            recipientName = "Test Alıcı",
            recipientPhone = "0544 555 66 77",
            recipientEmail = "velo35lojistik@outlook.com",
            districtId,
            airCargoDestinationCode,
            streetAddress,
            contentDescription = content,
            packageType,
            weightKg,
            volumetricWeight,
            isFragile,
            isExpress,
            isColdChain,
            isDoorPickup,
            originDistrictId,
            pickupAddress
        }));
        resp.EnsureSuccessStatusCode();
        return await resp.Content.ReadFromJsonAsync<JsonElement>();
    }
}

public class ApiIntegrationTests : IClassFixture<Velo35ApiFactory>
{
    private readonly Velo35ApiFactory _factory;

    public ApiIntegrationTests(Velo35ApiFactory factory)
    {
        _factory = factory;
    }

    [Fact]
    public async Task HealthEndpoint_ReturnsOk_AndSecurityHeaders()
    {
        using var client = _factory.CreateClient();
        var resp = await client.GetAsync("/health");

        Assert.Equal(HttpStatusCode.OK, resp.StatusCode);
        Assert.True(resp.Headers.Contains("Content-Security-Policy"));
        Assert.Equal("DENY", resp.Headers.GetValues("X-Frame-Options").Single());
        Assert.Equal("nosniff", resp.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.True(resp.Headers.Contains("Referrer-Policy"));
    }

    [Fact]
    public async Task Fleet_Seeds16Vehicles_AndValidatesCreateVehicle()
    {
        using var client = _factory.CreateClient();
        var adminToken = await TestApiHelpers.LoginAsync(client, "admin@velo35.com", "Admin123!");

        var resp = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Get, "/api/vehicles", adminToken));
        resp.EnsureSuccessStatusCode();
        var vehicles = await resp.Content.ReadFromJsonAsync<JsonElement>();

        Assert.Equal(16, vehicles.GetArrayLength());
        var secureCount = vehicles.EnumerateArray()
            .Count(v => v.GetProperty("type").GetString() == "SecureCourier" &&
                        v.GetProperty("makeModel").GetString() == "Ford Transit Courier" &&
                        v.GetProperty("capacityKg").GetDouble() == 500);
        Assert.Equal(4, secureCount);

        var badEnum = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/vehicles", adminToken, new
        {
            licensePlate = "35 BAD 01", makeModel = "Test", type = "99", capacityKg = 500, hasColdChain = false
        }));
        Assert.Equal(HttpStatusCode.BadRequest, badEnum.StatusCode);

        var dupPlate = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/vehicles", adminToken, new
        {
            licensePlate = "35 VLO 001", makeModel = "Honda", type = "Motorcycle", capacityKg = 25, hasColdChain = false
        }));
        Assert.Equal(HttpStatusCode.BadRequest, dupPlate.StatusCode);
    }

    [Fact]
    public async Task Rbac_UnauthenticatedReturns401_AndStaffForbiddenFromAdminActions()
    {
        using var client = _factory.CreateClient();
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/shipments")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/vehicles")).StatusCode);

        var staffToken = await TestApiHelpers.LoginAsync(client, "personel@velo35.com", "Personel123!");
        var gun = await TestApiHelpers.CreateStaffShipmentAsync(client, staffToken, content: "Ruhsatlı Glock 17 tabanca");
        var gunId = gun.GetProperty("id").GetInt32();

        Assert.Equal(HttpStatusCode.Forbidden, (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, $"/api/shipments/{gunId}/approve", staffToken))).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Delete, $"/api/shipments/{gunId}", staffToken))).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/vehicles", staffToken, new { licensePlate = "35 STF 99", makeModel = "X", type = "Van", capacityKg = 500, hasColdChain = false }))).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/auth/staff", staffToken, new { fullName = "X", email = "x@velo35.com", password = "User123!", role = "Staff" }))).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/shipments/ai/admin-test", staffToken))).StatusCode);
    }

    [Fact]
    public async Task LiveJwtRevocation_DeletedStaffTokenImmediatelyReturns401()
    {
        using var client = _factory.CreateClient();
        var adminToken = await TestApiHelpers.LoginAsync(client, "admin@velo35.com", "Admin123!");

        var createResp = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/auth/staff", adminToken, new
        {
            fullName = "Geçici Personel",
            email = "temp.revoke@velo35.com",
            password = "User123!",
            role = "Staff"
        }));
        createResp.EnsureSuccessStatusCode();
        var created = await createResp.Content.ReadFromJsonAsync<JsonElement>();
        var userId = created.GetProperty("id").GetInt32();

        var tempToken = await TestApiHelpers.LoginAsync(client, "temp.revoke@velo35.com", "User123!");
        Assert.Equal(HttpStatusCode.OK, (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Get, "/api/auth/me", tempToken))).StatusCode);

        var deleteResp = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Delete, $"/api/auth/staff/{userId}", adminToken));
        deleteResp.EnsureSuccessStatusCode();

        // Same unexpired JWT MUST now be rejected immediately
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Get, "/api/auth/me", tempToken))).StatusCode);
    }

    [Fact]
    public async Task BriefAudio_Returns503BrowserFallbackWhenAzureSpeechNotConfigured()
    {
        using var client = _factory.CreateClient();
        var adminToken = await TestApiHelpers.LoginAsync(client, "admin@velo35.com", "Admin123!");
        var staffToken = await TestApiHelpers.LoginAsync(client, "personel@velo35.com", "Personel123!");

        var parcel = await TestApiHelpers.CreateStaffShipmentAsync(client, staffToken, content: "Evrak paketi");
        var routeResp = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/routes", adminToken, new
        {
            shipmentIds = new[] { parcel.GetProperty("id").GetInt32() },
            includeAiBrief = false
        }));
        routeResp.EnsureSuccessStatusCode();
        var routeId = (await routeResp.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetInt32();

        var audioResp = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Get, $"/api/routes/{routeId}/brief-audio", adminToken));
        Assert.Equal(HttpStatusCode.ServiceUnavailable, audioResp.StatusCode);
        var payload = await audioResp.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("browser", payload.GetProperty("fallback").GetString());
    }
}
