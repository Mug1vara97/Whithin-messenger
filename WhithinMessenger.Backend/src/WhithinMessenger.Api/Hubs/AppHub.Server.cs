using Microsoft.AspNetCore.SignalR;
using MediatR;
using Microsoft.Extensions.DependencyInjection;
using WhithinMessenger.Application.CommandsAndQueries.IdeaBoard;
using WhithinMessenger.Application.CommandsAndQueries.ServerEvents;
using WhithinMessenger.Application.CommandsAndQueries.Servers;
using WhithinMessenger.Application.CommandsAndQueries.Servers.AddMember;
using WhithinMessenger.Application.CommandsAndQueries.Servers.LeaveServer;
using WhithinMessenger.Application.CommandsAndQueries.Servers.DeleteServer;
using WhithinMessenger.Application.Services;
using WhithinMessenger.Api.Hubs;
using WhithinMessenger.Domain.Models;
using System.Security.Claims;

namespace WhithinMessenger.Api.Hubs;

/// <summary>
/// Server-домен единого хаба (бывший ServerHub): каналы, категории, роли, участники, idea board.
/// Группы: HubGroups.Server(serverId).
/// События каналов сервера называются Channel* (ChannelCreated/Updated/Deleted), чтобы не
/// пересекаться с chatcreated/chatupdated/chatdeleted списка чатов на том же соединении.
/// </summary>
public partial class AppHub
{
    public async Task JoinServerGroup(string serverId)
    {
        await Groups.AddToGroupAsync(Context.ConnectionId, HubGroups.Server(serverId));
    }

    public async Task LeaveServerGroup(string serverId)
    {
        await Groups.RemoveFromGroupAsync(Context.ConnectionId, HubGroups.Server(serverId));
    }

    public async Task MoveCategory(Guid serverId, Guid categoryId, int newPosition)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new MoveCategoryCommand(serverId, categoryId, newPosition, userId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(serverId)).SendAsync("CategoriesReordered", result.Categories);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при перемещении категории: {ex.Message}");
        }
    }

    public async Task CreateCategory(Guid serverId, string categoryName)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new CreateCategoryCommand(serverId, categoryName, userId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(serverId)).SendAsync("CategoryCreated", result.Category);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при создании категории: {ex.Message}");
        }
    }

    public async Task CreatePrivateCategory(Guid serverId, string categoryName, List<Guid> allowedRoleIds, List<Guid> allowedUserIds)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new CreatePrivateCategoryCommand(serverId, categoryName, allowedRoleIds, allowedUserIds, userId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(serverId)).SendAsync("CategoryCreated", result.Category);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при создании приватной категории: {ex.Message}");
        }
    }

    public async Task DeleteCategory(Guid serverId, Guid categoryId)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new DeleteCategoryCommand(serverId, categoryId, userId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(serverId)).SendAsync("CategoryDeleted", categoryId);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при удалении категории: {ex.Message}");
        }
    }

    public async Task UpdateCategory(Guid serverId, Guid categoryId, string categoryName, bool isPrivate = false, List<Guid>? allowedRoleIds = null, List<Guid>? allowedUserIds = null)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new UpdateCategoryCommand(
                serverId,
                categoryId,
                categoryName,
                userId.Value,
                isPrivate,
                allowedRoleIds,
                allowedUserIds);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(serverId)).SendAsync("CategoryUpdated", result.Category);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при обновлении категории: {ex.Message}");
        }
    }

    public async Task MoveChat(Guid serverId, Guid chatId, Guid? sourceCategoryId, Guid? targetCategoryId, int newPosition)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new MoveChatCommand(serverId, chatId, sourceCategoryId, targetCategoryId, newPosition, userId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(serverId)).SendAsync("ChatsReordered", result.Categories);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при перемещении чата: {ex.Message}");
        }
    }

    public async Task CreateChat(Guid serverId, Guid? categoryId, string chatName, int chatType, bool isPrivate = false, List<Guid>? memberIds = null)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new CreateChatCommand(serverId, categoryId, chatName, chatType, userId.Value, isPrivate, memberIds);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                if (result.NotifyUserIds != null && result.NotifyUserIds.Count > 0)
                {
                    var userIdStrings = result.NotifyUserIds.Select(id => id.ToString()).ToList();
                    await Clients.Users(userIdStrings).SendAsync("ChannelCreated", result.Chat, categoryId);
                }
                else
                {
                    await Clients.Group(HubGroups.Server(serverId)).SendAsync("ChannelCreated", result.Chat, categoryId);
                }
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при создании чата: {ex.Message}");
        }
    }


    public async Task UpdateChatName(Guid serverId, Guid chatId, string newName)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new UpdateChatNameCommand(serverId, chatId, newName, userId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(serverId)).SendAsync("ChannelUpdated", result.Chat);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при обновлении названия чата: {ex.Message}");
        }
    }

    public async Task UpdateChatPrivacy(Guid serverId, Guid chatId, bool isPrivate, List<Guid>? memberIds = null, List<Guid>? allowedRoleIds = null)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new UpdateChatPrivacyCommand(serverId, chatId, isPrivate, userId.Value, memberIds, allowedRoleIds);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(serverId)).SendAsync("ChannelUpdated", result.Chat);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при обновлении приватности канала: {ex.Message}");
        }
    }

    public async Task DeleteChannel(Guid serverId, Guid chatId)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new DeleteChatCommand(serverId, chatId, userId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(serverId)).SendAsync("ChannelDeleted", chatId, result.CategoryId);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при удалении чата: {ex.Message}");
        }
    }

    public async Task GetRoles(Guid serverId)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var query = new GetRolesQuery(serverId, userId.Value);
            var result = await _mediator.Send(query);

            if (result.Success)
            {
                await Clients.Caller.SendAsync("RolesLoaded", result.Roles);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при получении ролей: {ex.Message}");
        }
    }

    public async Task CreateRole(Guid serverId, string roleName, string color, string permissions)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new CreateRoleCommand(serverId, roleName, color, permissions, userId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(serverId)).SendAsync("RoleCreated", result.Role);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при создании роли: {ex.Message}");
        }
    }

    public async Task UpdateRole(Guid roleId, string roleName, string color, string permissions)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new UpdateRoleCommand(roleId, roleName, color, permissions, userId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(result.ServerId)).SendAsync("RoleUpdated", result.Role);

                foreach (var affected in result.AffectedUserPermissions)
                {
                    await Clients.User(affected.UserId.ToString()).SendAsync(
                        "UserPermissionsUpdated",
                        affected.UserId,
                        affected.Permissions);
                }
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при обновлении роли: {ex.Message}");
        }
    }

    public async Task DeleteRole(Guid roleId)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new DeleteRoleCommand(roleId, userId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(result.ServerId)).SendAsync("RoleDeleted", roleId);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при удалении роли: {ex.Message}");
        }
    }

    public async Task GetServerMembers(Guid serverId)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var query = new GetServerMembersQuery(serverId, userId.Value);
            var result = await _mediator.Send(query);

            if (result.Success)
            {
                await Clients.Caller.SendAsync("ServerMembersLoaded", result.Members);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при получении участников: {ex.Message}");
        }
    }

    public async Task AssignRole(Guid userId, Guid roleId)
    {
        try
        {
            var currentUserId = GetCurrentUserId();
            if (currentUserId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new AssignRoleCommand(userId, roleId, currentUserId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(result.ServerId)).SendAsync("RoleAssigned", userId, result.Role);
                if (result.TargetUserPermissions != null)
                {
                    await Clients.User(userId.ToString()).SendAsync(
                        "UserPermissionsUpdated",
                        userId,
                        result.TargetUserPermissions);
                }
            }
            else
            {
                throw new HubException(result.ErrorMessage ?? "Не удалось назначить роль");
            }
        }
        catch (HubException)
        {
            throw;
        }
        catch (Exception ex)
        {
            throw new HubException($"Ошибка при назначении роли: {ex.Message}");
        }
    }

    public async Task RemoveRole(Guid userId, Guid roleId)
    {
        try
        {
            var currentUserId = GetCurrentUserId();
            if (currentUserId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new RemoveRoleCommand(userId, roleId, currentUserId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(result.ServerId)).SendAsync("RoleRemoved", userId, roleId);
                await Clients.User(userId.ToString()).SendAsync("UserRolesLoaded", result.RemainingRoles);
                await Clients.User(userId.ToString()).SendAsync("UserPermissionsUpdated", userId, result.MergedPermissions);
            }
            else
            {
                throw new HubException(result.ErrorMessage ?? "Не удалось снять роль");
            }
        }
        catch (HubException)
        {
            throw;
        }
        catch (Exception ex)
        {
            throw new HubException($"Ошибка при удалении роли: {ex.Message}");
        }
    }

    public async Task ModerateVoiceMember(
        Guid serverId,
        Guid channelId,
        Guid targetUserId,
        bool? muteMic,
        bool? deafen)
    {
        try
        {
            var currentUserId = GetCurrentUserId();
            if (currentUserId == null)
            {
                throw new HubException("Пользователь не авторизован");
            }

            var clearingOwnRestriction = targetUserId == currentUserId.Value
                && muteMic != true
                && deafen != true
                && (muteMic == false || deafen == false);
            if (targetUserId == currentUserId.Value && !clearingOwnRestriction)
            {
                throw new HubException("Нельзя применить модерацию к самому себе");
            }

            if (!await _permissionChecker.HasPermissionAsync(serverId, currentUserId.Value, "muteMembers"))
            {
                throw new HubException("Недостаточно прав для отключения микрофона или звука участников");
            }

            await Clients.Group(HubGroups.Server(serverId)).SendAsync(
                "VoiceMemberModerated",
                new
                {
                    serverId,
                    channelId,
                    targetUserId,
                    muteMic,
                    deafen,
                    moderatorUserId = currentUserId.Value,
                });
        }
        catch (HubException)
        {
            throw;
        }
        catch (Exception ex)
        {
            throw new HubException($"Ошибка модерации голосового канала: {ex.Message}");
        }
    }

    public async Task KickMember(Guid serverId, Guid userId)
    {
        try
        {
            var currentUserId = GetCurrentUserId();
            if (currentUserId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new KickMemberCommand(serverId, userId, currentUserId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(serverId)).SendAsync("MemberKicked", userId);
                await Clients.User(userId.ToString()).SendAsync("YouWereKicked", serverId);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при удалении участника: {ex.Message}");
        }
    }

    public async Task UpdateMemberNickname(Guid serverId, Guid userId, string? nickname)
    {
        try
        {
            var currentUserId = GetCurrentUserId();
            if (currentUserId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new UpdateServerMemberNicknameCommand(
                serverId,
                userId,
                currentUserId.Value,
                nickname);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(serverId)).SendAsync("MemberNicknameUpdated", new
                {
                    userId = result.UserId,
                    nickname = result.Nickname,
                    username = result.Username,
                    login = result.Login,
                });
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при изменении ника: {ex.Message}");
        }
    }

    public async Task AddMember(Guid serverId, Guid userId)
    {
        try
        {
            var currentUserId = GetCurrentUserId();
            if (currentUserId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new AddMemberCommand(serverId, userId, currentUserId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await _botMemberJoinNotifier.NotifyAsync(serverId, userId);

                await Clients.Group(HubGroups.Server(serverId)).SendAsync("MemberAdded", new
                {
                    serverId,
                    userId,
                    serverMemberId = result.ServerMemberId,
                    addedBy = currentUserId.Value
                });

                await Clients.User(userId.ToString()).SendAsync("YouWereAddedToServer", new
                {
                    serverId,
                    addedBy = currentUserId.Value
                });
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при добавлении участника: {ex.Message}");
        }
    }

    public async Task GetUserRoles(Guid userId, Guid serverId)
    {
        try
        {
            var currentUserId = GetCurrentUserId();
            if (currentUserId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var query = new GetUserRolesQuery(userId, serverId, currentUserId.Value);
            var result = await _mediator.Send(query);

            if (result.Success)
            {
                await Clients.Caller.SendAsync("UserRolesLoaded", result.Roles);
            }
            else
            {
                await Clients.Caller.SendAsync("UserRolesError", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("UserRolesError", ex.Message);
        }
    }

    public async Task UpdateServerName(Guid serverId, string newName)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new UpdateServerNameCommand(serverId, newName, userId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(serverId)).SendAsync("ServerNameUpdated", serverId, newName);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при обновлении имени сервера: {ex.Message}");
        }
    }

    public async Task UpdateServerDescription(Guid serverId, string? description)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new UpdateServerDescriptionCommand(serverId, description, userId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                var infoResult = await _mediator.Send(new GetServerInfoQuery(serverId, userId.Value));
                if (infoResult.Success && infoResult.ServerInfo != null)
                {
                    await Clients.Group(HubGroups.Server(serverId)).SendAsync("ServerUpdated", infoResult.ServerInfo);
                }
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при обновлении описания сервера: {ex.Message}");
        }
    }

    public async Task UpdateServerPrivacy(Guid serverId, bool isPublic)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new UpdateServerPrivacyCommand(serverId, isPublic, userId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                var infoResult = await _mediator.Send(new GetServerInfoQuery(serverId, userId.Value));
                if (infoResult.Success && infoResult.ServerInfo != null)
                {
                    await Clients.Group(HubGroups.Server(serverId)).SendAsync("ServerUpdated", infoResult.ServerInfo);
                }
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при обновлении приватности сервера: {ex.Message}");
        }
    }

    public async Task<object?> GetServerInfo(Guid serverId)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return null;
            }

            var query = new GetServerInfoQuery(serverId, userId.Value);
            var result = await _mediator.Send(query);

            if (result.Success)
            {
                return result.ServerInfo;
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
                return null;
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при получении информации о сервере: {ex.Message}");
            return null;
        }
    }

    public async Task GetAuditLog(Guid serverId, int page = 1, int pageSize = 50)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var query = new GetAuditLogQuery(serverId, page, pageSize, userId.Value);
            var result = await _mediator.Send(query);

            if (result.Success)
            {
                await Clients.Caller.SendAsync("AuditLogLoaded", result.AuditLogs);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при получении журнала аудита: {ex.Message}");
        }
    }

    // CreateServer / GetUserServers живут в AppHub.ServerList.cs (возвращают результат вызова).

    public async Task LeaveServer(Guid serverId)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var command = new LeaveServerCommand(serverId, userId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                await Clients.Group(HubGroups.Server(serverId)).SendAsync("MemberLeft", new
                {
                    serverId = serverId,
                    userId = userId.Value
                });

                // Все вкладки/устройства ушедшего пользователя (включая вызывающую).
                await Clients.User(userId.Value.ToString()).SendAsync("ServerLeft", serverId);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при покидании сервера: {ex.Message}");
        }
    }

    public async Task DeleteServer(Guid serverId)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var serverMembers = await GetServerMembersList(serverId);
            
            var command = new DeleteServerCommand(serverId, userId.Value);
            var result = await _mediator.Send(command);

            if (result.Success)
            {
                // Один раз каждому участнику (все его соединения) — покрывает и панель сервера,
                // и список серверов, и вызывающего.
                var recipientIds = new HashSet<string> { userId.Value.ToString() };
                if (serverMembers != null)
                {
                    foreach (var member in serverMembers)
                    {
                        recipientIds.Add(member.UserId.ToString());
                    }
                }

                await Clients.Users(recipientIds.ToList()).SendAsync("ServerDeleted", serverId);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при удалении сервера: {ex.Message}");
        }
    }

    public async Task GetIdeaBoardCards(Guid chatId)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var result = await _mediator.Send(new GetIdeaBoardCardsQuery(chatId, userId.Value));
            if (result.Success)
            {
                await Clients.Caller.SendAsync("IdeaBoardCardsLoaded", result.Cards);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при загрузке доски идей: {ex.Message}");
        }
    }

    public async Task CreateIdeaBoardCard(
        Guid chatId,
        string title,
        string body,
        string? tag = null,
        string? sourceUrl = null)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var result = await _mediator.Send(new CreateIdeaBoardCardCommand(
                chatId, userId.Value, title, body, tag, sourceUrl));
            if (result.Success && result.ServerId.HasValue)
            {
                await Clients.Group(HubGroups.Server(result.ServerId.Value))
                    .SendAsync("IdeaBoardCardCreated", result.Card);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при создании идеи: {ex.Message}");
        }
    }

    public async Task UpdateIdeaBoardCard(
        Guid cardId,
        string title,
        string body,
        string? tag = null,
        string? sourceUrl = null,
        bool? isFiled = null)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var result = await _mediator.Send(new UpdateIdeaBoardCardCommand(
                cardId, userId.Value, title, body, tag, sourceUrl, isFiled));
            if (result.Success && result.ServerId.HasValue)
            {
                await Clients.Group(HubGroups.Server(result.ServerId.Value))
                    .SendAsync("IdeaBoardCardUpdated", result.Card);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при обновлении идеи: {ex.Message}");
        }
    }

    public async Task UpdateIdeaBoardCardPosition(Guid cardId, double positionX, double positionY, double rotation)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var result = await _mediator.Send(new UpdateIdeaBoardCardPositionCommand(
                cardId, userId.Value, positionX, positionY, rotation));
            if (result.Success && result.ServerId.HasValue)
            {
                await Clients.Group(HubGroups.Server(result.ServerId.Value))
                    .SendAsync("IdeaBoardCardPositionUpdated", result.Card);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при перемещении идеи: {ex.Message}");
        }
    }

    public async Task DeleteIdeaBoardCard(Guid cardId)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var result = await _mediator.Send(new DeleteIdeaBoardCardCommand(cardId, userId.Value));
            if (result.Success && result.ServerId.HasValue)
            {
                await Clients.Group(HubGroups.Server(result.ServerId.Value))
                    .SendAsync("IdeaBoardCardDeleted", result.Card);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при удалении идеи: {ex.Message}");
        }
    }

    public async Task GetServerEvents(Guid serverId)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var result = await _mediator.Send(new GetServerEventsQuery(serverId, userId.Value));
            if (result.Success)
            {
                await Clients.Caller.SendAsync("ServerEventsLoaded", result.Events);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при загрузке мероприятий: {ex.Message}");
        }
    }

    public async Task CreateServerEvent(
        Guid serverId,
        string title,
        string? description,
        DateTimeOffset startsAt,
        DateTimeOffset? endsAt,
        string locationType,
        Guid? channelId,
        string? externalLocation)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            if (!Enum.TryParse<ServerEventLocationType>(locationType, ignoreCase: true, out var loc))
            {
                await Clients.Caller.SendAsync("Error", "Неизвестный тип места проведения");
                return;
            }

            var result = await _mediator.Send(new CreateServerEventCommand(
                serverId, userId.Value, title, description, startsAt, endsAt, loc, channelId, externalLocation));
            if (result.Success && result.ServerId.HasValue)
            {
                await Clients.Group(HubGroups.Server(result.ServerId.Value))
                    .SendAsync("ServerEventCreated", result.Event);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при создании мероприятия: {ex.Message}");
        }
    }

    public async Task UpdateServerEvent(
        Guid eventId,
        string title,
        string? description,
        DateTimeOffset startsAt,
        DateTimeOffset? endsAt,
        string locationType,
        Guid? channelId,
        string? externalLocation)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            if (!Enum.TryParse<ServerEventLocationType>(locationType, ignoreCase: true, out var loc))
            {
                await Clients.Caller.SendAsync("Error", "Неизвестный тип места проведения");
                return;
            }

            var result = await _mediator.Send(new UpdateServerEventCommand(
                eventId, userId.Value, title, description, startsAt, endsAt, loc, channelId, externalLocation));
            if (result.Success && result.ServerId.HasValue)
            {
                await Clients.Group(HubGroups.Server(result.ServerId.Value))
                    .SendAsync("ServerEventUpdated", result.Event);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при обновлении мероприятия: {ex.Message}");
        }
    }

    public async Task CancelServerEvent(Guid eventId)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            var result = await _mediator.Send(new CancelServerEventCommand(eventId, userId.Value));
            if (result.Success && result.ServerId.HasValue)
            {
                await Clients.Group(HubGroups.Server(result.ServerId.Value))
                    .SendAsync("ServerEventCanceled", result.Event);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при отмене мероприятия: {ex.Message}");
        }
    }

    public async Task SetServerEventRsvp(Guid eventId, string? interest)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                await Clients.Caller.SendAsync("Error", "Пользователь не авторизован");
                return;
            }

            ServerEventInterest? parsed = null;
            if (!string.IsNullOrWhiteSpace(interest))
            {
                if (!Enum.TryParse<ServerEventInterest>(interest, ignoreCase: true, out var value))
                {
                    await Clients.Caller.SendAsync("Error", "Неизвестный статус RSVP");
                    return;
                }

                parsed = value;
            }

            var result = await _mediator.Send(new SetServerEventRsvpCommand(eventId, userId.Value, parsed));
            if (result.Success && result.ServerId.HasValue)
            {
                await Clients.Group(HubGroups.Server(result.ServerId.Value))
                    .SendAsync("ServerEventRsvpUpdated", result.Event);
            }
            else
            {
                await Clients.Caller.SendAsync("Error", result.ErrorMessage);
            }
        }
        catch (Exception ex)
        {
            await Clients.Caller.SendAsync("Error", $"Ошибка при обновлении RSVP: {ex.Message}");
        }
    }

    private async Task<List<ServerMemberInfo>?> GetServerMembersList(Guid serverId)
    {
        try
        {
            var userId = GetCurrentUserId();
            if (userId == null)
            {
                return null;
            }

            var query = new GetServerMembersQuery(serverId, userId.Value);
            var result = await _mediator.Send(query);

            if (result.Success)
            {
                return result.Members;
            }
            else
            {
                Console.WriteLine($"ServerHub: Failed to get server members: {result.ErrorMessage}");
                return null;
            }
        }
        catch (Exception ex)
        {
            Console.WriteLine($"ServerHub: Error getting server members: {ex.Message}");
            return null;
        }
    }
}

