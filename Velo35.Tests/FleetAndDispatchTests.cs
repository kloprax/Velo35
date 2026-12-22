using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Xunit;

namespace Velo35.Tests;

public class FleetAndDispatchTests : IClassFixture<Velo35ApiFactory>
{
    private readonly Velo35ApiFactory _factory;

    public FleetAndDispatchTests(Velo35ApiFactory factory)
    {
        _factory = factory;
    }

    [Fact]
    public async Task Dispatch_AssignsRightVehicleByProfile_AndBlocksOverflowOrFirearmOnMotorcycle()
    {
        using var isolatedFactory = new Velo35ApiFactory();
        using var client = isolatedFactory.CreateClient();
        var adminToken = await TestApiHelpers.LoginAsync(client, "admin@velo35.com", "Admin123!");
        var staffToken = await TestApiHelpers.LoginAsync(client, "personel@velo35.com", "Personel123!");

        // Bulky 5 kg / 150 desi -> Van (never Motorcycle)
        var bulky = await TestApiHelpers.CreateStaffShipmentAsync(client, staffToken, districtId: 1, weightKg: 5, volumetricWeight: 150);
        var bulkyRoute = await (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/routes", adminToken, new { shipmentIds = new[] { bulky.GetProperty("id").GetInt32() }, includeAiBrief = false }))).Content.ReadFromJsonAsync<JsonElement>();
        Assert.NotEqual("Motorcycle", bulkyRoute.GetProperty("vehicleType").GetString());

        // Cold chain -> Refrigerated
        var cold = await TestApiHelpers.CreateStaffShipmentAsync(client, staffToken, districtId: 1, content: "Medikal aşı paketi", isColdChain: true);
        var coldRoute = await (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/routes", adminToken, new { shipmentIds = new[] { cold.GetProperty("id").GetInt32() }, includeAiBrief = false }))).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("Refrigerated", coldRoute.GetProperty("vehicleType").GetString());

        // Capacity overflow (40 kg on 25 kg Motorcycle) -> 400
        var heavy = await TestApiHelpers.CreateStaffShipmentAsync(client, staffToken, districtId: 3, weightKg: 40, volumetricWeight: 40);
        var overflow = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/routes", adminToken, new { shipmentIds = new[] { heavy.GetProperty("id").GetInt32() }, vehicleId = 1, includeAiBrief = false }));
        Assert.Equal(HttpStatusCode.BadRequest, overflow.StatusCode);

        // Licensed firearm: blocked on Motorcycle (400), auto-assigned to Ford Transit Courier (SecureCourier)
        var gun = await TestApiHelpers.CreateStaffShipmentAsync(client, staffToken, content: "Ruhsatlı Glock 17 tabanca");
        var gunId = gun.GetProperty("id").GetInt32();
        (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, $"/api/shipments/{gunId}/approve", adminToken))).EnsureSuccessStatusCode();

        var gunMoto = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/routes", adminToken, new { shipmentIds = new[] { gunId }, vehicleId = 1, includeAiBrief = false }));
        Assert.Equal(HttpStatusCode.BadRequest, gunMoto.StatusCode);

        var gunRoute = await (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/routes", adminToken, new { shipmentIds = new[] { gunId }, includeAiBrief = false }))).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("SecureCourier", gunRoute.GetProperty("vehicleType").GetString());
        Assert.Equal("Ford Transit Courier", gunRoute.GetProperty("vehicleModel").GetString());
    }

    [Fact]
    public async Task Courier_SingleActiveRouteLock_AndOpenRouteClaimRace()
    {
        using var isolatedFactory = new Velo35ApiFactory();
        using var client = isolatedFactory.CreateClient();
        var adminToken = await TestApiHelpers.LoginAsync(client, "admin@velo35.com", "Admin123!");
        var staffToken = await TestApiHelpers.LoginAsync(client, "personel@velo35.com", "Personel123!");
        var courier1Token = await TestApiHelpers.LoginAsync(client, "dagitici@velo35.com", "Dagitici123!");

        await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/auth/staff", adminToken, new
        {
            fullName = "İkinci Kurye",
            email = "kurye2.test@velo35.com",
            password = "User123!",
            role = "Courier"
        }));
        var courier2Token = await TestApiHelpers.LoginAsync(client, "kurye2.test@velo35.com", "User123!");

        var p1 = await TestApiHelpers.CreateStaffShipmentAsync(client, staffToken, districtId: 3, content: "Paket 1");
        var p2 = await TestApiHelpers.CreateStaffShipmentAsync(client, staffToken, districtId: 8, content: "Paket 2");

        var openRoute = await (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/routes", adminToken, new
        {
            shipmentIds = new[] { p1.GetProperty("id").GetInt32() },
            autoAssignCourier = false,
            includeAiBrief = false
        }))).Content.ReadFromJsonAsync<JsonElement>();
        var r1Id = openRoute.GetProperty("id").GetInt32();

        // Courier 1 claims open route -> 200
        Assert.Equal(HttpStatusCode.OK, (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, $"/api/routes/{r1Id}/claim", courier1Token))).StatusCode);
        // Courier 2 cannot steal claimed route -> 409
        Assert.Equal(HttpStatusCode.Conflict, (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, $"/api/routes/{r1Id}/claim", courier2Token))).StatusCode);
        // Courier 1 cannot start second route while active -> 409
        var secondRoute = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/routes", courier1Token, new
        {
            shipmentIds = new[] { p2.GetProperty("id").GetInt32() },
            includeAiBrief = false
        }));
        Assert.Equal(HttpStatusCode.Conflict, secondRoute.StatusCode);

        // Clean up
        await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/shipments/{p1.GetProperty("id").GetInt32()}/status", adminToken, new { newStatus = "Delivered" }));
        await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/routes/{r1Id}/complete", adminToken));
    }

    [Fact]
    public async Task MorningDispatch_CreatesSeparateRoutesForMultipleCorridors()
    {
        using var client = _factory.CreateClient();
        var adminToken = await TestApiHelpers.LoginAsync(client, "admin@velo35.com", "Admin123!");
        var staffToken = await TestApiHelpers.LoginAsync(client, "personel@velo35.com", "Personel123!");

        await TestApiHelpers.CreateStaffShipmentAsync(client, staffToken, districtId: 3, content: "Kuzey paketi");
        await TestApiHelpers.CreateStaffShipmentAsync(client, staffToken, districtId: 8, content: "Doğu paketi");

        var resp = await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/routes/morning-dispatch", adminToken, new
        {
            corridors = new[] { "North", "East" },
            includeAiBrief = false
        }));
        resp.EnsureSuccessStatusCode();
        var result = await resp.Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(result.GetProperty("routes").GetArrayLength() >= 2);
    }

    [Fact]
    public async Task ActiveRouteLifecycle_CancelFreesVehicle_BusyGuard_AndDeleteOldShipmentPreservesLock()
    {
        using var client = _factory.CreateClient();
        var adminToken = await TestApiHelpers.LoginAsync(client, "admin@velo35.com", "Admin123!");
        var staffToken = await TestApiHelpers.LoginAsync(client, "personel@velo35.com", "Personel123!");

        var p1 = await TestApiHelpers.CreateStaffShipmentAsync(client, staffToken, districtId: 3, content: "İlk paket");
        var p1Id = p1.GetProperty("id").GetInt32();

        var r1 = await (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/routes", adminToken, new { shipmentIds = new[] { p1Id }, includeAiBrief = false }))).Content.ReadFromJsonAsync<JsonElement>();
        var r1Id = r1.GetProperty("id").GetInt32();
        var vehPlate = r1.GetProperty("vehiclePlate").GetString()!;

        var fleetBusy = await (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Get, "/api/vehicles", adminToken))).Content.ReadFromJsonAsync<JsonElement>();
        var vehId = fleetBusy.EnumerateArray().First(v => v.GetProperty("licensePlate").GetString() == vehPlate).GetProperty("id").GetInt32();

        // Busy vehicle cannot be forced available (409)
        Assert.Equal(HttpStatusCode.Conflict, (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/vehicles/{vehId}/availability?isAvailable=true", adminToken))).StatusCode);

        // Deliver & complete -> cannot re-enter OutForDelivery on completed route (400)
        (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/shipments/{p1Id}/status", adminToken, new { newStatus = "Delivered" }))).EnsureSuccessStatusCode();
        (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/routes/{r1Id}/complete", adminToken))).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.BadRequest, (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/shipments/{p1Id}/status", adminToken, new { newStatus = "OutForDelivery" }))).StatusCode);

        // Reuse same vehicle on a new route; deleting old completed shipment must NOT free currently-busy vehicle
        var p2 = await TestApiHelpers.CreateStaffShipmentAsync(client, staffToken, districtId: 3, content: "İkinci paket");
        var p2Id = p2.GetProperty("id").GetInt32();
        var r2 = await (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Post, "/api/routes", adminToken, new { shipmentIds = new[] { p2Id }, vehicleId = vehId, includeAiBrief = false }))).Content.ReadFromJsonAsync<JsonElement>();
        var r2Id = r2.GetProperty("id").GetInt32();

        (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Delete, $"/api/shipments/{p1Id}", adminToken))).EnsureSuccessStatusCode();
        var fleetCheck = await (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Get, "/api/vehicles", adminToken))).Content.ReadFromJsonAsync<JsonElement>();
        Assert.False(fleetCheck.EnumerateArray().First(v => v.GetProperty("id").GetInt32() == vehId).GetProperty("isAvailable").GetBoolean());

        // Cancelling sole stop on active route frees the vehicle automatically
        (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Patch, $"/api/shipments/{p2Id}/status", adminToken, new { newStatus = "Cancelled" }))).EnsureSuccessStatusCode();
        var fleetAfterCancel = await (await client.SendAsync(TestApiHelpers.Authed(HttpMethod.Get, "/api/vehicles", adminToken))).Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(fleetAfterCancel.EnumerateArray().First(v => v.GetProperty("id").GetInt32() == vehId).GetProperty("isAvailable").GetBoolean());
    }
}
