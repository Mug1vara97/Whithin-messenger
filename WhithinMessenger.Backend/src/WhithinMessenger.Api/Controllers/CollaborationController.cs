using MediatR;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using WhithinMessenger.Api.Hubs;
using WhithinMessenger.Application.CommandsAndQueries.Messages.DeleteMessage;
using WhithinMessenger.Infrastructure.Database;

public record DeviceRow(Guid Id, string Label, DateTimeOffset Created, bool Current);
public record ReactionRow(Guid Message, string Emoji, int Count, bool Mine);
public record TimerRow(Guid Message, long Due);
public record PageRow(string Url, long Stamp, bool Mine, bool CanBack, bool CanForward);
public record ChatSnapshot(Guid[] Messages);
public record ChatChange(string Kind, Guid? Message, string? Emoji, int? Seconds, string? Url);

[ApiController, Authorize, Route("api/together")]
public class CollaborationController(WithinDbContext db) : ControllerBase
{
    Guid Actor => (Guid)HttpContext.Items["VerifiedHubUser"]!;
    Guid Session => (Guid)HttpContext.Items["DeviceSession"]!;

    [HttpGet("sessions")]
    public Task<List<DeviceRow>> Sessions() => db.Database.SqlQuery<DeviceRow>($"""
        SELECT t."Id", coalesce(d.label,'Устройство') AS "Label", t."CreatedDate" AS "Created",
            t."Id"={Session} AS "Current"
        FROM "RefreshTokens" t LEFT JOIN wh_device d ON d.id=t."Id"
        WHERE t."UserId"={Actor} AND t."ExpirationDate">now()
        ORDER BY "Current" DESC, "Created" DESC
        """).ToListAsync();

    [HttpDelete("sessions/{id:guid}")]
    public async Task<IActionResult> Revoke(Guid id)
    {
        if (id == Session) return BadRequest();
        if (await db.RefreshTokens.Where(t => t.Id == id && t.UserId == Actor).ExecuteDeleteAsync() != 1) return NotFound();
        SessionFilter.Disconnect(id);
        return NoContent();
    }

    async Task<bool> Allowed(Guid chat)
    {
        var room = await db.Chats.AsNoTracking().FirstOrDefaultAsync(c => c.Id == chat);
        if (room == null) return false;
        var member = await db.Members.AnyAsync(m => m.ChatId == chat && m.UserId == Actor);
        if (room.ServerId is not Guid server) return member;
        if (await db.Servers.AnyAsync(s => s.Id == server && s.OwnerId == Actor)) return true;
        if (!await db.ServerMembers.AnyAsync(s => s.ServerId == server && s.UserId == Actor)) return false;
        if (!room.IsPrivate || member) return true;
        var roles = (room.AllowedRoleIds ?? "").Split(',').Select(x =>
            Guid.TryParse(x.Trim(' ', '[', ']', '"'), out var id) ? id : Guid.Empty).ToArray();
        return await db.UserServerRoles.AnyAsync(r => r.ServerId == server && r.User.Id == Actor && roles.Contains(r.RoleId));
    }

    [HttpPost("{chat:guid}/state")]
    public async Task<IActionResult> State(Guid chat, ChatSnapshot input)
    {
        if (input.Messages.Length > 500) return BadRequest();
        if (!await Allowed(chat)) return Forbid();
        var ids = input.Messages;
        var reactions = await db.Database.SqlQuery<ReactionRow>($"""
            SELECT message AS "Message", emoji AS "Emoji", count(*)::int AS "Count", bool_or(actor={Actor}) AS "Mine"
            FROM wh_reaction JOIN "Messages" m ON m."Id"=message
            WHERE m."ChatId"={chat} AND message=ANY({ids}) GROUP BY message,emoji ORDER BY emoji
            """).ToListAsync();
        var timers = await db.Database.SqlQuery<TimerRow>($"""
            SELECT message AS "Message", (extract(epoch from due)*1000)::bigint AS "Due"
            FROM wh_expiry JOIN "Messages" m ON m."Id"=message
            WHERE m."ChatId"={chat} AND message=ANY({ids})
            """).ToListAsync();
        var pages = await db.Database.SqlQuery<PageRow>($"""
            SELECT url AS "Url", (extract(epoch from stamp)*1000)::bigint AS "Stamp", actor={Actor} AS "Mine",
                cardinality(previous)>0 AS "CanBack", cardinality(following)>0 AS "CanForward"
            FROM wh_page WHERE chat={chat} AND stamp>now()-interval '2 hours'
            """).ToListAsync();
        return Ok(new { reactions, timers, page = pages.FirstOrDefault() });
    }

    [HttpPost("{chat:guid}")]
    public async Task<IActionResult> Change(Guid chat, ChatChange change)
    {
        if (!await Allowed(chat)) return Forbid();
        if (change.Kind == "stop")
        {
            await db.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM wh_page WHERE chat={chat} AND actor={Actor}");
            return NoContent();
        }
        if (change.Kind is "back" or "forward" or "reload")
        {
            var back = change.Kind == "back";
            var changed = change.Kind == "reload"
                ? await db.Database.ExecuteSqlInterpolatedAsync($"UPDATE wh_page SET stamp=now(), actor={Actor} WHERE chat={chat} AND stamp>now()-interval '2 hours'")
                : await db.Database.ExecuteSqlInterpolatedAsync($"""
                    UPDATE wh_page SET stamp=now(), actor={Actor},
                        url=CASE WHEN {back} THEN previous[1] ELSE following[1] END,
                        previous=CASE WHEN {back} THEN previous[2:] ELSE array_prepend(url,previous) END,
                        following=CASE WHEN {back} THEN array_prepend(url,following) ELSE following[2:] END
                    WHERE chat={chat} AND stamp>now()-interval '2 hours'
                        AND CASE WHEN {back} THEN cardinality(previous) ELSE cardinality(following) END > 0
                    """);
            return changed == 1 ? NoContent() : Conflict();
        }
        if (change.Kind == "page")
        {
            if (change.Url is not { Length: <= 2048 } ||
                !Uri.TryCreate(change.Url, UriKind.Absolute, out var url) || url.Scheme != "https" ||
                url.UserInfo.Length != 0 || url.IsLoopback || url.HostNameType != UriHostNameType.Dns ||
                !url.Host.Contains('.') || url.Host.EndsWith(".local") || url.Host.EndsWith(".localhost"))
                return BadRequest();
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO wh_page(chat,actor,url,stamp) VALUES ({chat},{Actor},{url.AbsoluteUri},now())
                ON CONFLICT(chat) DO UPDATE SET url=excluded.url,actor=excluded.actor,stamp=now(),
                    previous=CASE WHEN wh_page.stamp>now()-interval '2 hours'
                        THEN array_prepend(wh_page.url,wh_page.previous[1:19]) ELSE ARRAY[]::text[] END,
                    following=ARRAY[]::text[]
                """);
            return NoContent();
        }
        if (change.Message is not Guid id) return BadRequest();
        var owner = await db.Messages.Where(m => m.Id == id && m.ChatId == chat)
            .Select(m => (Guid?)m.UserId).SingleOrDefaultAsync();
        if (owner == null) return NotFound();
        if (change.Kind == "timer" && owner == Actor && change.Seconds is 0 or 60 or 3600 or 86400 or 604800)
        {
            if (change.Seconds == 0)
                await db.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM wh_expiry WHERE message={id} AND due>now()");
            else
            {
                var due = DateTime.UtcNow.AddSeconds(change.Seconds.Value);
                await db.Database.ExecuteSqlInterpolatedAsync($"""
                    INSERT INTO wh_expiry VALUES ({id},{due})
                    ON CONFLICT(message) DO UPDATE SET due=excluded.due WHERE wh_expiry.due>now()
                    """);
            }
            return NoContent();
        }
        if (change.Emoji is not ("👍" or "❤️" or "😂" or "🔥" or "👏" or "😍" or "🥰" or "😁" or "🤣" or "🤔" or "😮" or "😢" or "😭" or "😡" or "👎" or "🤝" or "🙏" or "🎉" or "💯" or "👀" or "😎" or "💔" or "🤯" or "🤩")) return BadRequest();
        if (change.Kind == "add")
            await db.Database.ExecuteSqlInterpolatedAsync($"INSERT INTO wh_reaction VALUES ({id},{Actor},{change.Emoji}) ON CONFLICT DO NOTHING");
        else if (change.Kind == "remove")
            await db.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM wh_reaction WHERE message={id} AND actor={Actor} AND emoji={change.Emoji}");
        else return BadRequest();
        return NoContent();
    }
}

public class ExpiryWorker(IServiceScopeFactory factory, ILogger<ExpiryWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken token)
    {
        while (!token.IsCancellationRequested)
        {
            try
            {
                await using var scope = factory.CreateAsyncScope();
                var sp = scope.ServiceProvider;
                var db = sp.GetRequiredService<WithinDbContext>();
                await db.Database.ExecuteSqlRawAsync("DELETE FROM wh_page WHERE stamp < now()-interval '2 hours'", token);
                await using var tx = await db.Database.BeginTransactionAsync(token);
                var ids = await db.Database.SqlQueryRaw<Guid>(
                    "SELECT message FROM wh_expiry WHERE due<=now() ORDER BY due LIMIT 50 FOR UPDATE SKIP LOCKED").ToListAsync(token);
                var deleted = new List<(Guid Chat, Guid Id)>();
                foreach (var id in ids)
                {
                    var msg = await db.Messages.AsNoTracking().SingleAsync(m => m.Id == id, token);
                    var result = await sp.GetRequiredService<IMediator>().Send(new DeleteMessageCommand(id, msg.UserId, AutomaticExpiry: true), token);
                    if (result.Success) deleted.Add((msg.ChatId, id));
                    else logger.LogWarning("Expiry failed for {Message}: {Error}", id, result.ErrorMessage);
                }
                await tx.CommitAsync(token);
                foreach (var item in deleted)
                {
                    await sp.GetRequiredService<IHubContext<AppHub>>().Clients.Group(HubGroups.Chat(item.Chat))
                        .SendAsync("MessageDeleted", item.Id, token);
                }
            }
            catch (Exception ex) when (!token.IsCancellationRequested) { logger.LogError(ex, "Expiry worker failed"); }
            await Task.Delay(3000, token);
        }
    }
}

public class SessionFilter : IHubFilter
{
    static readonly System.Collections.Concurrent.ConcurrentDictionary<string, (Guid Id, Action Abort)> Active = new();
    public static void Disconnect(Guid id)
    {
        foreach (var connection in Active.Values)
            if (connection.Id == id) connection.Abort();
    }
    public async Task OnConnectedAsync(HubLifetimeContext context, Func<HubLifetimeContext, Task> next)
    {
        var client = context.Context;
        if (client.GetHttpContext()?.Items["DeviceSession"] is Guid id)
            Active[client.ConnectionId] = (id, client.Abort);
        await next(context);
    }
    public Task OnDisconnectedAsync(HubLifetimeContext context, Exception? ex, Func<HubLifetimeContext, Exception?, Task> next)
    {
        Active.TryRemove(context.Context.ConnectionId, out _);
        return next(context, ex);
    }
}
