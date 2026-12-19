import { Module } from "@nestjs/common";
import { NotificationsModule } from "../notifications/notifications.module";
import { CommsController } from "./comms.controller";
import { CommsService } from "./comms.service";

@Module({
  imports: [NotificationsModule],
  controllers: [CommsController],
  providers: [CommsService],
  exports: [CommsService]
})
export class CommsModule {}
