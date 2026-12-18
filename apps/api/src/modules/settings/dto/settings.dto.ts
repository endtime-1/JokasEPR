import { FarmType, ProductFeedForm, ProductionSiteType, ProductStatus, ProductType, WarehouseType } from "@prisma/client";
import { Type } from "class-transformer";
import { IsArray, IsBoolean, IsEnum, IsInt, IsNumber, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested } from "class-validator";

export class UpdateCompanyProfileDto {
  @IsString()
  @MaxLength(160)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(180)
  legalName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  taxId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  timezone?: string;

  // Not @IsUrl(): the value here is normally the relative "/api/v1/uploads/
  // company/..." path the upload endpoint hands back (see uploadCompanyLogo
  // in settings.service.ts), which isURL() rejects for having no host —
  // every save after uploading a logo failed this check, even ones that
  // only touched name/address. Plain string covers both that relative path
  // and a manually-typed absolute URL, which the old field still allows.
  @IsOptional()
  @IsString()
  @MaxLength(500)
  logoUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;
}

export class CreateBranchSettingDto {
  @IsString() @MaxLength(120) name!: string;
  @IsString() @MaxLength(24) code!: string;
  @IsOptional() @IsString() @MaxLength(80) city?: string;
  @IsOptional() @IsString() @MaxLength(80) country?: string;
  @IsOptional() @IsBoolean() isHeadOffice?: boolean;
}

export class CreateFarmSettingDto {
  @IsString() @MaxLength(120) name!: string;
  @IsString() @MaxLength(24) code!: string;
  @IsUUID() branchId!: string;
  @IsOptional() @IsString() @MaxLength(160) location?: string;
  @IsOptional() @IsEnum(FarmType) type?: FarmType;
}

export class CreateWarehouseSettingDto {
  @IsString() @MaxLength(120) name!: string;
  @IsString() @MaxLength(24) code!: string;
  @IsUUID() branchId!: string;
  @IsOptional() @IsUUID() farmId?: string;
  @IsOptional() @IsUUID() productionSiteId?: string;
  @IsOptional() @IsString() @MaxLength(160) location?: string;
  @IsOptional() @IsEnum(WarehouseType) type?: WarehouseType;
}

export class CreateProductionSiteSettingDto {
  @IsString() @MaxLength(120) name!: string;
  @IsString() @MaxLength(24) code!: string;
  @IsUUID() branchId!: string;
  @IsEnum(ProductionSiteType) type!: ProductionSiteType;
  @IsOptional() @IsString() @MaxLength(160) location?: string;
}

export class CreateDepartmentSettingDto {
  @IsString() @MaxLength(120) name!: string;
  @IsString() @MaxLength(24) code!: string;
  @IsOptional() @IsUUID() branchId?: string;
}

export class CreateUnitOfMeasureSettingDto {
  @IsString() @MaxLength(80) name!: string;
  @IsString() @MaxLength(16) code!: string;
  @IsString() @MaxLength(16) symbol!: string;
}

export class CreateProductCategorySettingDto {
  @IsString() @MaxLength(120) name!: string;
  @IsString() @MaxLength(24) code!: string;
  @IsOptional() @IsUUID() parentId?: string;
  @IsOptional() @IsString() @MaxLength(240) description?: string;
}

export class CreateExpenseCategorySettingDto {
  @IsString() @MaxLength(120) name!: string;
  @IsString() @MaxLength(24) code!: string;
  @IsOptional() @IsString() @MaxLength(240) description?: string;
  @IsOptional() @IsUUID() accountId?: string;
}

export class TaxSettingsDto {
  @IsBoolean()
  enabled!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  taxName?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  ratePercent?: number;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  taxIdLabel?: string;
}

export class NumberingRuleDto {
  @IsString() @MaxLength(16) prefix!: string;
  @IsOptional() @IsBoolean() includeYear?: boolean;
  @IsOptional() @IsInt() @Min(3) @Max(10) padding?: number;
  @IsOptional() @IsInt() @Min(1) nextNumber?: number;
}

export class NumberingSettingsDto {
  @ValidateNested() @Type(() => NumberingRuleDto) invoice!: NumberingRuleDto;
  @ValidateNested() @Type(() => NumberingRuleDto) productionBatch!: NumberingRuleDto;
  @ValidateNested() @Type(() => NumberingRuleDto) stockMovement!: NumberingRuleDto;
}

export class AiSettingsDto {
  @IsBoolean() enabled!: boolean;
  @IsString() @MaxLength(120) defaultModel!: string;
  @IsArray() @IsString({ each: true }) allowedModels!: string[];
  @IsOptional() @IsNumber() @Min(0) monthlyBudgetLimit?: number;
  @IsOptional() @IsBoolean() allowOperationalRecommendations?: boolean;
}

export class BackupSettingsDto {
  @IsBoolean() enabled!: boolean;
  @IsString() @MaxLength(30) frequency!: string;
  @IsOptional() @IsString() @MaxLength(20) retentionDays?: string;
  @IsOptional() @IsString() @MaxLength(120) storageTarget?: string;
}

export class UserAccessSettingsDto {
  @IsBoolean() enforceBranchScope!: boolean;
  @IsBoolean() enforceFarmScope!: boolean;
  @IsBoolean() enforceWarehouseScope!: boolean;
  @IsBoolean() enforceProductionSiteScope!: boolean;
  @IsBoolean() requireMfaForAdmins!: boolean;
  // When on, inventory operations must use a warehouse whose type fits the
  // operation (feed production → Feed Store, egg collection → Egg Store, …).
  // Optional for back-compat with clients that predate it; defaults to false.
  @IsOptional() @IsBoolean() enforceWarehousePurpose?: boolean;
  // When on (the default), the person who created a feed production order
  // cannot also approve it — a different manager must. A single-operator
  // operation turns this off so one person can run production end to end.
  // Optional for back-compat with clients that predate it; defaults to true.
  @IsOptional() @IsBoolean() requireSeparateProductionApprover?: boolean;
  // Same idea for procurement: the person who raised a purchase request /
  // purchase order can't also approve it. Defaults to true.
  @IsOptional() @IsBoolean() requireSeparateProcurementApprover?: boolean;
}

export class SalesSettingsDto {
  // When on, a confirmed sales order cannot have its stock released until
  // the customer has paid at least part of the invoice. Off by default —
  // the make-to-order flow issues the invoice at confirmation and leaves
  // payment timing to the sales manager's discretion.
  @IsOptional() @IsBoolean() requirePaymentBeforeRelease?: boolean;
}

export class DomainListSettingsDto {
  @IsArray()
  @IsString({ each: true })
  values!: string[];
}

export class PoultryPricingSettingsDto {
  @IsNumber() @Min(0) eggPricePerUnit!: number;
  @IsNumber() @Min(0) broilerPricePerKg!: number;
}

export class UpdateSettingGroupDto {
  @IsObject()
  value!: Record<string, unknown>;
}

export class CreateProductDto {
  @IsString() @MaxLength(160) name!: string;
  @IsString() @MaxLength(48) sku!: string;
  @IsEnum(ProductType) type!: ProductType;
  @IsUUID() uomId!: string;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsUUID() branchId?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  // How many individual pieces make up one of this product's stock unit —
  // e.g. 30 for a Crate-of-eggs product. Omit (or 1) for a product measured
  // in individual pieces already, where no conversion is needed.
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) piecesPerUnit?: number;
  @IsOptional() @IsEnum(ProductFeedForm) feedForm?: ProductFeedForm;
}

export class UpdateProductDto {
  @IsOptional() @IsString() @MaxLength(160) name?: string;
  @IsOptional() @IsString() @MaxLength(48) sku?: string;
  @IsOptional() @IsEnum(ProductType) type?: ProductType;
  @IsOptional() @IsUUID() uomId?: string;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsUUID() branchId?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsEnum(ProductStatus) status?: ProductStatus;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) piecesPerUnit?: number;
  @IsOptional() @IsEnum(ProductFeedForm) feedForm?: ProductFeedForm;
}

export class ProductListQueryDto {
  @IsOptional() @IsEnum(ProductType) type?: ProductType;
  @IsOptional() @IsEnum(ProductStatus) status?: ProductStatus;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsString() @MaxLength(120) search?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

export class SecuritySettingsDto {
  /** Names of the roles whose people must use two-step sign-in. Empty means nobody is required to. */
  @IsArray() @IsString({ each: true }) @MaxLength(80, { each: true }) twoFactorRoles!: string[];
  /** How many days people have to set it up before they are held at the setup page. */
  @IsInt() @Min(0) @Max(30) graceDays!: number;
}
