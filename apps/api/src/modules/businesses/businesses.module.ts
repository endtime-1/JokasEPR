import { Global, Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { BusinessesController } from "./businesses.controller";
import { BusinessesService } from "./businesses.service";

@Global()
@Module({ imports: [AuditModule], controllers: [BusinessesController], providers: [BusinessesService], exports: [BusinessesService] })
export class BusinessesModule {}
