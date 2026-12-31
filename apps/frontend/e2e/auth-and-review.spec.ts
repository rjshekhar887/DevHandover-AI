import { expect, test } from '@playwright/test';

test.describe('DevHandover AI mocked OAuth, session, review & logout E2E', () => {
  test('shows Sign in with GitHub, hides demo login in production, and surfaces OAuth cancellation', async ({ page }) => {
    await page.route('**/api/v1/auth/config', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { demoMode: false, githubOAuthEnabled: true },
        }),
      })
    );
    await page.route('**/api/v1/auth/me', (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Authentication is required' },
        }),
      })
    );

    await page.goto('/?error=access_denied');

    await expect(page.getByRole('button', { name: /sign in with github/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /enter demo studio/i })).toHaveCount(0);
    await expect(page.getByRole('alert')).toContainText(/cancelled/i);
    // Query parameter should be cleaned from the address bar
    await expect(page).toHaveURL('http://127.0.0.1:4173/');
  });

  test('restores session, loads project, approves handover document, and logs out', async ({ page }) => {
    let documentState = {
      id: 'doc-e2e-1',
      projectId: 'proj-e2e-1',
      title: 'E2E Handover Guide',
      status: 'IN_REVIEW',
      generatedBy: 'AI_ASSISTED',
      markdown: '# E2E Handover Guide\n\nAll services documented.',
      updatedAt: '2026-12-31T10:00:00.000Z',
      approvedBy: null as string | null,
      approvedAt: null as string | null,
      reviewedBy: null as string | null,
      reviewedAt: null as string | null,
      reviewFeedback: null as string | null,
      reviewer: null as { id: string; name: string; email: string } | null,
    };
    let authenticated = true;
    let logoutCalled = false;

    await page.route('**/api/v1/auth/config', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { demoMode: false, githubOAuthEnabled: true },
        }),
      })
    );

    await page.route('**/api/v1/auth/me', (route) =>
      authenticated
        ? route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                user: { id: 'mgr-1', email: 'mgr@example.test', name: 'Jordan Manager' },
                githubConnected: true,
              },
            }),
          })
        : route.fulfill({
            status: 401,
            contentType: 'application/json',
            body: JSON.stringify({ success: false, error: { code: 'UNAUTHORIZED', message: 'Required' } }),
          })
    );

    await page.route('**/api/v1/projects?limit=50', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: [{ id: 'proj-e2e-1', name: 'Payments Service', status: 'ACTIVE' }],
        }),
      })
    );

    await page.route('**/api/v1/ai/projects/proj-e2e-1/summary', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            project: { id: 'proj-e2e-1', name: 'Payments Service', status: 'ACTIVE' },
            currentUserRole: 'OWNER',
            knowledgeGaps: [],
            interview: null,
            transcript: [],
            handoverDocument: documentState,
            markdownPreview: documentState.markdown,
          },
        }),
      })
    );

    await page.route('**/api/v1/ai/documents/doc-e2e-1/review', (route) => {
      const body = route.request().postDataJSON() as { decision: string; feedback?: string };
      expect(body.decision).toBe('APPROVE');
      documentState = {
        ...documentState,
        status: 'APPROVED',
        approvedBy: 'mgr-1',
        approvedAt: '2026-12-31T12:00:00.000Z',
        reviewedBy: 'mgr-1',
        reviewedAt: '2026-12-31T12:00:00.000Z',
        reviewFeedback: body.feedback ?? null,
        reviewer: { id: 'mgr-1', name: 'Jordan Manager', email: 'mgr@example.test' },
      };
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { handoverDocument: documentState },
        }),
      });
    });

    await page.route('**/api/v1/auth/logout', (route) => {
      logoutCalled = true;
      authenticated = false;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { loggedOut: true } }),
      });
    });

    await page.goto('/');

    // Session restored & protected project loaded
    await expect(page.getByLabel('Select project')).toHaveValue('proj-e2e-1');
    await expect(page.getByTestId('document-review-status')).toHaveText('IN_REVIEW');

    // Approve handover document
    await page.getByLabel(/review feedback/i).fill('Ready for transfer.');
    await page.getByRole('button', { name: /approve handover/i }).click();

    await expect(page.getByTestId('document-review-status')).toHaveText('APPROVED');
    await expect(page.getByRole('status')).toContainText(/approved/i);
    await expect(page.getByText(/jordan manager/i).first()).toBeVisible();

    // Sign out
    await page.getByTitle('Sign out').click();
    expect(logoutCalled).toBe(true);
    await expect(page.getByRole('button', { name: /sign in with github/i })).toBeVisible();
  });
});
