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
        var activity = new Activity(name, request.Kind,
            previous?.Name == name && previous.Kind == request.Kind ? previous.StartedAt : DateTimeOffset.UtcNow,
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

    public sealed record UpdateActivity(string? Name, string? Kind, string? ApplicationId = null, string? IconHash = null);
    public sealed record Activity(string Name, string Kind, DateTimeOffset StartedAt, string? ApplicationId = null, string? IconHash = null);
}
