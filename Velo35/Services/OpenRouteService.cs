using System.Globalization;
using System.Text;
using System.Text.Json;
using Velo35.Models;

namespace Velo35.Services;

public record GeoCoordinate(double Latitude, double Longitude);

public record GeocodeResult(double Latitude, double Longitude, string Source);

public record OptimizationStopInput(
    int ShipmentId,
    double Latitude,
    double Longitude,
    double WeightKg,
    bool IsColdChain,
    bool IsPallet,
    bool IsExpress,
    bool IsHighSecurity = false
);

public record OptimizationVehicleInput(
    int VehicleId,
    double CapacityKg,
    bool HasColdChain,
    bool CanCarryPallet,
    bool IsHighSecurityCapable = false,
    bool IsSecureCourier = false
);

public record OptimizedVehiclePlan(
    int VehicleId,
    List<int> OrderedShipmentIds
);

public record LegMetric(double DistanceKm, int DurationMinutes);

public record RoadDirectionsResult(
    double TotalDistanceKm,
    int DrivingDurationMinutes,
    List<double[]> RoutePathLatLng,
    List<LegMetric> StopLegs,
    bool UsedLiveOrs
);

public class OpenRouteService
{
    public const double HubLatitude = 38.4192;
    public const double HubLongitude = 27.1287;
    public const string HubLabel = "Velo35 Konak Merkez Hub";

    private const string GeocodeUrl = "https://api.heigit.org/pelias/v1/search";
    private const string OptimizationUrl = "https://api.heigit.org/vroom/v0";
    private const string DirectionsUrl = "https://api.heigit.org/openrouteservice/v2/directions/driving-car/geojson";
    private const double MinIzmirLat = 37.80;
    private const double MaxIzmirLat = 39.40;
    private const double MinIzmirLon = 26.15;
    private const double MaxIzmirLon = 28.45;

    private readonly HttpClient _httpClient;
    private readonly IConfiguration _config;
    private readonly ILogger<OpenRouteService> _logger;

    public OpenRouteService(HttpClient httpClient, IConfiguration config, ILogger<OpenRouteService> logger)
    {
        _httpClient = httpClient;
        _config = config;
        _logger = logger;
    }

    public bool IsConfigured => !string.IsNullOrWhiteSpace(_config["OpenRouteService:ApiKey"]);

    public async Task<GeocodeResult> GeocodeAddressAsync(
        string? streetAddress,
        District district,
        CancellationToken ct = default)
    {
        var fallback = new GeocodeResult(district.Latitude, district.Longitude, "DistrictFallback");
        var apiKey = _config["OpenRouteService:ApiKey"];
        if (string.IsNullOrWhiteSpace(apiKey))
            return fallback;

        var trimmed = (streetAddress ?? string.Empty).Trim();
        if (trimmed.Length < 4 ||
            string.Equals(trimmed, "Belirtilmedi", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(trimmed, "Adres belirtilmedi", StringComparison.OrdinalIgnoreCase))
        {
            return fallback;
        }

        // ADB Airport terminal has an exact known coordinate
        if (district.Id == 19)
            return fallback;

        var query = $"{trimmed}, {district.Name}, İzmir, Türkiye";
        var url = $"{GeocodeUrl}" +
                  $"?api_key={Uri.EscapeDataString(apiKey)}" +
                  $"&text={Uri.EscapeDataString(query)}" +
                  $"&boundary.country=TUR" +
                  $"&boundary.rect.min_lon={MinIzmirLon.ToString(CultureInfo.InvariantCulture)}" +
                  $"&boundary.rect.min_lat={MinIzmirLat.ToString(CultureInfo.InvariantCulture)}" +
                  $"&boundary.rect.max_lon={MaxIzmirLon.ToString(CultureInfo.InvariantCulture)}" +
                  $"&boundary.rect.max_lat={MaxIzmirLat.ToString(CultureInfo.InvariantCulture)}" +
                  $"&focus.point.lat={district.Latitude.ToString(CultureInfo.InvariantCulture)}" +
                  $"&focus.point.lon={district.Longitude.ToString(CultureInfo.InvariantCulture)}" +
                  $"&size=1";

        try
        {
            using var response = await _httpClient.GetAsync(url, ct);
            if (!response.IsSuccessStatusCode)
            {
                _logger.LogWarning("ORS Geocode returned HTTP {Status} for district {District}", (int)response.StatusCode, district.Name);
                return fallback;
            }

            var json = await response.Content.ReadAsStringAsync(ct);
            using var doc = JsonDocument.Parse(json);
            if (!doc.RootElement.TryGetProperty("features", out var features) || features.GetArrayLength() == 0)
                return fallback;

            var coords = features[0].GetProperty("geometry").GetProperty("coordinates");
            if (coords.GetArrayLength() < 2)
                return fallback;

            var lon = coords[0].GetDouble();
            var lat = coords[1].GetDouble();

            // Guard against mis-geocoded locations far outside the target district
            if (lat < MinIzmirLat || lat > MaxIzmirLat || lon < MinIzmirLon || lon > MaxIzmirLon)
                return fallback;

            var distFromDistrictKm = HaversineKm(lat, lon, district.Latitude, district.Longitude);
            if (distFromDistrictKm > 25.0)
                return fallback;

            return new GeocodeResult(Math.Round(lat, 6), Math.Round(lon, 6), "OpenRouteService");
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "ORS Geocode failed for {District}; falling back to district center.", district.Name);
            return fallback;
        }
    }

    public async Task<(List<OptimizedVehiclePlan> Plans, bool UsedLiveOrs)> OptimizeAssignmentsAsync(
        IReadOnlyList<OptimizationStopInput> stops,
        IReadOnlyList<OptimizationVehicleInput> vehicles,
        CancellationToken ct = default)
    {
        if (stops.Count == 0 || vehicles.Count == 0)
            return (new List<OptimizedVehiclePlan>(), false);

        var apiKey = _config["OpenRouteService:ApiKey"];
        if (string.IsNullOrWhiteSpace(apiKey))
            return (BuildFallbackPlans(stops, vehicles), false);

        var jobsPayload = stops.Select(s =>
        {
            var skills = new List<int>();
            if (s.IsColdChain) skills.Add(1);
            if (s.IsPallet) skills.Add(2);
            if (s.IsHighSecurity) skills.Add(3);

            return new
            {
                id = s.ShipmentId,
                location = new[] { s.Longitude, s.Latitude },
                amount = new[] { Math.Max(1, (int)Math.Round(s.WeightKg * 10.0, MidpointRounding.AwayFromZero)) },
                skills = skills.Count > 0 ? skills.ToArray() : null,
                service = 300,
                priority = s.IsExpress ? 100 : 40
            };
        }).ToList();

        var vehiclesPayload = vehicles.Select(v =>
        {
            var skills = new List<int>();
            if (v.HasColdChain) skills.Add(1);
            if (v.CanCarryPallet) skills.Add(2);
            if (v.IsHighSecurityCapable) skills.Add(3);

            return new
            {
                id = v.VehicleId,
                profile = "driving-car",
                start = new[] { HubLongitude, HubLatitude },
                capacity = new[] { Math.Max(1, (int)Math.Floor(v.CapacityKg * 10.0)) },
                skills = skills.Count > 0 ? skills.ToArray() : null
            };
        }).ToList();

        var payload = new
        {
            jobs = jobsPayload,
            vehicles = vehiclesPayload
        };

        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, OptimizationUrl);
            request.Headers.TryAddWithoutValidation("Authorization", apiKey.Trim());
            request.Headers.TryAddWithoutValidation("Accept", "application/json");
            request.Content = new StringContent(
                JsonSerializer.Serialize(payload, new JsonSerializerOptions
                {
                    DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull
                }),
                Encoding.UTF8,
                "application/json");

            using var response = await _httpClient.SendAsync(request, ct);
            var body = await response.Content.ReadAsStringAsync(ct);

            if (!response.IsSuccessStatusCode)
            {
                _logger.LogWarning("ORS Optimization returned HTTP {Status}: {Body}", (int)response.StatusCode, body);
                return (BuildFallbackPlans(stops, vehicles), false);
            }

            using var doc = JsonDocument.Parse(body);
            if (!doc.RootElement.TryGetProperty("routes", out var routesEl) || routesEl.GetArrayLength() == 0)
                return (BuildFallbackPlans(stops, vehicles), false);

            var plans = new List<OptimizedVehiclePlan>();
            foreach (var routeEl in routesEl.EnumerateArray())
            {
                var vehicleId = routeEl.GetProperty("vehicle").GetInt32();
                var orderedIds = new List<int>();
                if (routeEl.TryGetProperty("steps", out var stepsEl))
                {
                    foreach (var step in stepsEl.EnumerateArray())
                    {
                        if (step.TryGetProperty("type", out var typeEl) &&
                            string.Equals(typeEl.GetString(), "job", StringComparison.OrdinalIgnoreCase) &&
                            step.TryGetProperty("job", out var jobEl))
                        {
                            orderedIds.Add(jobEl.GetInt32());
                        }
                    }
                }

                if (orderedIds.Count > 0)
                    plans.Add(new OptimizedVehiclePlan(vehicleId, orderedIds));
            }

            var assignedCount = plans.Sum(p => p.OrderedShipmentIds.Count);
            var hasUnassigned = doc.RootElement.TryGetProperty("unassigned", out var unassignedEl) &&
                                unassignedEl.ValueKind == JsonValueKind.Array &&
                                unassignedEl.GetArrayLength() > 0;
            if (hasUnassigned || assignedCount < stops.Count)
            {
                _logger.LogWarning("ORS Optimization left {Missing} stop(s) unassigned; using local fallback.", stops.Count - assignedCount);
                return (BuildFallbackPlans(stops, vehicles), false);
            }

            return plans.Count > 0 ? (plans, true) : (BuildFallbackPlans(stops, vehicles), false);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "ORS Optimization call failed; using local nearest-neighbor fallback.");
            return (BuildFallbackPlans(stops, vehicles), false);
        }
    }

    public async Task<RoadDirectionsResult> GetDirectionsAsync(
        IReadOnlyList<GeoCoordinate> orderedStops,
        CancellationToken ct = default)
    {
        if (orderedStops.Count == 0)
        {
            return new RoadDirectionsResult(0, 0, new List<double[]>(), new List<LegMetric>(), false);
        }

        // Build unique consecutive waypoints starting from Konak Hub while keeping a map back to each stop
        var uniqueWaypoints = new List<GeoCoordinate> { new(HubLatitude, HubLongitude) };
        var stopToSegmentIndex = new int[orderedStops.Count];

        for (int i = 0; i < orderedStops.Count; i++)
        {
            var stop = orderedStops[i];
            var prev = uniqueWaypoints[^1];
            var isSameAsPrev = Math.Abs(stop.Latitude - prev.Latitude) < 0.00015 &&
                               Math.Abs(stop.Longitude - prev.Longitude) < 0.00015;
            if (isSameAsPrev)
            {
                stopToSegmentIndex[i] = -1; // same location as previous point
            }
            else
            {
                uniqueWaypoints.Add(stop);
                stopToSegmentIndex[i] = uniqueWaypoints.Count - 2; // segment index in ORS response
            }
        }

        // If every stop landed right on Konak Hub itself
        if (uniqueWaypoints.Count < 2)
        {
            var zeroLegs = orderedStops.Select(_ => new LegMetric(0.2, 2)).ToList();
            return new RoadDirectionsResult(
                Math.Round(orderedStops.Count * 0.2, 1),
                orderedStops.Count * 2,
                new List<double[]> { new[] { HubLatitude, HubLongitude } },
                zeroLegs,
                false);
        }

        var apiKey = _config["OpenRouteService:ApiKey"];
        if (string.IsNullOrWhiteSpace(apiKey))
            return BuildFallbackDirections(orderedStops);

        var payload = new
        {
            coordinates = uniqueWaypoints.Select(p => new[] { p.Longitude, p.Latitude }).ToArray(),
            instructions = true,
            units = "km"
        };

        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, DirectionsUrl);
            request.Headers.TryAddWithoutValidation("Authorization", apiKey.Trim());
            request.Headers.TryAddWithoutValidation("Accept", "application/json, application/geo+json");
            request.Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");

            using var response = await _httpClient.SendAsync(request, ct);
            var body = await response.Content.ReadAsStringAsync(ct);

            if (!response.IsSuccessStatusCode)
            {
                _logger.LogWarning("ORS Directions returned HTTP {Status}: {Body}", (int)response.StatusCode, body);
                return BuildFallbackDirections(orderedStops);
            }

            using var doc = JsonDocument.Parse(body);
            if (!doc.RootElement.TryGetProperty("features", out var features) || features.GetArrayLength() == 0)
                return BuildFallbackDirections(orderedStops);

            var feature = features[0];
            var coordsEl = feature.GetProperty("geometry").GetProperty("coordinates");
            var path = new List<double[]>(coordsEl.GetArrayLength());

            // Downsample slightly only if extremely dense (> 600 points) to keep SQLite payload lean
            var totalCoords = coordsEl.GetArrayLength();
            var step = totalCoords > 600 ? Math.Max(1, totalCoords / 450) : 1;
            for (int i = 0; i < totalCoords; i += step)
            {
                var pt = coordsEl[i];
                path.Add(new[] { Math.Round(pt[1].GetDouble(), 5), Math.Round(pt[0].GetDouble(), 5) });
            }
            if (totalCoords > 1 && (totalCoords - 1) % step != 0)
            {
                var last = coordsEl[totalCoords - 1];
                path.Add(new[] { Math.Round(last[1].GetDouble(), 5), Math.Round(last[0].GetDouble(), 5) });
            }

            var props = feature.GetProperty("properties");
            var summary = props.GetProperty("summary");
            var totalDistanceKm = Math.Round(summary.GetProperty("distance").GetDouble(), 1);
            var drivingDurationMinutes = Math.Max(1, (int)Math.Round(summary.GetProperty("duration").GetDouble() / 60.0));

            var segments = new List<LegMetric>();
            if (props.TryGetProperty("segments", out var segsEl))
            {
                foreach (var seg in segsEl.EnumerateArray())
                {
                    var segDist = Math.Round(seg.GetProperty("distance").GetDouble(), 1);
                    var segDur = Math.Max(1, (int)Math.Round(seg.GetProperty("duration").GetDouble() / 60.0));
                    segments.Add(new LegMetric(segDist, segDur));
                }
            }

            var stopLegs = new List<LegMetric>(orderedStops.Count);
            for (int i = 0; i < orderedStops.Count; i++)
            {
                var segIdx = stopToSegmentIndex[i];
                if (segIdx >= 0 && segIdx < segments.Count)
                    stopLegs.Add(segments[segIdx]);
                else
                    stopLegs.Add(new LegMetric(0.0, 0));
            }

            return new RoadDirectionsResult(totalDistanceKm, drivingDurationMinutes, path, stopLegs, true);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "ORS Directions failed; using Haversine fallback.");
            return BuildFallbackDirections(orderedStops);
        }
    }

    private static List<OptimizedVehiclePlan> BuildFallbackPlans(
        IReadOnlyList<OptimizationStopInput> stops,
        IReadOnlyList<OptimizationVehicleInput> vehicles)
    {
        // Two-pass greedy assignment to prevent specialized (cold-chain / pallet) starvation
        var remaining = stops.ToList();
        var assignments = vehicles.ToDictionary(v => v.VehicleId, _ => new List<OptimizationStopInput>());
        var usedWeights = vehicles.ToDictionary(v => v.VehicleId, _ => 0.0);

        bool CanFit(OptimizationVehicleInput v, OptimizationStopInput s) =>
            (!s.IsColdChain || v.HasColdChain) &&
            (!s.IsPallet || v.CanCarryPallet) &&
            (!s.IsHighSecurity || v.IsHighSecurityCapable) &&
            (usedWeights[v.VehicleId] + s.WeightKg <= v.CapacityKg);

        // Pass 1: Assign specialized stops (ColdChain first, then HighSecurity, then Pallet) to matching vehicles
        var specializedStops = remaining
            .Where(s => s.IsColdChain || s.IsHighSecurity || s.IsPallet)
            .OrderByDescending(s => s.IsColdChain)
            .ThenByDescending(s => s.IsHighSecurity)
            .ThenByDescending(s => s.IsPallet)
            .ThenByDescending(s => s.WeightKg)
            .ToList();

        foreach (var stop in specializedStops)
        {
            var chosenVehicle = vehicles
                .Where(v => CanFit(v, stop))
                .OrderByDescending(v => stop.IsColdChain && v.HasColdChain)
                .ThenByDescending(v => stop.IsHighSecurity && v.IsSecureCourier)
                .ThenBy(v => v.CapacityKg - usedWeights[v.VehicleId])
                .FirstOrDefault();

            if (chosenVehicle != null)
            {
                assignments[chosenVehicle.VehicleId].Add(stop);
                usedWeights[chosenVehicle.VehicleId] += stop.WeightKg;
                remaining.Remove(stop);
            }
        }

        // Pass 2: Assign remaining general stops preferring non-cold-chain and non-SecureCourier vehicles first
        var orderedVehicles = vehicles
            .OrderBy(v => v.HasColdChain)
            .ThenBy(v => v.IsSecureCourier)
            .ThenByDescending(v => v.CapacityKg)
            .ToList();

        foreach (var vehicle in orderedVehicles)
        {
            if (remaining.Count == 0) break;

            var list = assignments[vehicle.VehicleId];
            double curLat = list.Count > 0 ? list[^1].Latitude : HubLatitude;
            double curLon = list.Count > 0 ? list[^1].Longitude : HubLongitude;

            while (true)
            {
                var candidate = remaining
                    .Where(s => CanFit(vehicle, s))
                    .OrderBy(s => HaversineKm(curLat, curLon, s.Latitude, s.Longitude) * (s.IsExpress ? 0.75 : 1.0))
                    .FirstOrDefault();

                if (candidate == null) break;

                list.Add(candidate);
                usedWeights[vehicle.VehicleId] += candidate.WeightKg;
                curLat = candidate.Latitude;
                curLon = candidate.Longitude;
                remaining.Remove(candidate);
            }
        }

        // Order each vehicle's stops by nearest-neighbor from Konak Hub (Express favored)
        var plans = new List<OptimizedVehiclePlan>();
        foreach (var vehicle in vehicles)
        {
            var pool = assignments[vehicle.VehicleId];
            if (pool.Count == 0) continue;

            var orderedIds = new List<int>(pool.Count);
            var localRemaining = pool.ToList();
            double curLat = HubLatitude;
            double curLon = HubLongitude;

            while (localRemaining.Count > 0)
            {
                var next = localRemaining
                    .OrderBy(s => HaversineKm(curLat, curLon, s.Latitude, s.Longitude) * (s.IsExpress ? 0.75 : 1.0))
                    .First();
                orderedIds.Add(next.ShipmentId);
                curLat = next.Latitude;
                curLon = next.Longitude;
                localRemaining.Remove(next);
            }

            plans.Add(new OptimizedVehiclePlan(vehicle.VehicleId, orderedIds));
        }

        return plans;
    }

    private static RoadDirectionsResult BuildFallbackDirections(IReadOnlyList<GeoCoordinate> orderedStops)
    {
        var path = new List<double[]> { new[] { HubLatitude, HubLongitude } };
        var legs = new List<LegMetric>();
        double curLat = HubLatitude;
        double curLon = HubLongitude;
        double totalKm = 0;
        int totalMin = 0;

        foreach (var stop in orderedStops)
        {
            var km = Math.Round(HaversineKm(curLat, curLon, stop.Latitude, stop.Longitude) * 1.32, 1);
            var mins = km < 0.1 ? 0 : Math.Max(2, (int)Math.Round((km / 35.0) * 60.0));
            totalKm += km;
            totalMin += mins;
            legs.Add(new LegMetric(km, mins));
            path.Add(new[] { Math.Round(stop.Latitude, 5), Math.Round(stop.Longitude, 5) });
            curLat = stop.Latitude;
            curLon = stop.Longitude;
        }

        return new RoadDirectionsResult(Math.Round(totalKm, 1), Math.Max(1, totalMin), path, legs, false);
    }

    public static double HaversineKm(double lat1, double lon1, double lat2, double lon2)
    {
        const double earthRadiusKm = 6371.0;
        var dLat = DegreesToRadians(lat2 - lat1);
        var dLon = DegreesToRadians(lon2 - lon1);
        var a = Math.Sin(dLat / 2) * Math.Sin(dLat / 2) +
                Math.Cos(DegreesToRadians(lat1)) * Math.Cos(DegreesToRadians(lat2)) *
                Math.Sin(dLon / 2) * Math.Sin(dLon / 2);
        return earthRadiusKm * 2 * Math.Atan2(Math.Sqrt(a), Math.Sqrt(1 - a));
    }

    private static double DegreesToRadians(double degrees) => degrees * Math.PI / 180.0;
}
