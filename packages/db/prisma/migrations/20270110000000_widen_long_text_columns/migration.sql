-- Long text was stored in 191-character columns (Prisma's default for text), so anything longer failed to save:
--   * stock-shortage alerts (a sentence per short item): every one failed, and the production and procurement teams were never told;
--   * audit-log lines with a long summary: the line was lost, with only a note in the server log;
--   * staff-typed notes (maintenance findings, health observations, product descriptions), AI alerts, and the sentence a setting saves.
-- Widening only: no value changes. QrCode.payload stays as it is (it is a unique key, and short).
ALTER TABLE `Role` MODIFY `description` TEXT NULL;
ALTER TABLE `Permission` MODIFY `description` TEXT NULL;
ALTER TABLE `Product` MODIFY `description` TEXT NULL;
ALTER TABLE `ProductCategory` MODIFY `description` TEXT NULL;
ALTER TABLE `CustomerGroup` MODIFY `description` TEXT NULL;
ALTER TABLE `CustomerStatement` MODIFY `description` TEXT NOT NULL;
ALTER TABLE `MaintenanceRecord` MODIFY `description` TEXT NOT NULL,
    MODIFY `findings` TEXT NULL;
ALTER TABLE `BreakdownRecord` MODIFY `description` TEXT NOT NULL,
    MODIFY `rootCause` TEXT NULL;
ALTER TABLE `MaintenanceCost` MODIFY `description` TEXT NULL;
ALTER TABLE `PoultryHealthObservation` MODIFY `observation` TEXT NOT NULL;
ALTER TABLE `PoultryCostRecord` MODIFY `description` TEXT NULL;
ALTER TABLE `DashboardAlert` MODIFY `message` TEXT NOT NULL;
ALTER TABLE `AuditLog` MODIFY `summary` TEXT NOT NULL;
ALTER TABLE `SystemSetting` MODIFY `description` TEXT NULL;
ALTER TABLE `AiAlert` MODIFY `message` TEXT NOT NULL;
