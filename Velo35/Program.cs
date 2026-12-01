using System.Text;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;
using Velo35.Data;
using Velo35.Services;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddControllers();
builder.Services.AddOpenApi();

// Frontend'in farklı porttan istek atabilmesi için CORS
builder.Services.AddCors(options =>
{
    options.AddPolicy("FrontendIzin", policy =>
    {
        policy.AllowAnyOrigin()
              .AllowAnyHeader()
              .AllowAnyMethod();
    });
});

// Veritabanı
builder.Services.AddDbContext<VeloDbContext>(options =>
    options.UseSqlite("Data Source=velo35.db"));

// Servisler
builder.Services.AddScoped<JwtService>();
builder.Services.AddHttpClient<GeminiService>();
builder.Services.AddScoped<LojistikMotoru>();

// JWT Kimlik Doğrulama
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
                Encoding.UTF8.GetBytes(builder.Configuration["Jwt:Key"]!))
        };
    });

builder.Services.AddAuthorization();

var app = builder.Build();

DbInitializer.SeedUsers(app);

if (app.Environment.IsDevelopment())
{
    app.MapOpenApi();
}

app.UseHttpsRedirection();

app.UseDefaultFiles();
app.UseStaticFiles();

app.UseCors("FrontendIzin");

app.UseAuthentication();
app.UseAuthorization();

app.MapControllers();

app.Run();