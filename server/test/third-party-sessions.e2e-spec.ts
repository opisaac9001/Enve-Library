import type { CreatedApiKey } from '@bookorbit/types';
import { closeE2EContext, createE2EContext, type E2EContext } from './e2e/app-harness';

const TIMEOUT = 120_000;
const ID = '0b6c1f0e-8d3a-4c43-9f0f-2a5f2f1d7c11';
const SESSION_ROUTES: Array<[method: string, path: string]> = [
  ['GET', '/enve/hearth'],
  ['GET', '/notebook/entries'],
  ['GET', '/notebook/overview'],
  ['GET', '/notebook/books'],
  ['GET', '/notebook/review'],
  ['GET', '/notebook/on-this-day'],
  ['POST', '/dashboard/refresh'],
  ['GET', '/dashboard/widgets/reading-goal'],
  ['GET', '/dashboard/widgets/currently-reading'],
  ['GET', '/dashboard/widgets/reading-streak'],
  ['GET', '/dashboard/widgets/highlight-of-the-day'],
  ['GET', '/dashboard/widgets/highlights'],
  ['GET', '/dashboard/widgets/monthly-challenge'],
  ['GET', '/dashboard/widgets/year-projection'],
  ['GET', '/dashboard/widgets/reading-rhythm'],
  ['GET', '/user-statistics/activity-overview'],
  ['GET', '/user-statistics/activity-calendar/2026'],
  ['GET', '/user-statistics/activity-days/2026-11-05'],
  ['GET', '/user-statistics/activity-details/session-patterns'],
  ['GET', '/user-statistics/activity-details/completion-speed'],
  ['GET', '/user-statistics/activity-details/genre-time'],
  ['GET', '/user-statistics/activity-details/pace'],
  ['GET', '/smart-scopes/1/books'],
  ['GET', '/books/1/journal'],
  ['POST', '/books/1/journal'],
  ['PATCH', `/books/1/journal/${ID}`],
  ['DELETE', `/books/1/journal/${ID}`],
  ['POST', `/books/1/journal/${ID}/restore`],
  ['DELETE', `/books/1/journal/${ID}/permanent`],
  ['GET', '/user-preferences/annotation-colors'],
  ['PUT', '/user-preferences/annotation-colors'],
  ['POST', '/achievements/celebrations/claim'],
  ['POST', `/achievements/celebrations/${ID}/acknowledge`],
  ['POST', '/tts/synthesize/captioned'],
  ['POST', '/watch-downloads'],
  ['POST', '/watch-downloads/media-overlay'],
  ['POST', '/mobile/books/files/1/locate-text'],
  ['GET', '/mobile/year-review/2026'],
  ['POST', '/mobile/visual-match'],
  ['POST', '/mobile/shelf-match'],
  ['GET', '/mobile/books/1/story-edits'],
  ['PUT', `/mobile/books/1/story-edits/${ID}`],
  ['GET', '/mobile/books/files/1/story-guide?format=1'],
  ['GET', '/mobile/books/files/1/story-guide/fixes'],
  ['PUT', `/mobile/books/files/1/story-guide/fixes/${ID}`],
  ['POST', '/mobile/vision-scan'],
  ['POST', '/mobile/reading-help'],
];
const WEB_ROUTES: Array<[method: string, path: string]> = [
  ['GET', '/dashboard/widgets/library-overview'],
  ['GET', '/search?q=dune'],
  ['GET', '/notebook/trash'],
  ['GET', '/reading-history/summary'],
];

const SHARED_UPLOAD_ROUTES: Array<[method: string, path: string]> = [
  ['GET', '/uploads/capabilities'],
  ['POST', '/uploads'],
  ['GET', `/uploads/${ID}`],
  ['POST', `/uploads/${ID}/chunks`],
  ['POST', `/uploads/${ID}/complete`],
  ['DELETE', `/uploads/${ID}`],
];

const THIRD_PARTY_PROGRESS_ROUTES: Array<[method: string, path: string]> = [
  ['GET', '/books/files/1/progress'],
  ['POST', '/books/files/1/progress'],
  ['DELETE', '/books/files/1/progress'],
];

const STORY_GUIDE_SESSION_ROUTES: Array<[method: string, path: string]> = [
  ['GET', '/books/1/story-guide'],
  ['POST', '/books/1/story-guide'],
  ['DELETE', '/books/1/story-guide'],
  ['POST', '/books/1/story-guide/retry'],
  ['POST', '/books/1/story-guide/cancel'],
  ['POST', '/books/1/story-guide/match'],
  ['POST', '/books/generation/story-guides'],
  ['POST', '/books/generation/story-guides/preview'],
  ['GET', '/ai/jobs'],
  ['POST', '/ai/jobs/actions'],
  ['GET', '/jobs'],
  ['GET', '/jobs/summary'],
  ['POST', '/jobs/actions'],
  ['GET', '/admin/ai/features/story-guides'],
  ['GET', '/admin/ai/features/story-guides/guides'],
  ['GET', '/admin/ai/features/story-guides/history'],
  ['POST', '/admin/ai/features/story-guides/delete-all'],
  ['GET', '/admin/ai/features/story-guides/speeds'],
  ['POST', '/admin/ai/features/story-guides/speeds/reset'],
];

describe('Third-party sessions (e2e)', { timeout: TIMEOUT }, () => {
  let ctx: E2EContext;

  beforeAll(async () => {
    ctx = await createE2EContext({ isolateAppData: true });
  });

  afterAll(async () => {
    await closeE2EContext(ctx);
  });

  function send(method: string, path: string, headers: Record<string, string> = { authorization: `Bearer ${ctx.adminToken}` }) {
    const hasBody = method !== 'GET' && method !== 'DELETE';
    return ctx.app.inject({
      method: method as 'GET',
      url: `/api/v1${path}`,
      headers: { ...(hasBody ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(hasBody ? { payload: '{}' } : {}),
    });
  }

  it.each([
    ['GET', '/books/1/story-guide/export'],
    ['GET', '/books/1/story-guide/file'],
    ['POST', '/books/1/story-guide/previous/restore'],
    ['POST', '/story-guides/export/preview'],
    ['POST', '/story-guides/export'],
    ['GET', '/story-guides/imports'],
    ['POST', '/story-guides/imports'],
  ])('has no story guide transfer route for %s %s', async (method, path) => {
    const response = await send(method, path);
    expect(response.statusCode).toBe(404);
    expect(response.json<{ message: string }>().message).toBe(`Cannot ${method} /api/v1${path}`);
  });

  it('advertises a public protocol without revealing account data and keeps Hearth private', async () => {
    const response = await send('GET', '/enve', {});
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ product: 'Enve Library', apiVersion: 1, features: expect.arrayContaining(['native-sessions', 'hearth-v1']) });
    expect(response.headers['set-cookie']).toBeUndefined();
    expect((await send('GET', '/app-info')).json().enveLibrary).toEqual({ product: 'Enve Library', apiVersion: 1 });
    expect((await send('GET', '/enve/hearth', {})).statusCode).toBe(401);
    const home = await send('GET', '/enve/hearth');
    expect(home.statusCode).toBe(200);
    expect(home.headers['cache-control']).toContain('no-store');
    expect(home.json()).toMatchObject({ currentlyReading: { books: [] }, readingGoal: { completedBooks: 0 }, agenda: [] });
  });

  it('accepts a normal user session from a third-party reader', async () => {
    for (const path of ['/notebook/entries', '/dashboard/widgets/currently-reading']) {
      expect((await send('GET', path, {})).statusCode).toBe(401);
      expect((await send('GET', path)).statusCode).toBe(200);
    }
  });

  it('refuses an unrestricted API key on session-only routes', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/api-keys',
      headers: { authorization: `Bearer ${ctx.adminToken}` },
      payload: { name: 'Third-party sessions', access: 'write', admin: true },
    });
    expect(created.statusCode).toBe(201);
    const { token } = created.json<CreatedApiKey>();
    const failures: string[] = [];

    for (const [header, value] of [
      ['x-api-key', token],
      ['authorization', `Bearer ${token}`],
    ]) {
      const headers = { [header]: value };
      const me = await send('GET', '/auth/me', headers);
      expect(me.statusCode).toBe(200);
      expect(me.json()).toMatchObject({ authenticationMethod: 'api_key', isSuperuser: true });

      const routes = [...SESSION_ROUTES, ...STORY_GUIDE_SESSION_ROUTES];
      for (const [method, path] of routes) {
        const response = await send(method, path, headers);
        const errorCode = response.json<{ errorCode?: string }>().errorCode;
        if (response.statusCode !== 403 || errorCode !== 'API_KEY_ROUTE_FORBIDDEN')
          failures.push(`${header} ${method} ${path} -> ${response.statusCode} ${errorCode}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('leaves the routes the web client shares open', async () => {
    for (const [method, path] of WEB_ROUTES) {
      expect((await send(method, path)).statusCode, `${method} ${path}`).toBe(200);
    }
  });

  it('leaves upload sessions open to the web client', async () => {
    for (const [method, path] of SHARED_UPLOAD_ROUTES) {
      const response = await send(method, path);
      expect(response.statusCode, `${method} ${path}`).not.toBe(403);
    }
  });

  it('leaves per-file progress routes open to third-party clients', async () => {
    for (const [method, path] of THIRD_PARTY_PROGRESS_ROUTES) {
      expect((await send(method, path)).statusCode, `${method} ${path}`).not.toBe(403);
    }
  });
});
