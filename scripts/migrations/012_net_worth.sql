-- ==========================================
-- 012_net_worth: accounts and their balances, for the Net Worth tab
--   NetWorthAccounts: something owned (kind 'asset': a bank account, mutual
--     funds, PF, property, gold) or owed (kind 'liability': a credit card, a
--     loan that is not in the Loans tab). group_key sorts it under a heading;
--     the keys are listed in src/utils/netWorth.mjs.
--   NetWorthBalances: what the account was worth in a month. One row per
--     account and month. A month without a row carries the last earlier one
--     forward. Liabilities are stored as positive amounts.
--   Loans from the Loans tab are not stored here: their outstanding balance is
--   read from the loan's own schedule.
--   Deleting an account deletes its balances.
-- Idempotent; recorded in SchemaMigrations by the runner only when it succeeds.
-- ==========================================

IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='NetWorthAccounts' AND xtype='U')
BEGIN
    CREATE TABLE NetWorthAccounts (
        id UNIQUEIDENTIFIER NOT NULL PRIMARY KEY DEFAULT NEWID(),
        user_id UNIQUEIDENTIFIER NOT NULL FOREIGN KEY REFERENCES Users(id),
        name NVARCHAR(100) NOT NULL,
        kind VARCHAR(10) NOT NULL,
        group_key VARCHAR(20) NOT NULL DEFAULT 'other',
        created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT CK_NetWorthAccounts_Kind CHECK (kind IN ('asset', 'liability'))
    );
    CREATE INDEX IX_NetWorthAccounts_User ON NetWorthAccounts(user_id);
END
GO

IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='NetWorthBalances' AND xtype='U')
BEGIN
    CREATE TABLE NetWorthBalances (
        id UNIQUEIDENTIFIER NOT NULL PRIMARY KEY DEFAULT NEWID(),
        account_id UNIQUEIDENTIFIER NOT NULL,
        month VARCHAR(7) NOT NULL,
        amount DECIMAL(18,2) NOT NULL,
        created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT FK_NetWorthBalances_Account FOREIGN KEY (account_id) REFERENCES NetWorthAccounts(id) ON DELETE CASCADE,
        CONSTRAINT UQ_NetWorthBalances_Account_Month UNIQUE (account_id, month)
    );
END
GO
