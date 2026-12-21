// '@forge/events' in the browser demo: a job pushed is run by the app's own queue consumer, a moment later.
let consumer = async () => {};
export const consumeWith = (run) => { consumer = run; };

export class Queue {
  async push(job) {
    setTimeout(() => consumer(job), 0);
  }
}
export class InvocationError extends Error {}
export const InvocationErrorCode = { FUNCTION_UPSTREAM_RATE_LIMITED: 'FUNCTION_UPSTREAM_RATE_LIMITED' };
