import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from "@nestjs/common";
import { AuthenticatedUser } from "@jokas/shared";
import { businessContext } from "../../common/business-scope";
import { BusinessesService } from "./businesses.service";

export const BUSINESS_HEADER = "x-business";

/** What the other parts of a request can read about the business it is working in. */
export type BusinessUser = AuthenticatedUser & { businessId?: string; businessName?: string };

/**
 * When the owner has switched separate businesses on and the person chose one, every request limits branch-bound records to
 * that business's branches (the data layer reads the store set here). Finance has its own books switch, so it is left alone.
 */
@Injectable()
export class BusinessScopeInterceptor implements NestInterceptor {
  constructor(private readonly businesses: BusinessesService) {}

  async intercept(context: ExecutionContext, next: CallHandler) {
    const name = context.getClass().name;
    const skip = (name.startsWith("Fin") && !name.startsWith("Finance")) || name === "BusinessesController" || name === "AuthController";
    if (context.getType() === "http" && !skip) {
      const req = context.switchToHttp().getRequest<{ user?: AuthenticatedUser; headers: Record<string, string | string[] | undefined> }>();
      if (req.user) {
        const header = req.headers[BUSINESS_HEADER];
        const chosen = await this.businesses.resolve(req.user, Array.isArray(header) ? header[0] : header);
        if (chosen) {
          const store = businessContext.getStore();
          if (store) store.branchIds = chosen.branchIds;
          req.user = { ...req.user, businessId: chosen.id, businessName: chosen.name } as BusinessUser;
        }
      }
    }
    return next.handle();
  }
}
