import { ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthGuard } from "@nestjs/passport";
import { IS_PUBLIC_KEY } from "../decorators/public.decorator";
import { isTwoFactorExempt } from "../../modules/auth/two-factor-policy";

@Injectable()
export class JwtAuthGuard extends AuthGuard("jwt") {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass()
    ]);
    if (isPublic) return true;
    const allowed = await (super.canActivate(context) as Promise<boolean>);
    if (!allowed) return false;
    // Someone whose role must use two-step sign-in, and whose time to set it up has run out, may only reach the sign-in routes
    // (where the setup is) until they have. Checked here, once, for every route, so no screen can forget it.
    const request = context.switchToHttp().getRequest<{ user?: { twoFactor?: { enforced?: boolean } }; originalUrl?: string; url?: string }>();
    if (request.user?.twoFactor?.enforced && !isTwoFactorExempt(request.originalUrl ?? request.url ?? "")) {
      throw new ForbiddenException({ statusCode: 403, code: "TWO_FACTOR_SETUP_REQUIRED", message: "Your role must use two-step sign-in. Set it up on your profile page to continue." });
    }
    return true;
  }
}
