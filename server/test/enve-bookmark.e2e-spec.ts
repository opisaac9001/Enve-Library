import { bookFiles, books } from '../src/db/schema';
import {
  authHeader,
  closeReaderStateIsolationE2EContext,
  createLibraryWithFolder,
  createReaderStateIsolationE2EContext,
  createUserAndLogin,
  grantLibraryAccess,
  type ReaderStateIsolationE2EContext,
  type TestUserSession,
} from './e2e/reader-state-isolation/reader-state-isolation-harness';

describe('Enve reader bookmark notes', { timeout: 90000 }, () => {
  let ctx: ReaderStateIsolationE2EContext;
  let reader: TestUserSession;
  let second: TestUserSession;
  let url: string;
  let epub: number;
  let pdf: number;
  let otherEdition: number;
  let unrelated: number;

  beforeAll(async () => {
    ctx = await createReaderStateIsolationE2EContext();
    const library = await createLibraryWithFolder(ctx);
    reader = await createUserAndLogin(ctx);
    second = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, reader.userId, library.libraryId);
    await grantLibraryAccess(ctx, second.userId, library.libraryId);
    const [book, other] = await ctx.db
      .insert(books)
      .values([library, { ...library, folderPath: library.folderPath + '/other' }])
      .returning({ id: books.id });
    url = `/api/v1/books/${book.id}/bookmarks`;
    const files = await ctx.db
      .insert(bookFiles)
      .values(
        ['epub', 'pdf', 'pdf', 'pdf'].map((format, index) => ({
          bookId: index === 3 ? other.id : book.id,
          libraryFolderId: library.libraryFolderId,
          absolutePath: `${library.folderPath}/edition-${index}.${format}`,
          format,
          ino: BigInt(index + 1),
        })),
      )
      .returning({ id: bookFiles.id });
    [epub, pdf, otherEdition, unrelated] = files.map((file) => file.id);
  });

  afterAll(async () => {
    if (ctx) await closeReaderStateIsolationE2EContext(ctx);
  });

  function send(user: TestUserSession, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: object) {
    return ctx.app.inject({ method, url: url + path, headers: authHeader(user.accessToken), ...(payload && { payload }) });
  }

  it('writes the note with the CFI, keeps retries idempotent and restores notes on the same account only', async () => {
    const location = { cfi: 'epubcfi(/6/2!/4/2/1:0)', bookFileId: epub, title: 'Opening' };
    const created = await send(reader, 'POST', '', { ...location, note: '  Compare these editions  ' });
    expect(created.statusCode).toBe(201);
    const { id, clientId } = created.json();
    const saved = { id, clientId, ...location, note: 'Compare these editions' };
    expect(created.json()).toMatchObject(saved);
    expect((await send(reader, 'POST', '', { ...location, title: 'Stale', note: 'Retry' })).json()).toMatchObject(saved);
    expect((await send(reader, 'GET', `?readerFileId=${epub}`)).json()).toMatchObject([saved]);

    const theirs = await send(second, 'POST', '', { ...location, note: 'Other reader' });
    expect(theirs.statusCode).toBe(201);
    expect(theirs.json().id).not.toBe(id);
    expect((await send(second, 'PATCH', '/' + id, { note: null })).statusCode).toBe(404);
    expect((await send(reader, 'DELETE', '/' + id)).statusCode).toBe(204);
    expect((await send(reader, 'POST', '', { ...location, note: 'Revised' })).json()).toMatchObject({ ...saved, note: 'Revised' });
    expect((await send(reader, 'DELETE', '/' + id)).statusCode).toBe(204);
    expect((await send(reader, 'POST', '', location)).json()).toMatchObject({ ...saved, note: 'Revised' });
    expect((await send(reader, 'DELETE', '/' + id)).statusCode).toBe(204);
    expect((await send(reader, 'POST', '', { ...location, note: null })).json()).toMatchObject({ ...saved, note: null });
    expect((await send(second, 'GET', '')).json()).toMatchObject([{ ...location, note: 'Other reader' }]);
  });

  it('keeps notes on the same page independent across PDF editions', async () => {
    const first = { page: 0, title: 'Cover', bookFileId: pdf };
    const created = await send(reader, 'POST', '', { ...first, note: ' First printing ' });
    expect(created.statusCode).toBe(201);
    const saved = { id: created.json().id, bookFileId: pdf, pageIndex: 0, note: 'First printing' };
    expect(created.json()).toMatchObject(saved);
    expect((await send(reader, 'POST', '', { ...first, note: null })).json()).toMatchObject(saved);
    expect((await send(reader, 'POST', '', { ...first, bookFileId: otherEdition, note: 'Second printing' })).statusCode).toBe(201);
    expect((await send(reader, 'GET', `?kind=page&readerFileId=${otherEdition}`)).json()).toMatchObject([{ note: 'Second printing' }]);
    expect((await send(reader, 'GET', `?kind=page&readerFileId=${pdf}`)).json()).toMatchObject([saved]);
    expect((await send(reader, 'POST', '', { ...first, bookFileId: unrelated, note: 'Wrong book' })).statusCode).toBe(400);
  });

  it('rejects invalid notes before inserting and accepts older requests without a note', async () => {
    const location = { page: 5, title: 'Contents', bookFileId: pdf };
    for (const note of [41, 'hidden\0text', 'x'.repeat(4001)]) {
      expect((await send(reader, 'POST', '', { ...location, note })).statusCode).toBe(400);
    }
    const created = await send(reader, 'POST', '', { ...location, note: 'x'.repeat(4000) });
    expect(created.statusCode).toBe(201);
    expect(created.json().note).toBe('x'.repeat(4000));
    expect((await send(reader, 'PATCH', '/' + created.json().id, { note: '   ' })).json().note).toBeNull();
    expect((await send(reader, 'POST', '', { ...location, page: 6 })).json().note).toBeNull();
  });
});
