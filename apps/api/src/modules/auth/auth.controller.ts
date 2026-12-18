import { Body, Controller, Get, Headers, Ip, Param, ParseUUIDPipe, Post, Req, Res, UnauthorizedException, UseGuards } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Throttle } from "@nestjs/throttler";
import { Request, Response } from "express";
import { AuthenticatedUser } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { LoginRateLimitGuard } from "../../common/guards/login-rate-limit.guard";
import { AuthService } from "./auth.service";
import { ChangePasswordDto } from "./dto/change-password.dto";
import { LoginDto } from "./dto/login.dto";
import { RefreshTokenDto } from "./dto/refresh-token.dto";
import { DisableTwoFactorDto, EnableTwoFactorDto, TwoFactorLoginDto } from "./dto/two-factor.dto";
import { TwoFactorService } from "./two-factor.service";

@Controller("auth")
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly config: ConfigService,
    private readonly twoFactor: TwoFactorService
  ) {}

  // LoginRateLimitGuard limits one address trying one account. This adds a
  // per-*IP* ceiling on top so one host can't credential-stuff across many
  // different usernames without ever tripping an individual account's lockout.
  @Public()
  @Post("login")
  @UseGuards(LoginRateLimitGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) response: Response,
    @Ip() ipAddress: string,
    @Headers("user-agent") userAgent?: string,
    @Headers("x-client-type") clientType?: string
  ) {
    const result = await this.authService.login(dto, { ipAddress, userAgent });
    // Password right, but this account needs a code too: no cookies yet.
    if ("twoFactorRequired" in result.data) return { data: result.data };
    this.setAuthCookies(response, result.data.accessToken, result.data.refreshToken, result.data.refreshTtlDays);
    // Mobile clients cannot use HttpOnly cookies — return tokens in the body for them.
    // Web clients receive tokens via cookies only (XSS protection).
    const isMobile = clientType === "mobile";
    return {
      data: {
        user: result.data.user,
        ...(isMobile ? { accessToken: result.data.accessToken, refreshToken: result.data.refreshToken } : {}),
      },
    };
  }

  /** Second step of a two-factor sign-in. Limited per address, and wrong codes also count toward the account lock. */
  @Public()
  @Post("login/2fa")
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async loginTwoFactor(
    @Body() dto: TwoFactorLoginDto,
    @Res({ passthrough: true }) response: Response,
    @Ip() ipAddress: string,
    @Headers("user-agent") userAgent?: string,
    @Headers("x-client-type") clientType?: string
  ) {
    const result = await this.authService.loginWithTwoFactor(dto.challenge, dto.code, { ipAddress, userAgent });
    this.setAuthCookies(response, result.data.accessToken, result.data.refreshToken, result.data.refreshTtlDays);
    const isMobile = clientType === "mobile";
    return { data: { user: result.data.user, ...(isMobile ? { accessToken: result.data.accessToken, refreshToken: result.data.refreshToken } : {}) } };
  }

  @UseGuards(JwtAuthGuard)
  @Get("2fa/status")
  twoFactorStatus(@CurrentUser() user: AuthenticatedUser) {
    return this.twoFactor.status(user.id).then((data) => ({ data }));
  }

  @UseGuards(JwtAuthGuard)
  @Post("2fa/setup")
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  twoFactorSetup(@CurrentUser() user: AuthenticatedUser) {
    return this.twoFactor.setup(user).then((data) => ({ data }));
  }

  @UseGuards(JwtAuthGuard)
  @Post("2fa/enable")
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  twoFactorEnable(@CurrentUser() user: AuthenticatedUser, @Body() dto: EnableTwoFactorDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.twoFactor.enable(user, dto.code, { ipAddress, userAgent }).then((data) => { this.authService.clearProfileCache(user.id); return { data }; });
  }

  @UseGuards(JwtAuthGuard)
  @Post("2fa/disable")
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  twoFactorDisable(@CurrentUser() user: AuthenticatedUser, @Body() dto: DisableTwoFactorDto, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.twoFactor.disable(user, dto.password, dto.code, { ipAddress, userAgent }).then((data) => { this.authService.clearProfileCache(user.id); return { data }; });
  }

  /** For a lost phone: a user manager switches it off for someone else. */
  @UseGuards(JwtAuthGuard)
  @Post("2fa/reset/:userId")
  twoFactorReset(@CurrentUser() user: AuthenticatedUser, @Param("userId", ParseUUIDPipe) userId: string, @Ip() ipAddress: string, @Headers("user-agent") userAgent?: string) {
    return this.twoFactor.adminReset(user, userId, { ipAddress, userAgent }).then((data) => { this.authService.clearProfileCache(userId); return { data }; });
  }

  @Public()
  @Post("refresh")
  async refresh(
    @Body() body: Partial<RefreshTokenDto>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Ip() ipAddress: string,
    @Headers("user-agent") userAgent?: string,
    @Headers("x-client-type") clientType?: string
  ) {
    const token = body.refreshToken ?? (request.cookies as Record<string, string> | undefined)?.["jokas_rt"];
    if (!token) {
      response.clearCookie("jokas_at", this.baseCookieOpts());
      response.clearCookie("jokas_rt", this.baseCookieOpts());
      throw new UnauthorizedException("Refresh token required.");
    }
    const result = await this.authService.refresh(token, { ipAddress, userAgent });
    this.setAuthCookies(response, result.data.accessToken, result.data.refreshToken, result.data.refreshTtlDays);
    const isMobile = clientType === "mobile";
    return {
      data: {
        user: result.data.user,
        ...(isMobile ? { accessToken: result.data.accessToken, refreshToken: result.data.refreshToken } : {}),
      },
    };
  }

  @Public()
  @Post("logout")
  async logout(
    @Body() body: Partial<RefreshTokenDto>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response
  ) {
    response.clearCookie("jokas_at", this.baseCookieOpts());
    response.clearCookie("jokas_rt", this.baseCookieOpts());
    const token = body.refreshToken ?? (request.cookies as Record<string, string> | undefined)?.["jokas_rt"];
    if (token) {
      return this.authService.logout(token);
    }
    return { data: { success: true } };
  }

  @UseGuards(JwtAuthGuard)
  @Get("me")
  async me(@CurrentUser() user: AuthenticatedUser) {
    return { data: { ...user, currency: await this.authService.currencyOf(user.companyId) } };
  }

  // L6: JwtAuthGuard must run first so LoginRateLimitGuard can key its
  // bucket off the authenticated user's id (request.user) instead of
  // collapsing every user behind the same IP into one shared "unknown" bucket.
  @UseGuards(JwtAuthGuard, LoginRateLimitGuard)
  @Post("change-password")
  changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ChangePasswordDto,
    @Ip() ipAddress: string,
    @Headers("user-agent") userAgent?: string
  ) {
    return this.authService.changePassword(user, dto, { ipAddress, userAgent });
  }

  private baseCookieOpts() {
    const isProduction = this.config.get("NODE_ENV") === "production";
    return { httpOnly: true, sameSite: "strict" as const, secure: isProduction, path: "/" };
  }

  private setAuthCookies(response: Response, accessToken: string, refreshToken: string, refreshTtlDays: number) {
    const base = this.baseCookieOpts();
    const accessTtlSec = this.parseTtlToSeconds(this.config.get<string>("JWT_ACCESS_TTL", "15m"));
    response.cookie("jokas_at", accessToken, { ...base, maxAge: accessTtlSec * 1000 });
    response.cookie("jokas_rt", refreshToken, { ...base, maxAge: refreshTtlDays * 24 * 60 * 60 * 1000 });
  }

  private parseTtlToSeconds(ttl: string): number {
    const match = /^(\d+)([smhd])$/.exec(ttl);
    if (!match) return 15 * 60;
    const value = parseInt(match[1], 10);
    const unit = match[2];
    const multipliers: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
    return value * (multipliers[unit] ?? 60);
  }
}
