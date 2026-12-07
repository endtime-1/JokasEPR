import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { FinInboxService } from "./fin-inbox.service";
import { FinLiveService } from "./fin-live.service";

/** Fetches new sales, payments and costs into the approval inbox every 5 minutes. Nothing is posted by this job. */
@Injectable()
export class FinInboxScheduler {
  private readonly logger = new Logger(FinInboxScheduler.name);

  constructor(
    private readonly inbox: FinInboxService,
    private readonly live: FinLiveService
  ) {}

  @Cron("2-59/5 * * * *", { timeZone: "Africa/Accra" })
  async pull() {
    if (process.env.FIN_JOBS_DISABLED === "1") return;
    try {
      await this.live.importAll();
      await this.inbox.syncAll();
    } catch (err) {
      this.logger.error(`Inbox sync failed: ${err instanceof Error ? err.message : err}`);
    }
  }
}
