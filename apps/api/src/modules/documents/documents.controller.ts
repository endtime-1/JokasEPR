import { BadRequestException, Body, Controller, Get, Param, Post, Res, UseGuards } from "@nestjs/common";
import { Response } from "express";
import { AuthenticatedUser } from "@jokas/shared";
import { IsOptional, IsString, MaxLength } from "class-validator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { DocumentsService } from "./documents.service";

export class EmailDocumentDto {
  @IsString() @MaxLength(190) to!: string;
  @IsOptional() @IsString() @MaxLength(200) subject?: string;
  @IsOptional() @IsString() @MaxLength(5000) message?: string;
}

// Access is checked per document type inside the service (each type has its own read and manage permission).
@UseGuards(JwtAuthGuard)
@Controller("documents")
export class DocumentsController {
  constructor(private readonly docs: DocumentsService) {}

  private type(t: string) {
    if (!this.docs.isType(t)) throw new BadRequestException("Unknown document type.");
    return t;
  }

  @Get(":type/:id/pdf")
  async pdf(@CurrentUser() user: AuthenticatedUser, @Param("type") type: string, @Param("id") id: string, @Res() res: Response) {
    const d = await this.docs.build(user, this.type(type), id);
    res.setHeader("content-type", "application/pdf");
    res.setHeader("content-disposition", `inline; filename="${d.filename}"`);
    res.send(d.buffer);
  }

  /** Who the document would go to by default (the customer's or supplier's email on file). */
  @Get(":type/:id/recipient")
  async recipient(@CurrentUser() user: AuthenticatedUser, @Param("type") type: string, @Param("id") id: string) {
    const d = await this.docs.build(user, this.type(type), id);
    return { data: { to: d.to, toName: d.toName, label: d.label, number: d.number } };
  }

  @Post(":type/:id/email")
  async email(@CurrentUser() user: AuthenticatedUser, @Param("type") type: string, @Param("id") id: string, @Body() dto: EmailDocumentDto) {
    const row = await this.docs.email(user, this.type(type), id, dto);
    return { data: { status: row.status, error: row.error } };
  }
}
