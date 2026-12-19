import { Module } from "@nestjs/common";
import { CommsModule } from "../comms/comms.module";
import { SalesModule } from "../sales/sales.module";
import { DocumentsController } from "./documents.controller";
import { DocumentsService } from "./documents.service";

@Module({ imports: [CommsModule, SalesModule], controllers: [DocumentsController], providers: [DocumentsService] })
export class DocumentsModule {}
