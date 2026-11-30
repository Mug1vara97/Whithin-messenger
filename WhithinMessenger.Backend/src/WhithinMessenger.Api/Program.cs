using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using WhithinMessenger.Application;
using WhithinMessenger.Infrastructure;
using WhithinMessenger.Infrastructure.Database;
using WhithinMessenger.Api.Middleware;
using WhithinMessenger.Api.Hubs;
using WhithinMessenger.Application.Services;
using WhithinMessenger.Application.Options;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.IdentityModel.Tokens;
using System.Text;
using Scalar.AspNetCore;
using WhithinMessenger.Api.Services;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddControllers();
builder.Services.AddEndpointsApiExplorer();
builder.Services.AddOpenApi();

builder.Services.AddHttpContextAccessor();
builder.Services.AddHttpClient();
builder.Services.AddScoped<IFirebasePushSender, FirebasePushSender>();
builder.Services.AddScoped<ChatMessageNotificationService>();
builder.Services.AddScoped<IFriendRealtimeNotifier, FriendRealtimeNotifier>();
builder.Services.AddScoped<IProfileRealtimeNotifier, ProfileRealtimeNotifier>();
builder.Services.AddScoped<IE2eRealtimeNotifier, E2eRealtimeNotifier>();
builder.Services.AddScoped<IMessageReceiptService, MessageReceiptService>();
builder.Services.AddScoped<IUserPresenceBroadcastService, UserPresenceBroadcastService>();
builder.Services.Configure<WhithinMessenger.Api.Options.BotPlatformSettings>(
    builder.Configuration.GetSection(WhithinMessenger.Api.Options.BotPlatformSettings.SectionName));
builder.Services.AddScoped<IBotEventForwarder, BotEventForwarder>();
builder.Services.AddScoped<BotMemberJoinNotifier>();
builder.Services.AddScoped<IChatMessagePublisher, ChatMessagePublisher>();
builder.Services.AddHttpClient("bot-service", client =>
{
    client.Timeout = TimeSpan.FromSeconds(5);
});

builder.Services.AddScoped<WhithinMessenger.Application.Services.IFileService>(provider => 
{
    var logger = provider.GetRequiredService<ILogger<WhithinMessenger.Application.Services.FileService>>();
    var env = provider.GetRequiredService<IWebHostEnvironment>();
    return new WhithinMessenger.Application.Services.FileService(logger, env.WebRootPath);
});

builder.Services.AddScoped<WhithinMessenger.Application.Services.IVideoConverterService>(provider =>
{
    var logger = provider.GetRequiredService<ILogger<WhithinMessenger.Application.Services.VideoConverterService>>();
    return new WhithinMessenger.Application.Services.VideoConverterService(logger);
});

builder.Services.AddSingleton<WhithinMessenger.Application.Services.IVideoHlsBackgroundService,
    WhithinMessenger.Application.Services.VideoHlsBackgroundService>();
builder.Services.AddHostedService<UserPresenceStartupService>();

builder.Services.Configure<Microsoft.AspNetCore.Http.Features.FormOptions>(options =>
{
    options.MultipartBodyLengthLimit = long.MaxValue;
    options.ValueLengthLimit = int.MaxValue;
    options.MultipartHeadersLengthLimit = int.MaxValue;
});

builder.WebHost.ConfigureKestrel(options =>
{
    options.Limits.MaxRequestBodySize = null;
});

builder.Services.AddSignalR(options =>
{
    options.EnableDetailedErrors = true;
    options.MaximumReceiveMessageSize = 256 * 1024;
});
builder.Services.AddSingleton<IUserIdProvider, UserIdProvider>();

builder.Services.AddCors(options =>
{
    options.AddDefaultPolicy(policy =>
    {
        policy.WithOrigins(
                  "http://localhost:5173",     
                  "https://localhost:5173",    
                  "http://localhost:3001",     
                  "https://localhost:3001",    
                  "http://whithin.ru",         
                  "https://whithin.ru"         
              )
              .AllowAnyHeader()
              .AllowAnyMethod()
              .AllowCredentials();
    });
});

// Сессии заменены на JWT токены

builder.Services.AddApplication();
builder.Services.AddInfrastructure(builder.Configuration);
builder.Services.AddDistributedMemoryCache(); // Fallback when no Redis connection is configured.

// Application-слой (NotificationService) работает с IHubContext<Hub>; отдаём ему единый AppHub.
builder.Services.AddScoped<Microsoft.AspNetCore.SignalR.IHubContext<Microsoft.AspNetCore.SignalR.Hub>>(provider =>
{
    return (Microsoft.AspNetCore.SignalR.IHubContext<Microsoft.AspNetCore.SignalR.Hub>)provider.GetRequiredService<IHubContext<AppHub>>();
});

builder.Services.AddScoped<WhithinMessenger.Application.Services.INotificationService>(provider =>
{
    var notificationRepository = provider.GetRequiredService<WhithinMessenger.Domain.Interfaces.INotificationRepository>();
    var hubContext = provider.GetRequiredService<Microsoft.AspNetCore.SignalR.IHubContext<Microsoft.AspNetCore.SignalR.Hub>>();
    var tokenStore = provider.GetRequiredService<IUserPushTokenStore>();
    var firebasePushSender = provider.GetRequiredService<IFirebasePushSender>();
    return new WhithinMessenger.Application.Services.NotificationService(
        notificationRepository,
        hubContext,
        tokenStore,
        firebasePushSender
    );
});

// JWT Configuration - регистрируется в Infrastructure слое

builder.Services.AddAuthentication(options =>
{
    options.DefaultAuthenticateScheme = JwtBearerDefaults.AuthenticationScheme;
    options.DefaultChallengeScheme = JwtBearerDefaults.AuthenticationScheme;
}).AddJwtBearer(options =>
{
    var jwtSettings = builder.Configuration
        .GetRequiredSection(JwtSettings.SectionName)
        .Get<JwtSettings>()!;

    options.TokenValidationParameters = new TokenValidationParameters
    {
        ValidateIssuer = true,
        ValidateAudience = true,
        ValidateLifetime = true,
        ValidateIssuerSigningKey = true,
        ValidIssuer = jwtSettings.Issuer,
        ValidAudience = jwtSettings.Audience,
        IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(jwtSettings.Key)),
        ClockSkew = TimeSpan.Zero
    };

    // Для SignalR
    options.Events = new JwtBearerEvents
    {
        OnMessageReceived = context =>
        {
            var accessToken = context.Request.Query["access_token"];
            var path = context.HttpContext.Request.Path;
            if (!string.IsNullOrEmpty(accessToken) && HubRoutes.IsHubPath(path))
            {
                context.Token = accessToken;
            }
            return Task.CompletedTask;
        }
    };
});

builder.Services.AddAuthorization();


var app = builder.Build();

using (var scope = app.Services.CreateScope())
{
    var services = scope.ServiceProvider;
    try
    {
        var context = services.GetRequiredService<WithinDbContext>();
        
        await context.Database.MigrateAsync();
        await SavedMessagesChatTypeDataFix.ApplyAsync(context);
        try
        {
            await NewsChannelDataFix.ApplyAsync(context);
        }
        catch (Exception newsEx)
        {
            var logger = services.GetRequiredService<ILogger<Program>>();
            logger.LogError(newsEx, "NewsChannelDataFix failed; continuing startup");
        }
        
        Console.WriteLine("Database migrations applied successfully");
    }
    catch (Exception ex)
    {
        var logger = services.GetRequiredService<ILogger<Program>>();
        logger.LogError(ex, "An error occurred while migrating the database.");
        throw;
    }
}

app.MapOpenApi();
app.MapScalarApiReference();

app.UseCors();
app.UseHttpsRedirection();

// JWT Authentication
app.UseAuthentication();
app.UseAuthorization();

// Custom auth middleware for setting HttpContext.Items
app.UseSimpleAuth();

// Middleware для обработки CORS для статических файлов
app.Use(async (context, next) =>
{
    if (context.Request.Path.StartsWithSegments("/uploads"))
    {
        context.Response.Headers.Append("Access-Control-Allow-Origin", "*");
        context.Response.Headers.Append("Access-Control-Allow-Methods", "GET, OPTIONS");
        context.Response.Headers.Append("Access-Control-Allow-Headers", "Content-Type");
        context.Response.Headers.Append("Cross-Origin-Resource-Policy", "cross-origin");
        
        if (context.Request.Method == "OPTIONS")
        {
            context.Response.StatusCode = 200;
            return;
        }
    }
    
    await next();
});

app.UseStaticFiles();

app.UseStaticFiles(new StaticFileOptions
{
    FileProvider = new Microsoft.Extensions.FileProviders.PhysicalFileProvider(
        Path.Combine(Directory.GetCurrentDirectory(), "wwwroot", "uploads")),
    RequestPath = "/uploads",
    ContentTypeProvider = new Microsoft.AspNetCore.StaticFiles.FileExtensionContentTypeProvider
    {
        Mappings =
        {
            [".m3u8"] = "application/vnd.apple.mpegurl",
            [".ts"] = "video/mp2t",
            [".apk"] = "application/vnd.android.package-archive",
        }
    },
    OnPrepareResponse = ctx =>
    {
        // Добавляем CORS заголовки для статических файлов
        ctx.Context.Response.Headers.Append("Access-Control-Allow-Origin", "*");
        ctx.Context.Response.Headers.Append("Access-Control-Allow-Methods", "GET");
        ctx.Context.Response.Headers.Append("Access-Control-Allow-Headers", "Content-Type");
        ctx.Context.Response.Headers.Append("Cross-Origin-Resource-Policy", "cross-origin");
    }
});


app.MapControllers();

// Единый хаб. Основной маршрут — /hub. Старые маршруты (/chatlisthub, /groupchathub, ...)
// указывают на тот же AppHub, чтобы не ломать уже установленные клиенты (Android);
// все соединения при этом живут в одном HubLifetimeManager<AppHub> и получают одни и те же события.
foreach (var hubPath in HubRoutes.All)
{
    app.MapHub<AppHub>(hubPath, options =>
    {
        options.Transports = Microsoft.AspNetCore.Http.Connections.HttpTransportType.WebSockets;
    });
}

app.Run();
