using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Caching.Distributed;
using WhithinMessenger.Api.Attributes;
using WhithinMessenger.Domain.Interfaces;
using WhithinMessenger.Domain.Models;

namespace WhithinMessenger.Api.Controllers;

[ApiController]
[RequireAuth]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/activity")]
public sealed class UserActivityController(
    IDistributedCache cache,
    IFriendshipRepository friendships) : ControllerBase
{
    private static readonly TimeSpan Lifetime = TimeSpan.FromSeconds(75);
    private Guid CurrentUserId => (Guid)HttpContext.Items["UserId"]!;
    private static string Key(Guid id) => $"desktop-activity:v1:{id:D}";

    [HttpGet("{userId:guid}")]
    public async Task<IActionResult> Get(Guid userId, CancellationToken cancellationToken)
    {
        if (userId != CurrentUserId &&
            (await friendships.GetByUsersAsync(CurrentUserId, userId, cancellationToken))?.Status != FriendshipStatus.Accepted)
        {
            return NoContent();
        }

        var activity = await ReadAsync(userId, cancellationToken);
        return activity is null ? NoContent() : Ok(activity);
    }

    [HttpGet("friends")]
    public async Task<IActionResult> Friends(CancellationToken cancellationToken)
    {
        var me = CurrentUserId;
        var games = new Dictionary<Guid, Activity>();
        var links = await friendships.GetFriendsAsync(me, cancellationToken);
        foreach (var link in links.Where(link => link.Status == FriendshipStatus.Accepted))
        {
            var id = link.RequesterId == me ? link.AddresseeId : link.RequesterId;
            if (await ReadAsync(id, cancellationToken) is { Kind: "game" } game)
                games[id] = game;
        }
        return Ok(games);
    }

    [HttpPut("me")]
    public async Task<IActionResult> Publish(UpdateActivity request, CancellationToken cancellationToken)
    {
        var name = request.Name?.Trim();
        if (string.IsNullOrEmpty(name) || name.Length > 80 || name.Any(char.IsControl) ||
            request.Kind is not ("game" or "app"))
        {
            return BadRequest(new { error = "Некорректная активность" });
        }

        var previous = await ReadAsync(CurrentUserId, cancellationToken);
        var artwork = ActivityCatalogController.IsIconReference(request.ApplicationId, request.IconHash);
        var now = DateTimeOffset.UtcNow;
        var start = previous?.Name == name && previous.Kind == request.Kind ? previous.StartedAt : now;
        if (request.Kind == "game" && request.StartedAt is { } launch &&
            launch >= now.AddDays(-30) && launch <= now)
            start = launch.ToUniversalTime();
        var activity = new Activity(name, request.Kind, start,
            artwork ? request.ApplicationId : null, artwork ? request.IconHash : null);
        await cache.SetStringAsync(Key(CurrentUserId), JsonSerializer.Serialize(activity),
            new DistributedCacheEntryOptions { AbsoluteExpirationRelativeToNow = Lifetime }, cancellationToken);
        return Ok(activity);
    }

    [HttpDelete("me")]
    public async Task<IActionResult> Clear(CancellationToken cancellationToken)
    {
        await cache.RemoveAsync(Key(CurrentUserId), cancellationToken);
        return NoContent();
    }

    private async Task<Activity?> ReadAsync(Guid userId, CancellationToken cancellationToken)
    {
        var json = await cache.GetStringAsync(Key(userId), cancellationToken);
        return json is null ? null : JsonSerializer.Deserialize<Activity>(json);
    }

    public sealed record UpdateActivity(string? Name, string? Kind, string? ApplicationId = null, string? IconHash = null, DateTimeOffset? StartedAt = null);
    public sealed record Activity(string Name, string Kind, DateTimeOffset StartedAt, string? ApplicationId = null, string? IconHash = null);
}
