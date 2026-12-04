import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createJob, getJob, getLegacyDraft, settleJob } from '../webapp/app/jobs.mjs';

const image = (name: string) => ({ name, type: 'image/png', blob: new Blob([name], { type: 'image/png' }) });
const meta = { name: 'first', algorithmVersion: '0.3.0', elapsedMs: 10, renderCell: 40, renderBoard: 29 };
const grid = { rows: 1, cols: 1, colorCount: 1, cells: [[{ code: 'W', hex: 'FFFFFF', external: false }]] };

describe('Webapp job storage', () => {
  beforeEach(() => vi.stubGlobal('indexedDB', new IDBFactory()));
  afterEach(() => vi.unstubAllGlobals());

  it('binds input and output to each job even when an older worker finishes last', async () => {
    await createJob('a', image('first.png'), { board: '52x52' });
    await createJob('b', image('second.png'), { board: '104x104' });
    await settleJob('b', { status: 'error', error: 'second failed' });
    await settleJob('a', { status: 'done', grid, meta });

    expect(await getJob('a')).toMatchObject({
      jobId: 'a', img: { name: 'first.png' }, params: { board: '52x52' }, status: 'done', grid, meta,
    });
    expect(await getJob('b')).toEqual(await getJob());
    expect(await getJob()).toMatchObject({
      jobId: 'b', img: { name: 'second.png' }, params: { board: '104x104' }, status: 'error', error: 'second failed',
    });
    expect(await getJob()).not.toHaveProperty('grid');
    expect(await getJob()).not.toHaveProperty('meta');
    expect(await getJob('missing')).toBeUndefined();
  });

  it('does not attach an earlier result to a pending job or accept a completion after cancellation', async () => {
    await createJob('a', image('first.png'), { board: '52x52' });
    await settleJob('a', { status: 'done', grid, meta });
    await createJob('b', image('second.png'), { board: '104x104' });
    expect(await getJob()).toMatchObject({ jobId: 'b', status: 'pending' });
    expect(await getJob()).not.toHaveProperty('grid');
    expect(await settleJob('b', { status: 'cancelled' })).toBe('cancelled');
    expect(await settleJob('b', { status: 'done', grid, meta })).toBe('cancelled');
    expect(await getJob('b')).not.toHaveProperty('grid');
    expect(await getJob('a')).toMatchObject({ status: 'done', grid, meta });
  });

  it('commits only one terminal outcome when the same job runs in two tabs', async () => {
    await createJob('a', image('first.png'), {});
    const statuses = await Promise.all([
      settleJob('a', { status: 'done', grid, meta }),
      settleJob('a', { status: 'error', error: 'second worker failed' }),
    ]);
    const job = await getJob('a');
    expect(statuses).toEqual([job?.status, job?.status]);
    if (job?.status === 'done') expect(job).toMatchObject({ grid, meta });
    else expect(job).toMatchObject({ status: 'error', error: 'second worker failed' });
  });

  it('rolls back the latest pointer when a duplicate job creation aborts', async () => {
    await createJob('a', image('first.png'), {});
    await createJob('b', image('second.png'), {});
    await expect(createJob('a', image('duplicate.png'), {})).rejects.toMatchObject({ name: 'ConstraintError' });
    expect(await getJob('a')).toMatchObject({ img: { name: 'first.png' } });
    expect(await getJob()).toMatchObject({ jobId: 'b' });
  });

  it('recovers a legacy draft without exposing the unbound legacy grid, meta or error', async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('mirrorpin-webapp', 2);
      req.onupgradeneeded = () => {
        const store = req.result.createObjectStore('kv');
        store.put(image('legacy.png'), 'img');
        store.put({ board: '78x52' }, 'params');
        store.put(grid, 'grid');
        store.put(meta, 'meta');
        store.put('old error', 'error');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    expect(await getLegacyDraft()).toMatchObject({ img: { name: 'legacy.png' }, params: { board: '78x52' } });
    expect(await getJob()).toBeUndefined();
  });
});
