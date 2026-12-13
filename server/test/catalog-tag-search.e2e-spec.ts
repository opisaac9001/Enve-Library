import { randomUUID } from 'crypto';

import * as schema from '../src/db/schema';
import {
  authHeader,
  closeAuthorizationMatrixE2EContext,
  createAuthorizationMatrixE2EContext,
  createLibraryWithFolder,
  createUserAndLogin,
  grantLibraryAccess,
  type AuthorizationMatrixE2EContext,
  type CreatedLibrary,
  type TestUserSession,
} from './e2e/authorization-matrix/authorization-matrix-harness';

describe('Catalog tag search (e2e)', { timeout: 60_000 }, () => {
  let ctx: AuthorizationMatrixE2EContext;
  let reader: TestUserSession;
  let library: CreatedLibrary;
  let taggedId: number;
  let titleId: number;
  const token = randomUUID();
  const tagName = `Café 100%_ #z ${token}`;

  async function addBook(target: CreatedLibrary, title: string, tagIds: number[]): Promise<number> {
    const [book] = await ctx.db
      .insert(schema.books)
      .values({
        libraryId: target.libraryId,
        libraryFolderId: target.libraryFolderId,
        folderPath: `${target.folderPath}/${randomUUID()}`,
        status: 'present',
      })
      .returning({ id: schema.books.id });
    const bookId = book!.id;
    await ctx.db.insert(schema.bookMetadata).values({ bookId, title });
    if (tagIds.length) await ctx.db.insert(schema.bookTags).values(tagIds.map((tagId) => ({ tagId, bookId })));
    return bookId;
  }

  beforeAll(async () => {
    ctx = await createAuthorizationMatrixE2EContext();
    library = await createLibraryWithFolder(ctx, { name: `Public ${token}` });
    const hidden = await createLibraryWithFolder(ctx, { name: `Private ${token}` });
    reader = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, reader.userId, library.libraryId);

    const [tag, secondary, excluded, percent, underscore] = await ctx.db
      .insert(schema.tags)
      .values([
        { name: tagName },
        { name: `Second ${tagName}` },
        { name: `Excluded ${token}` },
        { name: `Cafe 100X_ ${token}` },
        { name: `Cafe 100%X ${token}` },
      ])
      .returning({ id: schema.tags.id });
    taggedId = await addBook(library, 'A tag match', [tag!.id, secondary!.id]);
    titleId = await addBook(library, 'Café 100%_', []);
    await addBook(library, 'Wildcards', [percent!.id, underscore!.id]);
    await addBook(library, 'Filtered', [tag!.id, excluded!.id]);
    await addBook(hidden, 'Hidden', [tag!.id]);
    await ctx.db.insert(schema.userContentFilterTags).values({ userId: reader.userId, filterType: 'exclude', tagId: excluded!.id });
  });

  afterAll(async () => {
    if (ctx) await closeAuthorizationMatrixE2EContext(ctx);
  });

  it('deduplicates short and long tag matches before paging and applies access and content filters', async () => {
    for (const url of ['/api/v1/books/query', `/api/v1/libraries/${library.libraryId}/books`]) {
      for (const q of ['#Z', 'cafe 100%_ #z']) {
        const page = await ctx.app.inject({
          method: 'POST',
          url,
          headers: authHeader(reader.accessToken),
          payload: { q, pagination: { page: 0, size: 1 } },
        });
        expect(page.statusCode, page.body).toBe(201);
        expect(page.json()).toMatchObject({ total: 1, items: [{ id: taggedId }] });
      }
    }
  });

  it('ranks the exact title first and explains the original tag on the other book', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/search?q=${encodeURIComponent('cafe  100%_')}`,
      headers: authHeader(reader.accessToken),
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().books).toMatchObject({
      total: 2,
      items: [
        { item: { id: titleId }, matchedField: 'title' },
        { item: { id: taggedId }, matchedField: 'tag', matchedText: tagName },
      ],
    });
  });

  it('includes visible tag matches once in the book picker and treats wildcards literally', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/books/search?q=${encodeURIComponent('cafe 100%_')}`,
      headers: authHeader(reader.accessToken),
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(
      response
        .json()
        .map((item: { id: number }) => item.id)
        .sort(),
    ).toEqual([taggedId, titleId].sort());
  });
});
