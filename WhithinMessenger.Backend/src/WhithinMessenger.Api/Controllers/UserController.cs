using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using WhithinMessenger.Domain.Models;
using WhithinMessenger.Api.Attributes;
using WhithinMessenger.Api.Services;
using WhithinMessenger.Infrastructure.Database;
using MediatR;
using WhithinMessenger.Application.CommandsAndQueries.Auth.ChangeEmail;
using WhithinMessenger.Application.CommandsAndQueries.Auth.ChangePassword;
using WhithinMessenger.Application.CommandsAndQueries.Users.DeleteAccount;
using WhithinMessenger.Application.CommandsAndQueries.Users.SearchUsers;
using WhithinMessenger.Application.Interfaces;

namespace WhithinMessenger.Api.Controllers;

[ApiController]
[Route("api/[controller]")]
[RequireAuth]
public class UserController : ControllerBase
{
    private readonly WithinDbContext _context;
    private readonly IMediator _mediator;
    private readonly IUserPresenceBroadcastService _presenceBroadcast;

    public UserController(
        WithinDbContext context,
        IMediator mediator,
        IUserPresenceBroadcastService presenceBroadcast)
    {
        _context = context;
        _mediator = mediator;
        _presenceBroadcast = presenceBroadcast;
    }
    [HttpGet("presence")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> Presence(
        [FromServices] WhithinMessenger.Application.Services.IProfileAudienceResolver audience,
        [FromServices] WhithinMessenger.Application.Services.IUserBlockService blocks,
        CancellationToken cancellationToken)
    {
        if (HttpContext.Items["UserId"] is not Guid viewer) return Unauthorized();
        var ids = await audience.GetAudienceUserIdsAsync(viewer, cancellationToken);
        ids.Remove(viewer);
        ids.ExceptWith(await blocks.GetBlockedUserIdsAsync(viewer, cancellationToken));
        ids.ExceptWith(await blocks.GetBlockerUserIdsAsync(viewer, cancellationToken));
        var users = await _context.Users.AsNoTracking().Where(u => ids.Contains(u.Id))
            .Select(u => new { userId = u.Id, u.Status, u.LastSeen })
            .ToListAsync(cancellationToken);
        return Ok(users.Select(u => new {
            u.userId, status = u.Status.ToString().ToLowerInvariant(), lastSeen = u.LastSeen
        }));
    }

    [HttpGet("profile")]
    public IActionResult GetProfile()
    {
        var user = HttpContext.Items["User"] as ApplicationUser;
        var userId = HttpContext.Items["UserId"] as Guid?;

        if (user == null)
        {
            return Unauthorized(new { Error = "Пользователь не авторизован. Выполните вход." });
        }

        return Ok(new
        {
            Id = user.Id,
            Username = user.UserName,
            Email = user.Email,
            CreatedAt = user.CreatedAt
        });
    }

    [HttpPost("change-password")]
    public async Task<IActionResult> ChangePassword([FromBody] ChangePasswordRequest request)
    {
        var userId = HttpContext.Items["UserId"] as Guid?;
        if (!userId.HasValue)
        {
            return Unauthorized(new { Error = "Пользователь не авторизован" });
        }

        var result = await _mediator.Send(new ChangePasswordCommand(
            userId.Value,
            request.CurrentPassword,
            request.NewPassword));

        if (result.IsSuccess)
        {
            return Ok(new
            {
                Message = "Письмо с подтверждением отправлено на ваш email",
                ConfirmationEmail = result.ConfirmationEmail,
            });
        }

        return BadRequest(new { Error = result.ErrorMessage });
    }

    [HttpPost("delete-account")]
    public async Task<IActionResult> DeleteAccount([FromBody] DeleteAccountRequest request)
    {
        var userId = HttpContext.Items["UserId"] as Guid?;
        if (!userId.HasValue)
        {
            return Unauthorized(new { Error = "Пользователь не авторизован" });
        }

        var result = await _mediator.Send(new DeleteAccountCommand(userId.Value, request.Password));
        if (result.Success)
        {
            return Ok(new { Message = "Аккаунт удалён" });
        }

        return BadRequest(new { Error = result.ErrorMessage });
    }

    [HttpPost("change-email")]
    public async Task<IActionResult> ChangeEmail([FromBody] ChangeEmailRequest request)
    {
        var userId = HttpContext.Items["UserId"] as Guid?;
        if (!userId.HasValue)
        {
            return Unauthorized(new { Error = "Пользователь не авторизован" });
        }

        var result = await _mediator.Send(new ChangeEmailCommand(
            userId.Value,
            request.NewEmail,
            request.CurrentPassword));

        if (result.IsSuccess)
        {
            return Ok(new
            {
                Message = "Письмо с подтверждением отправлено на новый email",
                PendingEmail = result.PendingEmail,
            });
        }

        return BadRequest(new { Error = result.ErrorMessage });
    }

    [HttpGet("protected")]
    public IActionResult GetProtectedData()
    {
        var userId = HttpContext.Items["UserId"] as Guid?;
        
        return Ok(new
        {
            Message = "Это защищенные данные",
            UserId = userId,
            Timestamp = DateTime.UtcNow
        });
    }

    [HttpGet("search")]
    public async Task<IActionResult> SearchUsers([FromQuery] string name)
    {
        try
        {
            var currentUserId = (Guid)HttpContext.Items["UserId"]!;
            var userRepository = HttpContext.RequestServices.GetRequiredService<IUserRepositoryExtensions>();
            
            // Для добавления в друзья показываем всех пользователей
            var users = await userRepository.SearchAllUsersAsync(currentUserId, name ?? string.Empty);
            
            return Ok(users);
        }
        catch (Exception ex)
        {
            return StatusCode(500, new { error = "Произошла ошибка при поиске пользователей: " + ex.Message });
        }
    }

    [HttpPut("status/{userId:guid}")]
    public async Task<IActionResult> UpdateStatus(Guid userId, [FromBody] UpdateUserStatusRequest request)
    {
        var currentUserId = HttpContext.Items["UserId"] as Guid?;
        if (!currentUserId.HasValue)
        {
            return Unauthorized(new { error = "Пользователь не авторизован" });
        }

        if (currentUserId.Value != userId)
        {
            return Forbid();
        }

        if (request == null || string.IsNullOrWhiteSpace(request.Status))
        {
            return BadRequest(new { error = "Статус не указан" });
        }

        if (!TryParseStatus(request.Status, out var parsedStatus))
        {
            return BadRequest(new { error = "Некорректный статус" });
        }

        var user = await _context.Users.FirstOrDefaultAsync(u => u.Id == userId);
        if (user == null)
        {
            return NotFound(new { error = "Пользователь не найден" });
        }

        user.Status = parsedStatus;
        user.LastSeen = DateTimeOffset.UtcNow;
        await _context.SaveChangesAsync();

        var normalizedStatus = user.Status.ToString().ToLowerInvariant();
        var lastSeenIso = user.LastSeen.ToString("O");

        await _presenceBroadcast.BroadcastStatusChangedAsync(userId, user.Status, user.LastSeen);

        return Ok(new
        {
            userId,
            status = normalizedStatus,
            lastSeen = lastSeenIso
        });
    }

    private static bool TryParseStatus(string statusValue, out Status status)
    {
        status = Status.Offline;
        if (string.IsNullOrWhiteSpace(statusValue))
        {
            return false;
        }

        var normalized = statusValue.Trim().ToLowerInvariant().Replace("_", string.Empty).Replace("-", string.Empty);
        return normalized switch
        {
            "online" => SetStatus(Status.Online, out status),
            "inactive" or "away" or "idle" => SetStatus(Status.Inactive, out status),
            "donotdisturb" or "dnd" or "busy" => SetStatus(Status.DoNotDisturb, out status),
            "offline" => SetStatus(Status.Offline, out status),
            _ => false
        };
    }

    private static bool SetStatus(Status value, out Status output)
    {
        output = value;
        return true;
    }
}

public class UpdateUserStatusRequest
{
    public string Status { get; set; } = string.Empty;
}

public class ChangePasswordRequest
{
    public string CurrentPassword { get; set; } = string.Empty;
    public string NewPassword { get; set; } = string.Empty;
}

public class ChangeEmailRequest
{
    public string NewEmail { get; set; } = string.Empty;
    public string CurrentPassword { get; set; } = string.Empty;
}

public class DeleteAccountRequest
{
    public string Password { get; set; } = string.Empty;
}
