using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Velo35.Controllers;
using Velo35.Data;
using Xunit;

namespace Velo35.Tests;

public class OtpAndDeliveryLifecycleTests : IClassFixture<Velo35ApiFactory>
{
    private readonly Velo35ApiFactory _factory;

    public OtpAndDeliveryLifecycleTests(Velo35ApiFactory factory)
    {
        _factory = factory;
    }

    [Fact]
    public async Task HighSecurityOtpLifecycle_EnforcesCooldownLockoutAndSanitizedUnlock()
    {
        using var client = _factory.CreateClient();
        var adminToken = await TestApiHelpers.LoginAsync(client, "admin@velo35.com", "Admin123!");
        var staffToken = await TestApiHelpers.LoginAsync(client, "personel@velo35.com", "Personel123!");

        // Normal parcel rejects OTP request
        var normal = await TestApiHelpers.CreateStaffShipmentAsync(client, staffToken, content: "Roman kitap");
        var normalCode = normal.GetProperty("trackingCode").GetString()!;
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsync($"/api/shipments/track/{normalCode}/request-otp", null)).StatusCode);

        // Create & approve & dispatch high-security firearm
        var gun = await TestApiHelpers.CreateStaffShipmentAsync(client, staffToken, content: "Ruhsatlı Glock 17 tabanca");
        var gunId = gun.GetProperty("id").GetInt32();
        var gunCode = gun.GetProperty("trackingCode").GetString()!;
        (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, $"/api/shipments/{gunId}/approve", adminToken))).EnsureSuccessStatusCode();

        var routeResp = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/routes", adminToken, new
        {
            shipmentIds = new[] { gunId },
            includeAiBrief = false
        }));
        routeResp.EnsureSuccessStatusCode();
        var routeId = (await routeResp.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetInt32();

        // Locked tracking hides plate & events
        var locked = await client.GetFromJsonAsync<JsonElement>($"/api/shipments/track/{gunCode}");
        Assert.True(locked.GetProperty("isHighSecurity").GetBoolean());
        Assert.True(locked.GetProperty("requiresOtpVerification").GetBoolean());
        Assert.Equal(JsonValueKind.Null, locked.GetProperty("assignedVehicle").ValueKind);
        Assert.Equal(0, locked.GetProperty("events").GetArrayLength());

        // Seed active OTP -> immediate request-otp hits 45s cooldown (429)
        var now = DateTime.UtcNow;
        ShipmentsController.TrackingOtpStore[gunCode] = ("654321", now.AddMinutes(10), now, 0, DateTime.MinValue);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await client.PostAsync($"/api/shipments/track/{gunCode}/request-otp", null)).StatusCode);

        // 5 wrong OTP guesses -> 400 x4 then 429 lockout
        for (int i = 0; i < 4; i++)
        {
            var bad = await client.PostAsJsonAsync($"/api/shipments/track/{gunCode}/verify-otp", new { otp = "000000" });
            Assert.Equal(HttpStatusCode.BadRequest, bad.StatusCode);
        }
        var fifth = await client.PostAsJsonAsync($"/api/shipments/track/{gunCode}/verify-otp", new { otp = "000000" });
        Assert.Equal(HttpStatusCode.TooManyRequests, fifth.StatusCode);

        // Fresh OTP unlocks events without leaking plate or dispatch code
        ShipmentsController.TrackingOtpStore[gunCode] = ("654321", now.AddMinutes(10), now.AddMinutes(-2), 0, DateTime.MinValue);
        var okResp = await client.PostAsJsonAsync($"/api/shipments/track/{gunCode}/verify-otp", new { otp = "654321" });
        okResp.EnsureSuccessStatusCode();
        var unlocked = await okResp.Content.ReadFromJsonAsync<JsonElement>();

        Assert.False(unlocked.GetProperty("requiresOtpVerification").GetBoolean());
        Assert.Equal("Velo35 Özel Sevk", unlocked.GetProperty("vehicleStatusLabel").GetString());
        Assert.Equal(JsonValueKind.Null, unlocked.GetProperty("assignedVehicle").ValueKind);
        var events = unlocked.GetProperty("events").EnumerateArray().ToList();
        Assert.NotEmpty(events);
        foreach (var ev in events)
        {
            var desc = ev.GetProperty("description").GetString() ?? "";
            Assert.DoesNotContain("35 VLO", desc, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("SFR-", desc, StringComparison.OrdinalIgnoreCase);
        }

        await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/shipments/{gunId}/status", adminToken, new { newStatus = "Delivered" }));
        await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/routes/{routeId}/complete", adminToken));
    }

    [Fact]
    public async Task NormalShipment_PlateVisibleOnlyDuringOutForDelivery_AndCorrectPinDelivers()
    {
        using var client = _factory.CreateClient();
        var adminToken = await TestApiHelpers.LoginAsync(client, "admin@velo35.com", "Admin123!");
        var staffToken = await TestApiHelpers.LoginAsync(client, "personel@velo35.com", "Personel123!");

        var parcel = await TestApiHelpers.CreateStaffShipmentAsync(client, staffToken);
        var id = parcel.GetProperty("id").GetInt32();
        var code = parcel.GetProperty("trackingCode").GetString()!;

        var trackReceived = await client.GetFromJsonAsync<JsonElement>($"/api/shipments/track/{code}");
        Assert.Equal(JsonValueKind.Null, trackReceived.GetProperty("assignedVehicle").ValueKind);

        var routeResp = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/routes", adminToken, new
        {
            shipmentIds = new[] { id },
            includeAiBrief = false
        }));
        routeResp.EnsureSuccessStatusCode();
        var routeId = (await routeResp.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetInt32();

        var trackOut = await client.GetFromJsonAsync<JsonElement>($"/api/shipments/track/{code}");
        Assert.Contains("35 VLO", trackOut.GetProperty("assignedVehicle").GetString());

        string realPin;
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<VeloDbContext>();
            realPin = (await db.Shipments.FindAsync(id))!.DeliveryPin;
        }

        var deliverResp = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/shipments/{id}/status", adminToken, new
        {
            newStatus = "Delivered",
            deliveryPin = realPin
        }));
        deliverResp.EnsureSuccessStatusCode();

        var trackDelivered = await client.GetFromJsonAsync<JsonElement>($"/api/shipments/track/{code}");
        Assert.Equal(JsonValueKind.Null, trackDelivered.GetProperty("assignedVehicle").ValueKind);

        await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/routes/{routeId}/complete", adminToken));
    }

    [Fact]
    public async Task DeliveryPinLockout_PersistsInSqliteAfterFiveWrongAttempts()
    {
        using var client = _factory.CreateClient();
        var adminToken = await TestApiHelpers.LoginAsync(client, "admin@velo35.com", "Admin123!");
        var staffToken = await TestApiHelpers.LoginAsync(client, "personel@velo35.com", "Personel123!");

        var shipment = await TestApiHelpers.CreateStaffShipmentAsync(client, staffToken);
        var shipmentId = shipment.GetProperty("id").GetInt32();

        var dispatchResp = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/routes", adminToken, new
        {
            shipmentIds = new[] { shipmentId },
            includeAiBrief = false
        }));
        dispatchResp.EnsureSuccessStatusCode();
        var routeId = (await dispatchResp.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetInt32();

        string actualPin;
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<VeloDbContext>();
            actualPin = (await db.Shipments.FindAsync(shipmentId))!.DeliveryPin;
        }
        var wrongPin = actualPin == "0000" ? "9999" : "0000";

        for (int attempt = 1; attempt <= 4; attempt++)
        {
            var failResp = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/shipments/{shipmentId}/status", adminToken, new
            {
                newStatus = "Delivered",
                deliveryPin = wrongPin
            }));
            Assert.Equal(HttpStatusCode.BadRequest, failResp.StatusCode);
        }

        var fifthResp = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/shipments/{shipmentId}/status", adminToken, new
        {
            newStatus = "Delivered",
            deliveryPin = wrongPin
        }));
        Assert.Equal(HttpStatusCode.TooManyRequests, fifthResp.StatusCode);

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<VeloDbContext>();
            var reloaded = await db.Shipments.AsNoTracking().FirstAsync(s => s.Id == shipmentId);
            Assert.Equal(5, reloaded.FailedPinAttempts);
            Assert.NotNull(reloaded.PinLockedUntilUtc);
            Assert.True(reloaded.PinLockedUntilUtc!.Value > DateTime.UtcNow);
        }

        await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/shipments/{shipmentId}/status", adminToken, new { newStatus = "Delivered" }));
        await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/routes/{routeId}/complete", adminToken));
    }

    [Fact]
    public async Task TwoFailedDeliveries_MovesParcelToBranchHold_AndBranchDeliverValidatesPin()
    {
        using var client = _factory.CreateClient();
        var adminToken = await TestApiHelpers.LoginAsync(client, "admin@velo35.com", "Admin123!");
        var staffToken = await TestApiHelpers.LoginAsync(client, "personel@velo35.com", "Personel123!");
        var courierToken = await TestApiHelpers.LoginAsync(client, "dagitici@velo35.com", "Dagitici123!");

        // Attempt 1 (fresh factory so shared courier/fleet is guaranteed idle)
        using var isolatedFactory = new Velo35ApiFactory();
        using var isolatedClient = isolatedFactory.CreateClient();
        var isoAdmin = await TestApiHelpers.LoginAsync(isolatedClient, "admin@velo35.com", "Admin123!");
        var isoStaff = await TestApiHelpers.LoginAsync(isolatedClient, "personel@velo35.com", "Personel123!");
        var isoCourier = await TestApiHelpers.LoginAsync(isolatedClient, "dagitici@velo35.com", "Dagitici123!");

        var parcel = await TestApiHelpers.CreateStaffShipmentAsync(isolatedClient, isoStaff, content: "Evrak dosyası");
        var id = parcel.GetProperty("id").GetInt32();

        var r1 = await (await isolatedClient.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/routes", isoAdmin, new { shipmentIds = new[] { id }, autoAssignCourier = false, includeAiBrief = false }))).Content.ReadFromJsonAsync<JsonElement>();
        var r1Id = r1.GetProperty("id").GetInt32();
        (await isolatedClient.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, $"/api/routes/{r1Id}/claim", isoCourier))).EnsureSuccessStatusCode();
        (await isolatedClient.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/shipments/{id}/status", isoCourier, new { newStatus = "InTransit", note = "Alıcı adreste yok (1/2)" }))).EnsureSuccessStatusCode();
        (await isolatedClient.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/routes/{r1Id}/complete", isoCourier))).EnsureSuccessStatusCode();

        // Attempt 2
        var r2 = await (await isolatedClient.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/routes", isoAdmin, new { shipmentIds = new[] { id }, autoAssignCourier = false, includeAiBrief = false }))).Content.ReadFromJsonAsync<JsonElement>();
        var r2Id = r2.GetProperty("id").GetInt32();
        (await isolatedClient.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, $"/api/routes/{r2Id}/claim", isoCourier))).EnsureSuccessStatusCode();
        (await isolatedClient.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/shipments/{id}/status", isoCourier, new { newStatus = "InTransit", note = "Alıcı adreste yok (2/2)" }))).EnsureSuccessStatusCode();
        (await isolatedClient.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/routes/{r2Id}/complete", isoCourier))).EnsureSuccessStatusCode();

        string realPin;
        using (var scope = isolatedFactory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<VeloDbContext>();
            var s = await db.Shipments.AsNoTracking().FirstAsync(x => x.Id == id);
            Assert.Equal(2, s.DeliveryAttemptCount);
            realPin = s.DeliveryPin;
        }
        var wrongPin = realPin == "1111" ? "2222" : "1111";

        var badBranch = await isolatedClient.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/shipments/{id}/branch-deliver", isoStaff, new { deliveryPin = wrongPin }));
        Assert.Equal(HttpStatusCode.BadRequest, badBranch.StatusCode);

        var okBranch = await isolatedClient.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/shipments/{id}/branch-deliver", isoStaff, new { deliveryPin = realPin }));
        okBranch.EnsureSuccessStatusCode();
    }
}
