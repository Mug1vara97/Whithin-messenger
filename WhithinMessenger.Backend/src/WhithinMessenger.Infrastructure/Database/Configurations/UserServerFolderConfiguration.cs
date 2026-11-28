using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using WhithinMessenger.Domain.Models;

namespace WhithinMessenger.Infrastructure.Database.Configurations;

public class UserServerFolderConfiguration : IEntityTypeConfiguration<UserServerFolder>
{
    public void Configure(EntityTypeBuilder<UserServerFolder> builder)
    {
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Name).IsRequired().HasMaxLength(32);
        builder.Property(x => x.Expanded).HasDefaultValue(true);

        builder.HasOne(x => x.User)
            .WithMany()
            .HasForeignKey(x => x.UserId)
            .OnDelete(DeleteBehavior.Cascade);

        builder.HasIndex(x => new { x.UserId, x.Position });
    }
}

public class UserServerFolderServerConfiguration : IEntityTypeConfiguration<UserServerFolderServer>
{
    public void Configure(EntityTypeBuilder<UserServerFolderServer> builder)
    {
        builder.HasKey(x => new { x.FolderId, x.ServerId });

        builder.HasOne(x => x.Folder)
            .WithMany(x => x.Servers)
            .HasForeignKey(x => x.FolderId)
            .OnDelete(DeleteBehavior.Cascade);

        builder.HasOne(x => x.Server)
            .WithMany()
            .HasForeignKey(x => x.ServerId)
            .OnDelete(DeleteBehavior.Cascade);

        builder.HasIndex(x => x.ServerId);
    }
}
