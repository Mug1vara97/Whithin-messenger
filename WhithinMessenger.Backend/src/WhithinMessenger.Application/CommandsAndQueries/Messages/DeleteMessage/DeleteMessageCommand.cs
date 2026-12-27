using MediatR;

namespace WhithinMessenger.Application.CommandsAndQueries.Messages.DeleteMessage;

public record DeleteMessageCommand(
    Guid MessageId,
    Guid UserId,
    bool AutomaticExpiry = false
) : IRequest<DeleteMessageResult>;

public record DeleteMessageResult
{
    public bool Success { get; init; }
    public string? ErrorMessage { get; init; }
    public Guid? ChatId { get; init; }
    public Guid MessageId { get; init; }
}
























