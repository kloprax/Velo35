using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Velo35.Controllers;
using Velo35.Data;
using Velo35.Models;
using Xunit;

namespace Velo35.Tests;

public class AirCargoAndIntakeTests : IClassFixture<Velo35ApiFactory>
{
    private readonly Velo35ApiFactory _factory;

    public AirCargoAndIntakeTests(Velo35ApiFactory factory)
    {
        _factory = factory;
    }

    [Fact]
    public async Task AirCargoPartnerFlow_EnforcesHandoverRules_NoPin_EditBlocked_AndSummaryCount()
    {
        using var client = _factory.CreateClient();
        var adminToken = await TestApiHelpers.LoginAsync(client, "admin@velo35.com", "Admin123!");
        var staffToken = await TestApiHelpers.LoginAsync(client, "personel@velo35.com", "Personel123!");
        var courierToken = await TestApiHelpers.LoginAsync(client, "dagitici@velo35.com", "Dagitici123!");

        using var isolatedFactory = new Velo35ApiFactory();
        using var isolatedClient = isolatedFactory.CreateClient();
        var isoAdmin = await TestApiHelpers.LoginAsync(isolatedClient, "admin@velo35.com", "Admin123!");
        var isoStaff = await TestApiHelpers.LoginAsync(isolatedClient, "personel@velo35.com", "Personel123!");
        var isoCourier = await TestApiHelpers.LoginAsync(isolatedClient, "dagitici@velo35.com", "Dagitici123!");

        var air = await TestApiHelpers.CreateStaffShipmentAsync(
            isolatedClient,
            isoStaff,
            districtId: 19,
            airCargoDestinationCode: "IST",
            streetAddress: "Bağdat Cd. No: 120 Kadıköy / İstanbul",
            content: "Elektronik sensör kartı");
        var airId = air.GetProperty("id").GetInt32();

        var routeResp = await isolatedClient.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/routes", isoCourier, new
        {
            shipmentIds = new[] { airId },
            includeAiBrief = false
        }));
        routeResp.EnsureSuccessStatusCode();
        var routeId = (await routeResp.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetInt32();

        using (var scope = isolatedFactory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<VeloDbContext>();
            var s = await db.Shipments.AsNoTracking().FirstAsync(x => x.Id == airId);
            Assert.Equal("----", s.DeliveryPin);
            Assert.Equal("InTransit", s.Status.ToString());
        }

        // Courier cannot bounce air cargo back to hub without airport handover flag
        var nonHandover = await isolatedClient.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/shipments/{airId}/status", isoCourier, new
        {
            newStatus = "InTransit",
            isAirportHandover = false
        }));
        Assert.Equal(HttpStatusCode.BadRequest, nonHandover.StatusCode);

        // Partner handover succeeds
        var handover = await isolatedClient.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/shipments/{airId}/status", isoCourier, new
        {
            newStatus = "InTransit",
            isAirportHandover = true
        }));
        handover.EnsureSuccessStatusCode();

        // Editing handed-over air cargo is blocked (400)
        var editBlocked = await isolatedClient.SendAsync(TestApiHelpers.Authed(HttpMethod.Put, $"/api/shipments/{airId}", isoAdmin, new
        {
            senderName = "X", senderPhone = "0532 486 71 29",
            recipientName = "Y", recipientPhone = "0544 619 38 52",
            districtId = 19, airCargoDestinationCode = "IST",
            streetAddress = "Yeni adres 123", contentDescription = "Yeni içerik",
            packageType = "Box", weightKg = 2, volumetricWeight = 2
        }));
        Assert.Equal(HttpStatusCode.BadRequest, editBlocked.StatusCode);

        var summary = await (await isolatedClient.SendAsync(TestApiHelpers.Authed(HttpMethod.Get, "/api/shipments/summary", isoAdmin))).Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(summary.GetProperty("airCargoPartnerShipments").GetInt32() >= 1);

        await isolatedClient.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/routes/{routeId}/complete", isoCourier));
    }

    [Fact]
    public async Task IntakeAndWeighIn_DefersEmail_DropsDoorPickupFee_AndConfirmPickupWorks()
    {
        using var client = _factory.CreateClient();
        var adminToken = await TestApiHelpers.LoginAsync(client, "admin@velo35.com", "Admin123!");
        var staffToken = await TestApiHelpers.LoginAsync(client, "personel@velo35.com", "Personel123!");
        var courierToken = await TestApiHelpers.LoginAsync(client, "dagitici@velo35.com", "Dagitici123!");

        // Public manual request stays PendingApproval with no email
        var manualResp = await client.PostAsJsonAsync("/api/shipments/manual", new
        {
            senderName = "Mert Aydın",
            senderPhone = "0532 486 71 29",
            recipientName = "Ahmet Yılmaz",
            recipientPhone = "0544 619 38 52",
            recipientEmail = "velo35lojistik@outlook.com",
            districtId = 3,
            streetAddress = "Bostanlı Mah. Cemal Gürsel Cd. No: 42",
            contentDescription = "Teknik kitap seti",
            packageType = "Box",
            weightKg = 2,
            volumetricWeight = 2,
            isDoorPickup = true,
            originDistrictId = 8,
            pickupAddress = "Kazımdirik Mah. 372 Sk. No: 14",
            fillDurationMs = 8000
        });
        manualResp.EnsureSuccessStatusCode();
        var manual = await manualResp.Content.ReadFromJsonAsync<JsonElement>();
        var id1 = manual.GetProperty("id").GetInt32();
        var feeBefore = manual.GetProperty("fee").GetDecimal();
        Assert.Equal("PendingApproval", manual.GetProperty("status").GetString());

        var approveResp = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, $"/api/shipments/{id1}/approve", adminToken));
        approveResp.EnsureSuccessStatusCode();

        // Branch intake drops door-pickup fee cleanly and flips IsPickedUp=true
        var intakeResp = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/shipments/{id1}/branch-intake", staffToken, new
        {
            packageType = "Box", weightKg = 2, volumetricWeight = 2
        }));
        intakeResp.EnsureSuccessStatusCode();
        var intake = await intakeResp.Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(intake.GetProperty("isPickedUp").GetBoolean());
        Assert.True(intake.GetProperty("fee").GetDecimal() < feeBefore);

        // Second door-pickup parcel confirmed by courier
        var p2 = await TestApiHelpers.CreateStaffShipmentAsync(
            client, staffToken,
            isDoorPickup: true, originDistrictId: 8, pickupAddress: "Kazımdirik Mah. 375 Sk. No: 20");
        var id2 = p2.GetProperty("id").GetInt32();
        var pickupResp = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/shipments/{id2}/confirm-pickup", courierToken));
        pickupResp.EnsureSuccessStatusCode();
        var picked = await pickupResp.Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(picked.GetProperty("isPickedUp").GetBoolean());
    }

    [Fact]
    public async Task PublicAntiSpam_RejectsHoneypotFastSubmitAndContactXss()
    {
        using var client = _factory.CreateClient();

        var honeypotResp = await client.PostAsJsonAsync("/api/shipments/manual", new
        {
            website = "http://spam.example",
            senderName = "Bot", senderPhone = "0532 100 10 10",
            recipientName = "Target", recipientPhone = "0544 100 10 10",
            districtId = 3, streetAddress = "Test Mah. 1 Sk. No: 1",
            contentDescription = "Paket", packageType = "Box", weightKg = 1
        });
        Assert.Equal(HttpStatusCode.BadRequest, honeypotResp.StatusCode);

        var fastBotResp = await client.PostAsJsonAsync("/api/shipments/manual", new
        {
            senderName = "Fast Bot", senderPhone = "0532 100 10 11",
            recipientName = "Target", recipientPhone = "0544 100 10 12",
            recipientEmail = "velo35lojistik@outlook.com",
            districtId = 3, streetAddress = "Test Mah. 2 Sk. No: 2",
            contentDescription = "Kitap", packageType = "Box", weightKg = 1,
            fillDurationMs = 200
        });
        Assert.Equal(HttpStatusCode.TooManyRequests, fastBotResp.StatusCode);

        var contactXss = await client.PostAsJsonAsync("/api/contacts", new
        {
            fullNameOrCompany = "Test User",
            email = "test@example.com",
            message = "<script>alert(1)</script>"
        });
        Assert.Equal(HttpStatusCode.BadRequest, contactXss.StatusCode);
    }

    [Fact]
    public async Task BulkConfirm_SplitsValidProhibitedFirearmAndXssRowsCleanly()
    {
        using var client = _factory.CreateClient();

        var resp = await client.PostAsJsonAsync("/api/shipments/ai/bulk-confirm", new
        {
            fileName = "karisik-liste.xlsx",
            items = new object[]
            {
                new { senderName = "Mert Aydın", senderPhone = "0532 486 71 29", recipientName = "Ahmet Yılmaz", recipientPhone = "0544 619 38 52", recipientEmail = "velo35lojistik@outlook.com", districtName = "Karşıyaka", streetAddress = "Bostanlı Mah. Cemal Gürsel Cd. No: 12", contentDescription = "Roman kitap seti", packageType = "Box", weightKg = 1, volumetricWeight = 1 },
                new { senderName = "Selin Kaya", senderPhone = "0533 742 65 18", recipientName = "Deniz Arslan", recipientPhone = "0542 738 19 45", recipientEmail = "velo35lojistik@outlook.com", districtName = "Karşıyaka", streetAddress = "Bostanlı Mah. 1811 Sk. No: 24", contentDescription = "AK-47 tüfek", packageType = "Box", weightKg = 4, volumetricWeight = 4 },
                new { senderName = "Kemal Arıkan", senderPhone = "0535 612 88 90", recipientName = "Salih Köse", recipientPhone = "0530 411 72 65", recipientEmail = "velo35lojistik@outlook.com", districtName = "Karşıyaka", streetAddress = "Bostanlı Mah. 20 Sk. No: 14", contentDescription = "Ruhsatlı Glock 17 tabanca", packageType = "Box", weightKg = 2, volumetricWeight = 2 },
                new { senderName = "<script>alert(1)</script>", senderPhone = "0536 318 72 90", recipientName = "Burak Şahin", recipientPhone = "0541 228 19 04", recipientEmail = "velo35lojistik@outlook.com", districtName = "Karşıyaka", streetAddress = "Bostanlı Mah. 4 Sk. No: 40", contentDescription = "Defter seti", packageType = "Box", weightKg = 1, volumetricWeight = 1 }
            }
        });
        resp.EnsureSuccessStatusCode();
        var body = await resp.Content.ReadFromJsonAsync<JsonElement>();

        Assert.Equal(2, body.GetProperty("createdCount").GetInt32());
        Assert.Equal(2, body.GetProperty("failedCount").GetInt32());

        var createdStatuses = body.GetProperty("created").EnumerateArray()
            .Select(c => c.GetProperty("status").GetString())
            .ToList();
        Assert.Contains("Received", createdStatuses);
        Assert.Contains("PendingApproval", createdStatuses);
    }

    [Fact]
    public async Task RejectAndExpiredPendingPurge_ShowsReason_AndDeletesOnlyOlderThan48Hours()
    {
        using var client = _factory.CreateClient();
        var adminToken = await TestApiHelpers.LoginAsync(client, "admin@velo35.com", "Admin123!");

        var oldResp = await client.PostAsJsonAsync("/api/shipments/manual", new
        {
            senderName = "Mert Aydın", senderPhone = "0532 486 71 29",
            recipientName = "Ahmet Yılmaz", recipientPhone = "0544 619 38 52",
            recipientEmail = "velo35lojistik@outlook.com",
            districtId = 3, streetAddress = "Bostanlı Mah. Cemal Gürsel Cd. No: 12",
            contentDescription = "Kırtasiye seti", packageType = "Box", weightKg = 1,
            fillDurationMs = 5000
        });
        Assert.True(oldResp.IsSuccessStatusCode, await oldResp.Content.ReadAsStringAsync());
        var oldData = await oldResp.Content.ReadFromJsonAsync<JsonElement>();
        var oldId = oldData.GetProperty("id").GetInt32();
        var oldCode = oldData.GetProperty("trackingCode").GetString()!;

        var freshResp = await client.PostAsJsonAsync("/api/shipments/manual", new
        {
            senderName = "Selin Kaya", senderPhone = "0533 742 65 18",
            recipientName = "Deniz Arslan", recipientPhone = "0542 738 19 45",
            recipientEmail = "velo35lojistik@outlook.com",
            districtId = 3, streetAddress = "Bostanlı Mah. 1811 Sk. No: 24",
            contentDescription = "Giyim paketi", packageType = "Box", weightKg = 1,
            fillDurationMs = 5000
        });
        Assert.True(freshResp.IsSuccessStatusCode, await freshResp.Content.ReadAsStringAsync());
        var freshId = (await freshResp.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetInt32();

        // Reject old record with custom reason & verify public tracking displays it
        (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, $"/api/shipments/{oldId}/reject", adminToken, new { reason = "Eksik bina numarası" }))).EnsureSuccessStatusCode();
        var trackRejected = await client.GetFromJsonAsync<JsonElement>($"/api/shipments/track/{oldCode}");
        Assert.True(trackRejected.GetProperty("isRejected").GetBoolean());
        Assert.Contains("Eksik bina numarası", trackRejected.GetProperty("rejectionNote").GetString());

        // Backdate rejected record to 72h ago
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<VeloDbContext>();
            var entity = await db.Shipments.FindAsync(oldId);
            entity!.CreatedAt = DateTime.UtcNow.AddHours(-72);
            entity.ApprovedAt = DateTime.UtcNow.AddHours(-72);
            await db.SaveChangesAsync();
        }

        var purgeResp = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Delete, "/api/shipments/pending/expired", adminToken));
        purgeResp.EnsureSuccessStatusCode();
        var purge = await purgeResp.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(1, purge.GetProperty("deletedCount").GetInt32());

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<VeloDbContext>();
            Assert.Null(await db.Shipments.FindAsync(oldId));
            Assert.NotNull(await db.Shipments.FindAsync(freshId));
        }
    }

    [Fact]
    public void SanitizeDispatchBrief_LegacyAirFirearmBrief_ReplacesPinSentence()
    {
        var legacyBrief =
            "Konak Hub çıkışlı SFR-20261225-808 seferiniz için tek duraklı bu rotada yükleme sırası kuralı aranmamaktadır; ADB Havalimanı Kargo Terminali'ne yapılacak bu sevkiyat müşteri teslimatı olmayıp terminal aktarmasıdır. " +
            "Alıcı notunda belirtilen şube fiziki ve ruhsat kontrolü tamamlanmış olup, teslimat esnasında alıcı kimlik ve PIN teyidini eksiksiz yaparak operasyonu tamamlayabilirsiniz.";

        var airStops = new[]
        {
            new ShipmentOrder
            {
                AirCargoDestinationCode = "ESB",
                AiOperationNote = "6136/2521 şube fiziki ve ruhsat kontrolü tamamlandı."
            }
        };

        var sanitized = RoutesController.SanitizeDispatchBrief(legacyBrief, airStops)!;

        Assert.Contains("SFR-20261225-808 seferiniz için tek duraklı bu rotada yükleme sırası kuralı aranmamaktadır", sanitized);
        Assert.Contains("tutanakla tamamlayabilirsiniz; teslimat PIN'i gerekmez.", sanitized);
        Assert.Contains("Şube fiziki ve ruhsat kontrolü tamamlanmış olup", sanitized);
        Assert.DoesNotContain("alıcı kimlik", sanitized, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("teslimat esnasında alıcı", sanitized, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void SanitizeDispatchBrief_CleanAirBrief_ReturnsUnchanged()
    {
        var cleanBrief =
            "ADB Havalimanı Kargo Terminali devri tutanakla yapılır; teslimat PIN'i gerekmez.";

        var airStops = new[]
        {
            new ShipmentOrder { AirCargoDestinationCode = "IST" }
        };

        var sanitized = RoutesController.SanitizeDispatchBrief(cleanBrief, airStops);

        Assert.Equal(cleanBrief, sanitized);
    }

    [Fact]
    public void SanitizeDispatchBrief_LocalRouteBrief_PreservesPinInstruction()
    {
        var localBrief =
            "Karşıyaka rotanızda teslimat esnasında alıcı kimlik ve PIN teyidini eksiksiz yaparak operasyonu tamamlayabilirsiniz.";

        var localStops = new[]
        {
            new ShipmentOrder { AirCargoDestinationCode = null }
        };

        var sanitized = RoutesController.SanitizeDispatchBrief(localBrief, localStops);

        Assert.Equal(localBrief, sanitized);
    }
}
