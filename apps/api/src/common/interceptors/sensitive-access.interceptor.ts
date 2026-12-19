import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Observable, tap } from "rxjs";
import { PrismaService } from "../../modules/prisma/prisma.service";
import { LOG_VIEW_KEY, LogViewMeta } from "../decorators/log-view.decorator";

/** The same person looking at the same thing again within this long is one entry, not hundreds (a page that refreshes itself). */
export const REPEAT_WINDOW_MS = 10 * 60 * 1000;
const MAX_REMEMBERED = 5000;

type Req = {
  user?: { id: string; companyId: string };
  params?: Record<string, string | undefined>;
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
};

/** The line to write: pure, so it can be checked on its own. */
export function accessSummary(meta: LogViewMeta, name?: string): string {
  const verb = meta.action === "EXPORT" ? "Downloaded" : "Viewed";
  return `${verb} ${meta.what}${name ? `: ${name}` : ""}`.slice(0, 300);
}

@Injectable()
export class SensitiveAccessInterceptor implements NestInterceptor {
  private readonly logger = new Logger(SensitiveAccessInterceptor.name);
  private readonly recent = new Map<string, number>();

  constructor(private readonly reflector: Reflector, private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const meta = this.reflector.get<LogViewMeta | undefined>(LOG_VIEW_KEY, context.getHandler());
    if (!meta) return next.handle();
    const request = context.switchToHttp().getRequest<Req>();
    // Only a request that worked is a view: a refused one showed nothing.
    return next.handle().pipe(tap((body) => this.record(request, meta, body)));
  }

  private record(request: Req, meta: LogViewMeta, body: unknown): void {
    try {
      const user = request.user;
      if (!user) return;
      const entityId = meta.idParam ? request.params?.[meta.idParam] : undefined;
      const action = meta.action ?? "VIEW";
      const key = `${user.id}|${meta.entityType}|${entityId ?? ""}|${action}`;
      const now = Date.now();
      const last = this.recent.get(key);
      if (last !== undefined && now - last < REPEAT_WINDOW_MS) return;
      this.recent.set(key, now);
      if (this.recent.size > MAX_REMEMBERED) for (const [k, t] of this.recent) if (now - t >= REPEAT_WINDOW_MS) this.recent.delete(k);

      let name: string | undefined;
      try { name = meta.nameFrom?.(body); } catch { name = undefined; }
      const agent = request.headers?.["user-agent"];
      void this.prisma.sensitiveAccessLog
        .create({
          data: {
            companyId: user.companyId,
            userId: user.id,
            area: meta.area,
            action,
            entityType: meta.entityType,
            entityId: entityId?.slice(0, 60) ?? null,
            summary: accessSummary(meta, name),
            ipAddress: request.ip?.slice(0, 64) ?? null,
            userAgent: (Array.isArray(agent) ? agent[0] : agent)?.slice(0, 300) ?? null
          }
        })
        .catch((error: Error) => this.logger.warn(`Could not write the access log: ${error.message}`));
    } catch (error) {
      this.logger.warn(`Could not write the access log: ${(error as Error).message}`);
    }
  }
}
