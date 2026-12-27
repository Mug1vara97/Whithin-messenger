using Microsoft.EntityFrameworkCore;
using Microsoft.AspNetCore.Mvc;
using WhithinMessenger.Api.Attributes;
using WhithinMessenger.Api.Services;
using WhithinMessenger.Infrastructure.Database;
using WhithinMessenger.Application.CommandsAndQueries.Messages.SendMessage;
using MediatR;

public record ScheduledRow(Guid Id, Guid Owner, Guid Chat, string Body, DateTime Due, bool Failed);
public record ScheduleRequest(string Body, DateTimeOffset Due);

[ApiController,RequireAuth,Route("api/schedule/{chat:guid}")]
public class ScheduleController(WithinDbContext db): ControllerBase
{
    Guid Owner => (Guid)HttpContext.Items["UserId"]!;
    [HttpGet]
    public Task<List<ScheduledRow>> List(Guid chat) => db.Database.SqlQuery<ScheduledRow>($"""
        SELECT id AS "Id",owner AS "Owner",chat AS "Chat",body AS "Body",due AS "Due",failed AS "Failed"
        FROM wh_schedule WHERE owner={Owner} AND chat={chat} ORDER BY due
        """).ToListAsync();

    [HttpPost]
    public async Task<IActionResult> Add(Guid chat, ScheduleRequest request)
    {
        var due=request.Due.UtcDateTime;
        if(string.IsNullOrWhiteSpace(request.Body)||request.Body.Length>4000||due<=DateTime.UtcNow) return BadRequest();
        var count=await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO wh_schedule(id,owner,chat,body,due)
            SELECT {Guid.NewGuid()},{Owner},{chat},{request.Body},{due}
            WHERE (SELECT count(*) FROM wh_schedule WHERE owner={Owner})<100
            """);
        return count==1 ? Ok() : BadRequest();
    }

    [HttpDelete("{id:guid}")]
    public async Task<IActionResult> Cancel(Guid chat, Guid id)
    {
        var n=await db.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM wh_schedule WHERE id={id} AND owner={Owner} AND chat={chat}");
        return n==1 ? Ok() : NotFound();
    }
}

public class ScheduleWorker(IServiceScopeFactory factory, ILogger<ScheduleWorker> log):BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken token)
    {
        while(!token.IsCancellationRequested)
        {
            try
            {
                await using var scope=factory.CreateAsyncScope();
                var services=scope.ServiceProvider;
                var db=services.GetRequiredService<WithinDbContext>();
                await using var tx=await db.Database.BeginTransactionAsync(token);
                var rows=await db.Database.SqlQueryRaw<ScheduledRow>("""
                    SELECT id AS "Id",owner AS "Owner",chat AS "Chat",body AS "Body",due AS "Due",failed AS "Failed"
                    FROM wh_schedule WHERE NOT failed AND due<=now() ORDER BY due LIMIT 1 FOR UPDATE SKIP LOCKED
                    """).ToListAsync(token);
                if(rows.Count>0)
                {
                    var r=rows[0];
                    var result=await services.GetRequiredService<IMediator>().Send(new SendMessageCommand(r.Owner,r.Chat,r.Body,null,null,0),token);
                    if(result.Success && result.MessageId is Guid id)
                    {
                        await db.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM wh_schedule WHERE id={r.Id}",token);
                        await tx.CommitAsync(token);
                        await services.GetRequiredService<IChatMessagePublisher>().PublishTextMessageAsync(r.Chat,r.Owner,id,r.Body,0,null,null);
                    }
                    else
                    {
                        await db.Database.ExecuteSqlInterpolatedAsync($"UPDATE wh_schedule SET failed=true WHERE id={r.Id}",token);
                        await tx.CommitAsync(token);
                    }
                    continue;
                }
            }
            catch(Exception e) when(!token.IsCancellationRequested){log.LogError(e,"Scheduled delivery failed");}
            await Task.Delay(3000,token);
        }
    }
}
