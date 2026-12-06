import React from 'react';
import { Card, Button } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';

/**
 * Shown instead of the sign-in page when the session could not be checked:
 * the device is offline, or the server could not reach its database. Being
 * signed out is a different thing, and sending someone through sign-in again
 * would not help here.
 */
export default function ConnectionProblem({ onRetry }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100dvh',
      background: 'radial-gradient(circle at top right, #1e1b4b, #0f172a 60%, #020617)',
      padding: 16, fontFamily: "'Inter', sans-serif",
    }}>
      <Card
        style={{
          width: '100%', maxWidth: 400, background: 'rgba(22, 29, 48, 0.7)', backdropFilter: 'blur(16px)',
          border: '1px solid rgba(255, 255, 255, 0.05)', borderRadius: 24, textAlign: 'center',
          padding: 'clamp(16px, 5vw, 32px) 16px', boxShadow: '0 20px 40px -15px rgba(0, 0, 0, 0.5)',
        }}
        styles={{ body: { padding: 0 } }}
      >
        <h1 style={{ color: '#ffffff', fontSize: 22, fontWeight: 800, margin: '0 0 8px 0' }}>
          Could not reach the server
        </h1>
        <p style={{ color: '#9ca3af', fontSize: 14, lineHeight: 1.6, margin: '0 0 24px 0' }}>
          Your sign-in could not be checked, so nothing is shown yet. You have not been signed out.
          Check your connection and try again; after a quiet spell the database can need a minute or two to wake up.
        </p>
        <Button type="primary" size="large" icon={<ReloadOutlined />} onClick={onRetry}>Try again</Button>
      </Card>
    </div>
  );
}
