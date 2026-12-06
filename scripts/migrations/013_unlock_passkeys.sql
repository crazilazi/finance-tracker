-- ==========================================
-- 013_unlock_passkeys: unlock with a fingerprint, a face or the screen lock
--   UnlockPasskeys: one row per device registered for unlocking (a WebAuthn
--     credential). credential_id is the id the browser returns, base64url.
--     public_key is the credential's public key in COSE form; the private key
--     never leaves the device. counter is the signature counter the device
--     last reported (0 for devices that do not keep one). synced is 1 when the
--     device said the passkey can be copied to the owner's other devices by
--     their password manager (iCloud Keychain, Google Password Manager), which
--     means those devices can unlock with it too.
--   UnlockChallenges: the random value the server asks the device to sign.
--     One row per request, deleted when it is used, so a signed answer cannot
--     be sent twice. Rows left behind by abandoned requests expire after a few
--     minutes and are removed the next time one is created.
--   Neither table is part of a backup: a passkey only works with the device
--   (or password manager) that holds it, on the site address it was created for.
-- Idempotent; recorded in SchemaMigrations by the runner only when it succeeds.
-- ==========================================

IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='UnlockPasskeys' AND xtype='U')
BEGIN
    CREATE TABLE UnlockPasskeys (
        id UNIQUEIDENTIFIER NOT NULL PRIMARY KEY DEFAULT NEWID(),
        user_id UNIQUEIDENTIFIER NOT NULL FOREIGN KEY REFERENCES Users(id),
        credential_id VARCHAR(1400) NOT NULL,
        public_key VARBINARY(MAX) NOT NULL,
        counter BIGINT NOT NULL DEFAULT 0,
        transports VARCHAR(255) NULL,
        synced BIT NOT NULL DEFAULT 0,
        name NVARCHAR(100) NOT NULL,
        created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
        last_used_at DATETIME2 NULL,
        CONSTRAINT UQ_UnlockPasskeys_Credential UNIQUE (credential_id)
    );
    CREATE INDEX IX_UnlockPasskeys_User ON UnlockPasskeys(user_id);
END
GO

IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='UnlockChallenges' AND xtype='U')
BEGIN
    CREATE TABLE UnlockChallenges (
        id UNIQUEIDENTIFIER NOT NULL PRIMARY KEY DEFAULT NEWID(),
        user_id UNIQUEIDENTIFIER NOT NULL FOREIGN KEY REFERENCES Users(id),
        purpose VARCHAR(10) NOT NULL,
        challenge VARCHAR(200) NOT NULL,
        expires_at DATETIME2 NOT NULL,
        CONSTRAINT CK_UnlockChallenges_Purpose CHECK (purpose IN ('register', 'unlock'))
    );
    CREATE INDEX IX_UnlockChallenges_User ON UnlockChallenges(user_id, purpose);
END
GO
