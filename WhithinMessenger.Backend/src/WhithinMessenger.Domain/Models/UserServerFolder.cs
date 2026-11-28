namespace WhithinMessenger.Domain.Models;

/// <summary>Personal grouping of servers in one user's rail.</summary>
public class UserServerFolder
{
    public Guid Id { get; set; }
    public Guid UserId { get; set; }
    public string Name { get; set; } = string.Empty;
    public int Position { get; set; }
    public bool Expanded { get; set; } = true;

    public ApplicationUser User { get; set; } = null!;
    public ICollection<UserServerFolderServer> Servers { get; set; } = [];
}

public class UserServerFolderServer
{
    public Guid FolderId { get; set; }
    public Guid ServerId { get; set; }
    public int Position { get; set; }

    public UserServerFolder Folder { get; set; } = null!;
    public Server Server { get; set; } = null!;
}

public class UserServerFolderWrite
{
    public Guid Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public bool Expanded { get; set; } = true;
    public IReadOnlyList<Guid> ServerIds { get; set; } = [];
}
