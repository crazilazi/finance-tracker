-- ==========================================
-- 009_import_rules: remembered matches for statement import
--   One row says "a statement line containing this text belongs to this
--   category". The reconciler applies the rules when it reads a statement, so a
--   merchant corrected once (SWIGGY -> Food) is matched from then on.
--   pattern is stored lower-case with single spaces; one rule per user and
--   pattern. Deleting a category deletes its rules (ON DELETE CASCADE); merging
--   categories moves them to the target (mergeCategories in mssqlProvider.js).
-- Idempotent; recorded in SchemaMigrations by the runner only when it succeeds.
-- ==========================================

IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='ImportRules' AND xtype='U')
BEGIN
    CREATE TABLE ImportRules (
        id UNIQUEIDENTIFIER NOT NULL PRIMARY KEY DEFAULT NEWID(),
        user_id UNIQUEIDENTIFIER NOT NULL FOREIGN KEY REFERENCES Users(id),
        category_id UNIQUEIDENTIFIER NOT NULL,
        pattern NVARCHAR(100) NOT NULL,
        created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT FK_ImportRules_Category FOREIGN KEY (category_id) REFERENCES Categories(id) ON DELETE CASCADE,
        CONSTRAINT UQ_ImportRules_User_Pattern UNIQUE (user_id, pattern)
    );
END
GO
