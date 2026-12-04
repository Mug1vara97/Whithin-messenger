using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using WhithinMessenger.Infrastructure.Database;

namespace WhithinMessenger.Infrastructure.Migrations;

[DbContext(typeof(WithinDbContext))]
[Migration("20261204100000_AddMusicPlaylists")]
public sealed class AddMusicPlaylists : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("""
        CREATE TABLE "MusicPlaylists" (
            "UserId" uuid PRIMARY KEY REFERENCES "AspNetUsers" ("Id") ON DELETE CASCADE,
            "Revision" bigint NOT NULL,
            "Lists" jsonb NOT NULL
        );
        """);

    protected override void Down(MigrationBuilder migrationBuilder) =>
        migrationBuilder.Sql("""DROP TABLE "MusicPlaylists";""");
}
