import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AuthGate } from './AuthGate';

const noop = () => undefined;

describe('AuthGate component', () => {
  it('renders session restoration loading indicator while checking session', () => {
    const html = renderToStaticMarkup(
      <AuthGate
        checkingSession={true}
        authConfig={null}
        error={null}
        authLoading={false}
        onGitHubSignIn={noop}
        onDemoLogin={noop}
      />
    );

    expect(html).toContain('Checking session');
    expect(html).not.toContain('Sign in with GitHub');
    expect(html).not.toContain('Enter Demo Studio');
  });

  it('renders GitHub sign-in and hides demo login in production (demoMode=false)', () => {
    const html = renderToStaticMarkup(
      <AuthGate
        checkingSession={false}
        authConfig={{ demoMode: false, githubOAuthEnabled: true }}
        error={null}
        authLoading={false}
        onGitHubSignIn={vi.fn()}
        onDemoLogin={vi.fn()}
      />
    );

    expect(html).toContain('Sign in with GitHub');
    expect(html).not.toContain('Enter Demo Studio');
  });

  it('shows demo login button only when demoMode=true', () => {
    const html = renderToStaticMarkup(
      <AuthGate
        checkingSession={false}
        authConfig={{ demoMode: true, githubOAuthEnabled: true }}
        error={null}
        authLoading={false}
        onGitHubSignIn={noop}
        onDemoLogin={noop}
      />
    );

    expect(html).toContain('Sign in with GitHub');
    expect(html).toContain('Enter Demo Studio');
  });

  it('renders OAuth cancellation/error and expired-session alerts clearly', () => {
    const cancelledHtml = renderToStaticMarkup(
      <AuthGate
        checkingSession={false}
        authConfig={{ demoMode: false, githubOAuthEnabled: true }}
        error="GitHub sign-in was cancelled."
        authLoading={false}
        onGitHubSignIn={noop}
        onDemoLogin={noop}
      />
    );
    expect(cancelledHtml).toContain('role="alert"');
    expect(cancelledHtml).toContain('GitHub sign-in was cancelled.');

    const expiredHtml = renderToStaticMarkup(
      <AuthGate
        checkingSession={false}
        authConfig={{ demoMode: false, githubOAuthEnabled: true }}
        error="Your session has expired. Please sign in again."
        authLoading={false}
        onGitHubSignIn={noop}
        onDemoLogin={noop}
      />
    );
    expect(expiredHtml).toContain('role="alert"');
    expect(expiredHtml).toContain('Your session has expired. Please sign in again.');
  });

  it('hides GitHub sign-in button when GitHub OAuth is disabled', () => {
    const html = renderToStaticMarkup(
      <AuthGate
        checkingSession={false}
        authConfig={{ demoMode: true, githubOAuthEnabled: false }}
        error={null}
        authLoading={false}
        onGitHubSignIn={noop}
        onDemoLogin={noop}
      />
    );

    expect(html).not.toContain('Sign in with GitHub');
    expect(html).toContain('Enter Demo Studio');
  });
});
