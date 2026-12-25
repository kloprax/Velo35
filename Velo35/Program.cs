using System.Security.Claims;
using System.Text;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;
using Velo35.Data;
using Velo35.Services;

const string DefaultDevJwtFallbackKey = "Velo35_Izmir_Lojistik_Super_Gizli_Anahtar_2026!";

var builder = WebApplication.CreateBuilder(args);

var configuredJwtKey = builder.Configuration["Jwt:Key"];
if (!builder.Environment.IsDevelopment())
{
    if (string.IsNullOrWhiteSpace(configuredJwtKey) ||
        configuredJwtKey.Length < 32 ||
        string.Equals(configuredJwtKey.Trim(), DefaultDevJwtFallbackKey, StringComparison.Ordinal))
    {
        throw new InvalidOperationException(
            "Güvenlik hatası: Production ortamında en az 32 karakterli, varsayılandan farklı bir Jwt:Key ortam değişkeni tanımlanmalıdır.");
    }
}

builder.Services.AddControllers();
builder.Services.AddOpenApi();

// Reverse proxy (Azure App Service / Nginx) arkasında gerçek istemci IP'sini koru (ForwardLimit = 1 ile X-Forwarded-For sahteciliğini engelle)
builder.Services.Configure<ForwardedHeadersOptions>(options =>
{
    options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
    options.ForwardLimit = 1;
    options.KnownIPNetworks.Clear();
    options.KnownProxies.Clear();
});

builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.OnRejected = async (context, ct) =>
    {
        context.HttpContext.Response.StatusCode = StatusCodes.Status429TooManyRequests;
        context.HttpContext.Response.ContentType = "application/json; charset=utf-8";
        await context.HttpContext.Response.WriteAsJsonAsync(new
        {
            message = "Çok fazla istek gönderdiniz. Güvenlik ve spam koruması nedeniyle lütfen kısa bir süre bekleyip tekrar deneyin."
        }, ct);
    };

    static string GetClientIp(HttpContext http) =>
        http.Connection.RemoteIpAddress?.ToString() ?? "unknown";

    options.AddPolicy("auth-login", http =>
        RateLimitPartition.GetFixedWindowLimiter(GetClientIp(http), _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 10,
            Window = TimeSpan.FromMinutes(5),
            QueueLimit = 0
        }));

    options.AddPolicy("public-track", http =>
        RateLimitPartition.GetFixedWindowLimiter(GetClientIp(http), _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 30,
            Window = TimeSpan.FromMinutes(1),
            QueueLimit = 0
        }));

    options.AddPolicy("public-quote", http =>
        RateLimitPartition.GetFixedWindowLimiter(GetClientIp(http), _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 120,
            Window = TimeSpan.FromMinutes(1),
            QueueLimit = 0
        }));

    options.AddPolicy("public-ai", http =>
        RateLimitPartition.GetFixedWindowLimiter(GetClientIp(http), _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 18,
            Window = TimeSpan.FromMinutes(1),
            QueueLimit = 0
        }));

    options.AddPolicy("public-manual", http =>
        RateLimitPartition.GetFixedWindowLimiter(GetClientIp(http), _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 15,
            Window = TimeSpan.FromMinutes(5),
            QueueLimit = 0
        }));

    options.AddPolicy("public-ai-bulk", http =>
        RateLimitPartition.GetFixedWindowLimiter(GetClientIp(http), _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 6,
            Window = TimeSpan.FromMinutes(5),
            QueueLimit = 0
        }));

    options.AddPolicy("public-contact", http =>
        RateLimitPartition.GetFixedWindowLimiter(GetClientIp(http), _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 5,
            Window = TimeSpan.FromMinutes(5),
            QueueLimit = 0
        }));
});

var configuredCorsOrigins = builder.Configuration
    .GetSection("Cors:AllowedOrigins")
    .Get<string[]>()?
    .Where(o => !string.IsNullOrWhiteSpace(o))
    .Select(o => o.Trim().TrimEnd('/'))
    .Distinct(StringComparer.OrdinalIgnoreCase)
    .ToArray();

var productionAllowedOrigins = configuredCorsOrigins is { Length: > 0 }
    ? configuredCorsOrigins
    : new[] { "https://velo35-beta.azurewebsites.net" };

builder.Services.AddCors(options =>
{
    options.AddPolicy("AllowFrontend", policy =>
    {
        if (builder.Environment.IsDevelopment())
        {
            policy.AllowAnyOrigin()
                  .AllowAnyHeader()
                  .AllowAnyMethod();
        }
        else
        {
            policy.WithOrigins(productionAllowedOrigins)
                  .AllowAnyHeader()
                  .AllowAnyMethod();
        }
    });
});

var sqliteConnectionString = builder.Configuration.GetConnectionString("DefaultConnection")
    ?? "Data Source=velo35.db";

var sqliteBuilder = new SqliteConnectionStringBuilder(sqliteConnectionString);
if (!string.IsNullOrWhiteSpace(sqliteBuilder.DataSource) &&
    !string.Equals(sqliteBuilder.DataSource, ":memory:", StringComparison.OrdinalIgnoreCase))
{
    var dbDirectory = Path.GetDirectoryName(Path.GetFullPath(sqliteBuilder.DataSource));
    if (!string.IsNullOrEmpty(dbDirectory))
        Directory.CreateDirectory(dbDirectory);
}

builder.Services.AddDbContext<VeloDbContext>(options =>
    options.UseSqlite(sqliteConnectionString));

builder.Services.AddScoped<JwtService>();
builder.Services.AddHttpClient<GeminiService>(client =>
{
    client.Timeout = TimeSpan.FromSeconds(90);
});
builder.Services.AddHttpClient<OpenRouteService>(client =>
{
    client.Timeout = TimeSpan.FromSeconds(25);
});
builder.Services.AddHttpClient<EmailService>(client =>
{
    client.Timeout = TimeSpan.FromSeconds(15);
});
builder.Services.AddHttpClient<AzureSpeechService>(client =>
{
    client.Timeout = TimeSpan.FromSeconds(15);
});
builder.Services.AddHttpClient<GeminiTtsService>(client =>
{
    client.Timeout = TimeSpan.FromSeconds(25);
});
builder.Services.AddScoped<LogisticsEngine>();

builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(options =>
    {
        options.TokenValidationParameters = new TokenValidationParameters
        {
            ValidateIssuer = true,
            ValidateAudience = true,
            ValidateLifetime = true,
            ValidateIssuerSigningKey = true,
            ValidIssuer = builder.Configuration["Jwt:Issuer"],
            ValidAudience = builder.Configuration["Jwt:Audience"],
            IssuerSigningKey = new SymmetricSecurityKey(
                Encoding.UTF8.GetBytes(configuredJwtKey!))
        };

        // Silinen, pasife alınan veya rolü değişen personelin eski JWT token'ını anında geçersiz kıl
        options.Events = new JwtBearerEvents
        {
            OnTokenValidated = async context =>
            {
                var idClaim = context.Principal?.FindFirstValue(ClaimTypes.NameIdentifier);
                var roleClaim = context.Principal?.FindFirstValue(ClaimTypes.Role);
                if (!int.TryParse(idClaim, out var userId))
                {
                    context.Fail("Geçersiz kullanıcı kimliği.");
                    return;
                }

                var db = context.HttpContext.RequestServices.GetRequiredService<VeloDbContext>();
                var activeUser = await db.Users
                    .AsNoTracking()
                    .Where(u => u.Id == userId && u.IsActive)
                    .Select(u => new { u.Id, u.Role })
                    .FirstOrDefaultAsync(context.HttpContext.RequestAborted);

                if (activeUser == null || !string.Equals(activeUser.Role.ToString(), roleClaim, StringComparison.Ordinal))
                {
                    context.Fail("Oturum artık aktif değil.");
                }
            }
        };
    });

builder.Services.AddAuthorization();

var app = builder.Build();

DbInitializer.SeedUsers(app);

if (app.Environment.IsDevelopment())
{
    app.MapOpenApi();
}
else
{
    // Production'da beklenmeyen hatalarda stack trace / iç detay sızdırmadan temiz JSON dön
    app.UseExceptionHandler(errorApp =>
    {
        errorApp.Run(async context =>
        {
            context.Response.StatusCode = StatusCodes.Status500InternalServerError;
            context.Response.ContentType = "application/json; charset=utf-8";
            await context.Response.WriteAsJsonAsync(new
            {
                message = "İşlem sırasında beklenmeyen bir sunucu hatası oluştu. Lütfen kısa bir süre sonra tekrar deneyin."
            });
        });
    });
    app.UseHsts();
}

app.UseForwardedHeaders();
app.UseHttpsRedirection();

// Tüm HTML sayfaları ve API yanıtları için zorunlu tarayıcı güvenlik başlıkları (Strict CSP + Anti-Clickjacking)
const string contentSecurityPolicy =
    "default-src 'self'; " +
    "script-src 'self' 'wasm-unsafe-eval' https://unpkg.com https://cdn.sheetjs.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; " +
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com; " +
    "font-src 'self' https://fonts.gstatic.com data:; " +
    "img-src 'self' data: blob: https://*.tile.openstreetmap.org https://unpkg.com; " +
    "media-src 'self' blob:; " +
    "connect-src 'self' blob: https://*.tile.openstreetmap.org; " +
    "object-src 'none'; " +
    "base-uri 'self'; " +
    "form-action 'self'; " +
    "frame-ancestors 'none'";

app.Use(async (context, next) =>
{
    var headers = context.Response.Headers;
    headers["Content-Security-Policy"] = contentSecurityPolicy;
    headers["X-Content-Type-Options"] = "nosniff";
    headers["X-Frame-Options"] = "DENY";
    headers["Referrer-Policy"] = "strict-origin-when-cross-origin";
    headers["Permissions-Policy"] = "microphone=(self), geolocation=(), camera=(self), payment=(), usb=()";
    await next();
});

var staticContentTypeProvider = new Microsoft.AspNetCore.StaticFiles.FileExtensionContentTypeProvider();
staticContentTypeProvider.Mappings[".wasm"] = "application/wasm";

app.UseDefaultFiles();
app.UseStaticFiles(new StaticFileOptions
{
    ContentTypeProvider = staticContentTypeProvider,
    OnPrepareResponse = ctx =>
    {
        if (ctx.File.Name.EndsWith(".html", StringComparison.OrdinalIgnoreCase))
        {
            ctx.Context.Response.Headers["Cache-Control"] = "no-cache, no-store, must-revalidate";
            ctx.Context.Response.Headers["Pragma"] = "no-cache";
            ctx.Context.Response.Headers["Expires"] = "0";
        }
    }
});

app.UseCors("AllowFrontend");
app.UseRateLimiter();

app.UseAuthentication();
app.UseAuthorization();

app.MapGet("/health", () => Results.Ok(new
{
    status = "ok",
    timestampUtc = DateTime.UtcNow
}));

app.MapControllers();

app.Run();

public partial class Program { }
