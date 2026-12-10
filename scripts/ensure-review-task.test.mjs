import test from "node:test";
import assert from "node:assert/strict";
import { ensureReviewTask } from "./ensure-review-task.mjs";

function fixture(queryTask, createTask = async () => {}) {
  let time = 0;
  const requests = [];
  const events = [];
  return {
    requests,
    events,
    options: {
      stockoutOrderId: 123,
      orderNo: "TEST-ORDER",
      queryTask,
      createTask: async body => { requests.push(body); await createTask(body); },
      output: (step, data) => events.push({ step, ...data }),
      now: () => time,
      sleep: async ms => { time += ms; },
    },
  };
}

test("existing review task does not trigger creation", async () => {
  const f = fixture(async () => ({ task_id: 1 }));
  assert.equal((await ensureReviewTask(f.options)).task_id, 1);
  assert.equal(f.requests.length, 0);
});

test("task appearing during automatic wait does not trigger creation", async () => {
  let reads = 0;
  const f = fixture(async () => ++reads === 4 ? { task_id: 2 } : null);
  assert.equal((await ensureReviewTask(f.options)).task_id, 2);
  assert.equal(f.requests.length, 0);
});

test("final recheck avoids creating a delayed automatic task twice", async () => {
  let reads = 0;
  const f = fixture(async () => ++reads === 17 ? { task_id: 3 } : null);
  assert.equal((await ensureReviewTask(f.options)).task_id, 3);
  assert.equal(f.requests.length, 0);
});

test("timeout creates once using actual order ID and waits for persisted task", async () => {
  let created = false;
  let postCreateReads = 0;
  const f = fixture(async () => created && ++postCreateReads >= 3 ? { task_id: 4 } : null, async () => { created = true; });
  assert.equal((await ensureReviewTask(f.options)).task_id, 4);
  assert.deepEqual(f.requests, [{ stockoutOrderIds: [123] }]);
  assert.deepEqual(f.events.map(event => event.step), ["review-task-create", "review-task-created"]);
});

test("failed creation stops without retrying the mutation", async () => {
  const f = fixture(async () => null, async () => { throw new Error("creation rejected"); });
  await assert.rejects(ensureReviewTask(f.options), /creation rejected/);
  assert.equal(f.requests.length, 1);
});

test("successful submission without persisted task stops without resubmitting", async () => {
  const f = fixture(async () => null);
  await assert.rejects(ensureReviewTask(f.options), /15秒内仍未查询到任务：TEST-ORDER/);
  assert.equal(f.requests.length, 1);
});
