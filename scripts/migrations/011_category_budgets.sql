-- ==========================================
-- 011_category_budgets: budget history
--   One row says "from this month on, this category's budget is X".
--   amount NULL = no budget from that month on.
--   Categories.budget_amount stays the budget in force now, which is the
--   amount of the category's latest row here; the app keeps the two in step.
--   One row per category and month. Deleting a category deletes its rows.
--
--   Budgets that exist when this runs get one row each, dated the month of
--   the category's first entry (this month when it has none): their earlier
--   values were never recorded, so they are taken to have applied all along.
-- Idempotent; recorded in SchemaMigrations by the runner only when it succeeds.
-- ==========================================

IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='CategoryBudgets' AND xtype='U')
BEGIN
    CREATE TABLE CategoryBudgets (
        id UNIQUEIDENTIFIER NOT NULL PRIMARY KEY DEFAULT NEWID(),
        category_id UNIQUEIDENTIFIER NOT NULL,
        month VARCHAR(7) NOT NULL,
        amount DECIMAL(18,2) NULL,
        created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT FK_CategoryBudgets_Category FOREIGN KEY (category_id) REFERENCES Categories(id) ON DELETE CASCADE,
        CONSTRAINT UQ_CategoryBudgets_Category_Month UNIQUE (category_id, month)
    );

    INSERT INTO CategoryBudgets (category_id, month, amount)
    SELECT c.id,
           ISNULL((SELECT MIN(e.month) FROM Expenses e WHERE e.category_id = c.id AND e.user_id = c.user_id),
                  CONVERT(VARCHAR(7), SYSUTCDATETIME(), 126)),
           c.budget_amount
    FROM Categories c
    WHERE c.budget_amount IS NOT NULL AND c.budget_amount > 0;
END
GO
