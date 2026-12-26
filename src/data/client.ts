/** Volání výpočetního workeru jako obyčejné asynchronní funkce. */
import type { WorkerApi, WorkerCall, WorkerReply, WorkerType } from '../worker/protocol';

interface Waiting {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export class Planner {
  private worker!: Worker;
  private nextId = 1;
  private readonly waiting = new Map<number, Waiting>();
  /** Zavolá se po pádu workeru; data je pak potřeba načíst znovu. */
  onRestart: () => void = () => undefined;

  constructor() {
    this.spawn();
  }

  private spawn(): void {
    this.worker = new Worker(new URL('../worker/planner.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      const reply = event.data;
      const call = this.waiting.get(reply.id);
      if (!call) return;
      this.waiting.delete(reply.id);
      if (reply.ok) call.resolve(reply.res);
      else call.reject(new Error(reply.error));
    };
    this.worker.onerror = () => {
      this.worker.terminate();
      for (const call of this.waiting.values()) call.reject(new Error('Výpočet spojení spadl.'));
      this.waiting.clear();
      this.spawn();
      this.onRestart();
    };
  }

  call<T extends WorkerType>(type: T, req: WorkerApi[T]['req']): Promise<WorkerApi[T]['res']> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
      const message: WorkerCall<T> = { id, type, req };
      this.worker.postMessage(message);
    });
  }
}
