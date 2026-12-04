import { describe, expect, it, vi } from 'vitest';
import { runWorkerTask } from '@/lib/worker/client';
import type { WorkerResponseMessage } from '@/lib/worker/protocol';

type Listener = (event: unknown) => void;

function createFakeWorker() {
  const listeners = new Map<string, Set<Listener>>();

  return {
    posted: [] as unknown[],
    terminated: false,
    addEventListener(type: string, listener: Listener) {
      const set = listeners.get(type) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type: string, listener: Listener) {
      listeners.get(type)?.delete(listener);
    },
    postMessage(message: unknown) {
      this.posted.push(message);
    },
    terminate() {
      this.terminated = true;
    },
    emit(type: string, event: unknown) {
      for (const listener of [...(listeners.get(type) ?? [])]) {
        listener(event);
      }
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

const asWorker = (fake: ReturnType<typeof createFakeWorker>) =>
  fake as unknown as Worker;

describe('runWorkerTask', () => {
  it('按 id 接收进度与结果，并在完成后移除监听', async () => {
    const worker = createFakeWorker();
    const progress = vi.fn();

    const promise = runWorkerTask<{ id: string; type: string }, string>({
      worker: asWorker(worker),
      request: { id: 'task-1', type: 'run' },
      onProgress: progress,
    });

    // 其他任务的消息应被忽略
    worker.emit('message', {
      data: {
        id: 'other',
        type: 'result',
        result: 'wrong',
      } satisfies WorkerResponseMessage<string>,
    });
    worker.emit('message', {
      data: {
        id: 'task-1',
        type: 'progress',
        progress: 0.5,
        stage: 'half',
      } satisfies WorkerResponseMessage<string>,
    });
    worker.emit('message', {
      data: {
        id: 'task-1',
        type: 'result',
        result: 'ok',
      } satisfies WorkerResponseMessage<string>,
    });

    await expect(promise).resolves.toBe('ok');
    expect(progress).toHaveBeenCalledWith(0.5, 'half');
    expect(worker.listenerCount('message')).toBe(0);
  });

  it('Worker 返回 error 时带上 code', async () => {
    const worker = createFakeWorker();
    const promise = runWorkerTask<{ id: string }, string>({
      worker: asWorker(worker),
      request: { id: 'task-2' },
    });

    worker.emit('message', {
      data: {
        id: 'task-2',
        type: 'error',
        code: 'OBFUSCATE_FAILED',
        message: 'boom',
      } satisfies WorkerResponseMessage<string>,
    });

    await expect(promise).rejects.toMatchObject({
      message: 'boom',
      code: 'OBFUSCATE_FAILED',
    });
  });

  it('Worker 崩溃时返回 WORKER_ERROR', async () => {
    const worker = createFakeWorker();
    const promise = runWorkerTask<{ id: string }, string>({
      worker: asWorker(worker),
      request: { id: 'task-3' },
    });

    worker.emit('error', { message: 'crash' });

    await expect(promise).rejects.toMatchObject({
      message: 'crash',
      code: 'WORKER_ERROR',
    });
  });

  it('已取消的 signal 直接拒绝并终止单次 Worker', async () => {
    const worker = createFakeWorker();
    const controller = new AbortController();
    controller.abort();

    await expect(
      runWorkerTask<{ id: string }, string>({
        worker: asWorker(worker),
        request: { id: 'task-4' },
        signal: controller.signal,
        terminateOnSettle: true,
      })
    ).rejects.toMatchObject({ code: 'ABORTED' });

    expect(worker.terminated).toBe(true);
  });

  it('任务成功后按配置终止 Worker', async () => {
    const worker = createFakeWorker();
    const promise = runWorkerTask<{ id: string }, string>({
      worker: asWorker(worker),
      request: { id: 'task-5' },
      terminateOnSettle: true,
    });

    worker.emit('message', {
      data: {
        id: 'task-5',
        type: 'result',
        result: 'done',
      } satisfies WorkerResponseMessage<string>,
    });

    await expect(promise).resolves.toBe('done');
    expect(worker.terminated).toBe(true);
  });
});
