import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser } from "@jokas/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { SearchService } from "./search.service";

// Any signed-in person may search; what they find is limited inside the service by their permissions and branches.
@UseGuards(JwtAuthGuard)
@Controller("search")
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  @Get()
  async search(@CurrentUser() user: AuthenticatedUser, @Query("q") q?: string) {
    return { data: await this.searchService.search(user, q) };
  }
}
