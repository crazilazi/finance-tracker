-- ==========================================
-- 010_loan_rate_changes: rate changes of a floating-rate loan
--   One row says "from this month on, the loan's annual rate is X".
--   Loans.annual_rate stays the rate the loan started with. The schedule is
--   computed in code (src/utils/loanMath.js) from the loan, its prepayments
--   and these rows.
--   mode: 'tenure' = the EMI stays and the loan runs longer or shorter
--         'emi'    = the EMI is worked out again for the months that remain
--   One change per loan and month. Deleting a loan deletes its rate changes.
-- Idempotent; recorded in SchemaMigrations by the runner only when it succeeds.
-- ==========================================

IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='LoanRateChanges' AND xtype='U')
BEGIN
    CREATE TABLE LoanRateChanges (
        id UNIQUEIDENTIFIER NOT NULL PRIMARY KEY DEFAULT NEWID(),
        loan_id UNIQUEIDENTIFIER NOT NULL,
        month VARCHAR(7) NOT NULL,
        annual_rate DECIMAL(6,3) NOT NULL,
        mode VARCHAR(10) NOT NULL DEFAULT 'tenure',
        created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT FK_LoanRateChanges_Loan FOREIGN KEY (loan_id) REFERENCES Loans(id) ON DELETE CASCADE,
        CONSTRAINT UQ_LoanRateChanges_Loan_Month UNIQUE (loan_id, month)
    );
END
GO
