export async function ensureReviewTask({ stockoutOrderId, orderNo, queryTask, createTask, output, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, timeoutMs = 15000 }) {
  async function waitForTask() {
    const deadline = now() + timeoutMs;
    while (true) {
      const task = await queryTask();
      if (task) return task;
      const remaining = deadline - now();
      if (remaining <= 0) return null;
      await sleep(Math.min(1000, remaining));
    }
  }

  let task = await waitForTask();
  if (task) return task;

  // Recheck immediately before the mutation in case automatic creation was delayed.
  task = await queryTask();
  if (task) return task;
  output("review-task-create", { stockoutOrderId, stockoutOrderNo: orderNo });
  await createTask({ stockoutOrderIds: [stockoutOrderId] });
  task = await waitForTask();
  if (!task) throw new Error(`已提交手动生成复核任务，但15秒内仍未查询到任务：${orderNo}，流程已停止，请检查后再续跑`);
  output("review-task-created", { stockoutOrderNo: orderNo, taskId: task.task_id });
  return task;
}
