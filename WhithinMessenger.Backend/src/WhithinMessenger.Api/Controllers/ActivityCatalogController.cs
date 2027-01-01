using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;

namespace WhithinMessenger.Api.Controllers;

[ApiController]
[Route("api/activity")]
public sealed class ActivityCatalogController : ControllerBase
{
    private static readonly HttpClient Discord = new(new SocketsHttpHandler
    {
        AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Brotli,
        AllowAutoRedirect = false,
    })
    {
        Timeout = TimeSpan.FromSeconds(15),
        MaxResponseContentBufferSize = 24 * 1024 * 1024,
    };
    private static readonly SemaphoreSlim RefreshLock = new(1);
    private static byte[]? catalog;
    private static DateTimeOffset refreshAfter;

    [HttpGet("catalog")]
    [ResponseCache(Duration = 3600)]
    public async Task<IActionResult> GetCatalog(CancellationToken cancellationToken)
    {
        await RefreshLock.WaitAsync(cancellationToken);
        try
        {
            if (DateTimeOffset.UtcNow >= refreshAfter)
            {
                try
                {
                    using var response = await Discord.GetAsync(
                        "https://discord.com/api/v10/applications/detectable", cancellationToken);
                    response.EnsureSuccessStatusCode();
                    var body = await response.Content.ReadAsByteArrayAsync(cancellationToken);
                    var applications = JsonSerializer.Deserialize<DiscordApplication[]>(body);
                    var games = applications?
                        .Where(app => app.id?.Length is >= 16 and <= 21 && !string.IsNullOrWhiteSpace(app.name))
                        .Select(app => new
                        {
                            id = app.id,
                            name = app.name!.Trim()[..Math.Min(app.name.Trim().Length, 80)],
                            icon_hash = app.icon_hash,
                            executables = WindowsExecutables(app),
                        })
                        .Where(app => app.executables.Length > 0).ToArray();
                    if (games is { Length: > 0 })
                    {
                        catalog = JsonSerializer.SerializeToUtf8Bytes(games);
                        refreshAfter = DateTimeOffset.UtcNow.AddHours(24);
                    }
                    else refreshAfter = DateTimeOffset.UtcNow.AddMinutes(2);
                }
                catch (Exception error) when (error is HttpRequestException or JsonException or TaskCanceledException)
                {
                    refreshAfter = DateTimeOffset.UtcNow.AddMinutes(2);
                }
            }
            return catalog is null ? StatusCode(503) : File(catalog, "application/json");
        }
        finally
        {
            RefreshLock.Release();
        }
    }

    [HttpGet("icon/{applicationId}/{hash}")]
    [ResponseCache(Duration = 604800)]
    public async Task<IActionResult> GetIcon(string applicationId, string hash, CancellationToken cancellationToken)
    {
        if (!IsIconReference(applicationId, hash)) return NotFound();
        try
        {
            using var response = await Discord.GetAsync(
                $"https://cdn.discordapp.com/app-icons/{applicationId}/{hash}.webp?size=128", cancellationToken);
            if (!response.IsSuccessStatusCode) return NotFound();
            return File(await response.Content.ReadAsByteArrayAsync(cancellationToken), "image/webp");
        }
        catch (HttpRequestException)
        {
            return StatusCode(503);
        }
    }

    internal static bool IsIconReference(string? applicationId, string? hash) =>
        applicationId is { Length: >= 16 and <= 21 } && applicationId.All(char.IsAsciiDigit) &&
        hash is { Length: 32 } && hash.All(char.IsAsciiHexDigit);

    private static string[] WindowsExecutables(DiscordApplication app)
    {
        var files = (app.executables ?? [])
            .Where(file => file.os == "win32" && !file.is_launcher && !string.IsNullOrWhiteSpace(file.name))
            .Select(file => file.name!);

        // Discord lists Forza Horizon 6 with artwork but no Windows executable.
        // Match only the verified application ID, retaining any future upstream rules.
        if (app.id == "1445163122284429375")
            files = files.Append("forzahorizon6.exe");

        return files.Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    }

    private sealed record DiscordApplication(string? id, string? name, string? icon_hash, DiscordExecutable[]? executables);
    private sealed record DiscordExecutable(string? name, string? os, bool is_launcher);
}
