using Microsoft.AspNetCore.Identity;
using WhithinMessenger.Domain.Models;
using System.Security.Claims;
using Microsoft.Extensions.Logging;
using WhithinMessenger.Api.Hubs;

namespace WhithinMessenger.Api.Middleware;

public class SimpleAuthMiddleware
{
    private readonly RequestDelegate _next;
    public SimpleAuthMiddleware(RequestDelegate next) => _next = next;

    public async Task InvokeAsync(HttpContext context)
    {
        if (context.Items["VerifiedHubUser"] is Guid id && context.Items["DeviceSession"] is Guid)
        {
            context.Items["UserId"] = id;
            if (context.User.Identity is ClaimsIdentity identity)
            {
                foreach (var claim in identity.FindAll(ClaimTypes.NameIdentifier).ToList())
                    identity.RemoveClaim(claim);
                identity.AddClaim(new Claim(ClaimTypes.NameIdentifier, id.ToString()));
            }
            if (!HubRoutes.IsHubPath(context.Request.Path))
            {
                var users = context.RequestServices.GetRequiredService<UserManager<ApplicationUser>>();
                context.Items["User"] = await users.FindByIdAsync(id.ToString());
            }
        }
        else if (HubRoutes.IsHubPath(context.Request.Path))
        {
            context.Response.StatusCode = StatusCodes.Status401Unauthorized;
            return;
        }
        await _next(context);
    }
}

public static class SimpleAuthMiddlewareExtensions
{
    public static IApplicationBuilder UseSimpleAuth(this IApplicationBuilder builder)
    {
        return builder.UseMiddleware<SimpleAuthMiddleware>();
    }
}
