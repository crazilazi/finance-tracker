-- ==========================================
-- 014_push_reminders: reminders as push notifications
--   PushSubscriptions: one row per device that asked for notifications. The
--     browser hands over the address of its maker's push service for that
--     device (endpoint) and two keys used to encrypt messages for it (p256dh,
--     auth). endpoint_hash is SHA-256 of the endpoint: the endpoint is too
--     long for a unique index, and a device that subscribes again must
--     replace its row instead of adding one. last_sent_at is the last time a
--     push service accepted a message for the device.
--   PushSent: which reminders have been announced. One row per moment of one
--     item (event_key, for example "card:<category id>:2026-12-10:d1"), so the
--     same moment is announced once however often the job runs. Rows older
--     than 400 days are removed by the job.
--   Neither table is part of a backup: a subscription only works for the
--   device and site address it was created on.
-- Idempotent; recorded in SchemaMigrations by the runner only when it succeeds.
-- ==========================================

IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='PushSubscriptions' AND xtype='U')
BEGIN
    CREATE TABLE PushSubscriptions (
        id UNIQUEIDENTIFIER NOT NULL PRIMARY KEY DEFAULT NEWID(),
        user_id UNIQUEIDENTIFIER NOT NULL FOREIGN KEY REFERENCES Users(id),
        endpoint NVARCHAR(2000) NOT NULL,
        endpoint_hash BINARY(32) NOT NULL,
        p256dh VARCHAR(200) NOT NULL,
        auth VARCHAR(100) NOT NULL,
        name NVARCHAR(100) NOT NULL,
        created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
        last_sent_at DATETIME2 NULL,
        CONSTRAINT UQ_PushSubscriptions_Endpoint UNIQUE (endpoint_hash)
    );
    CREATE INDEX IX_PushSubscriptions_User ON PushSubscriptions(user_id);
END
GO

IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='PushSent' AND xtype='U')
BEGIN
    CREATE TABLE PushSent (
        user_id UNIQUEIDENTIFIER NOT NULL FOREIGN KEY REFERENCES Users(id),
        event_key VARCHAR(200) NOT NULL,
        sent_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT PK_PushSent PRIMARY KEY (user_id, event_key)
    );
END
GO
