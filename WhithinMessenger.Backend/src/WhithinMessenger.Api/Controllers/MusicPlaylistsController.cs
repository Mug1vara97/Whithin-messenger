using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using WhithinMessenger.Api.Attributes;
using WhithinMessenger.Infrastructure.Database;

namespace WhithinMessenger.Api.Controllers;

[ApiController]
[RequireAuth]
[Route("api/music/playlists")]
public sealed class MusicPlaylistsController(WithinDbContext db) : ControllerBase
{
    private Guid UserId => (Guid)HttpContext.Items["UserId"]!;

    [HttpGet]
    public async Task<IActionResult> Get(CancellationToken cancellationToken)
    {
        var userId = UserId;
        var rows = await db.Database.SqlQuery<PlaylistRow>($"""
            SELECT "Revision", CAST("Lists" AS text) AS "Json"
            FROM "MusicPlaylists" WHERE "UserId" = {userId}
            """).ToListAsync(cancellationToken);
        var row = rows.SingleOrDefault();
        return Ok(new { userId, revision = row?.Revision ?? 0L, lists = JsonSerializer.Deserialize<JsonElement>(row?.Json ?? "[]") });
    }

    [HttpPut]
    [RequestSizeLimit(512 * 1024)]
    public async Task<IActionResult> Put(PlaylistWrite request, CancellationToken cancellationToken)
    {
        if (request.Revision < 0 || !IsValid(request.Lists))
            return BadRequest(new { error = "Некорректные данные плейлистов." });

        var userId = UserId;
        if (request.ExpectedUser != userId)
            return Conflict(new { error = "Аккаунт изменился." });
        var json = request.Lists.GetRawText();
        var revision = request.Revision;
        var affected = revision == 0
            ? await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "MusicPlaylists" ("UserId", "Revision", "Lists")
                VALUES ({userId}, 1, CAST({json} AS jsonb))
                ON CONFLICT ("UserId") DO NOTHING
                """, cancellationToken)
            : await db.Database.ExecuteSqlInterpolatedAsync($"""
                UPDATE "MusicPlaylists" SET "Revision" = "Revision" + 1, "Lists" = CAST({json} AS jsonb)
                WHERE "UserId" = {userId} AND "Revision" = {revision}
                """, cancellationToken);
        if (affected == 0)
            return Conflict(new { error = "Плейлисты изменены на другом устройстве." });
        return Ok(new { userId, revision = revision + 1, lists = request.Lists });
    }

    private static bool IsValid(JsonElement lists)
    {
        if (lists.ValueKind != JsonValueKind.Array || lists.GetArrayLength() > 200)
            return false;
        var ids = new HashSet<Guid>();
        foreach (var list in lists.EnumerateArray())
        {
            if (list.ValueKind != JsonValueKind.Object ||
                !list.TryGetProperty("id", out var id) || id.ValueKind != JsonValueKind.String ||
                !id.TryGetGuid(out var key) || key == Guid.Empty || !ids.Add(key) ||
                !list.TryGetProperty("title", out var title) || title.ValueKind != JsonValueKind.String ||
                string.IsNullOrWhiteSpace(title.GetString()) || title.GetString()!.Length > 60 ||
                !list.TryGetProperty("trackIds", out var tracks) || tracks.ValueKind != JsonValueKind.Array ||
                tracks.GetArrayLength() > 1000)
                return false;
            var seen = new HashSet<string>();
            foreach (var track in tracks.EnumerateArray())
                if (track.ValueKind != JsonValueKind.String || track.GetString() is not { Length: > 0 and <= 128 } trackId ||
                    string.IsNullOrWhiteSpace(trackId) || !seen.Add(trackId))
                    return false;
        }
        return true;
    }

    public sealed record PlaylistWrite(Guid ExpectedUser, long Revision, JsonElement Lists);
    public sealed record PlaylistRow(long Revision, string Json);
}
