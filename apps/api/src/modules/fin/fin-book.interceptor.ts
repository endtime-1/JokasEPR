import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from "@nestjs/common";
import { AuthenticatedUser } from "@jokas/shared";
import { FinBooksService } from "./fin-books.service";

export const FIN_BOOK_HEADER = "x-fin-book";

/**
 * Points every finance request at the chosen set of books: after sign-in and permission checks, the user's companyId is
 * replaced by the book id for the rest of the request. The books screen itself keeps the real company.
 */
@Injectable()
export class FinBookInterceptor implements NestInterceptor {
  constructor(private readonly books: FinBooksService) {}

  async intercept(context: ExecutionContext, next: CallHandler) {
    const name = context.getClass().name;
    if (context.getType() === "http" && name.startsWith("Fin") && !name.startsWith("Finance") && name !== "FinBooksController") {
      const req = context.switchToHttp().getRequest<{ user?: AuthenticatedUser; headers: Record<string, string | string[] | undefined> }>();
      if (req.user) {
        const header = req.headers[FIN_BOOK_HEADER];
        const bookId = await this.books.resolve(req.user, Array.isArray(header) ? header[0] : header);
        req.user = { ...req.user, companyId: bookId };
      }
    }
    return next.handle();
  }
}
