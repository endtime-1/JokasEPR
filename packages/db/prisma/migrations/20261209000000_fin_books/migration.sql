-- Separate sets of books under one company. A book's id is what every fin_* table stores as its companyId;
-- the first (default) book of a company uses the company's own id, so existing records need no change.
CREATE TABLE `fin_books` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `isDefault` BOOLEAN NOT NULL DEFAULT false,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `fin_books_companyId_name_key`(`companyId`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Which branch's activity belongs to which book. A branch belongs to at most one book.
CREATE TABLE `fin_book_branches` (
    `id` VARCHAR(191) NOT NULL,
    `companyId` VARCHAR(191) NOT NULL,
    `bookId` VARCHAR(191) NOT NULL,
    `branchId` VARCHAR(191) NOT NULL,

    UNIQUE INDEX `fin_book_branches_companyId_branchId_key`(`companyId`, `branchId`),
    INDEX `fin_book_branches_bookId_idx`(`bookId`),
    PRIMARY KEY (`id`),
    CONSTRAINT `fin_book_branches_bookId_fkey` FOREIGN KEY (`bookId`) REFERENCES `fin_books`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Who may open a book that is not the default one (owners may open all).
CREATE TABLE `fin_book_users` (
    `id` VARCHAR(191) NOT NULL,
    `bookId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,

    UNIQUE INDEX `fin_book_users_bookId_userId_key`(`bookId`, `userId`),
    PRIMARY KEY (`id`),
    CONSTRAINT `fin_book_users_bookId_fkey` FOREIGN KEY (`bookId`) REFERENCES `fin_books`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
