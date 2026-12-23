// Node.js SDK smoke test against OpenServiceBus (rhea-based AMQP stack).
//
// Canonical smoke sequence - identical across the dotnet/node/java/python smokes:
//   send -> peek -> receive -> complete -> schedule -> cancelSchedule -> session receive
//   -> topic session receive -> admin create/get/roundtrip/size limit/status gate/delete detach/delete (ATOM management API)
//   -> purge (JSON management API) -> transfer dlq -> sql filter -> dlq resend
//   -> queue dedup -> topic dedup -> batch dedup -> abandon props -> lock lost
//   -> topic schedule -> correlation filter -> system props -> batch receive -> hierarchical names
//   -> topic runtime props -> many links -> idle receiver -> long session handler -> like wildcards
//   (-> cross-entity txn runs in the dotnet and java smokes; @azure/service-bus does not
//    expose AMQP transactions, so there is nothing to exercise)
// against the entities in ../config.json. Override the broker via SMOKE_CONNECTION.
// Regression guard for GitHub issue #1 (rhea reply links with empty target addresses).

import { ServiceBusClient } from "@azure/service-bus";
import Long from "long";

const conn =
  process.env.SMOKE_CONNECTION ??
  "Endpoint=sb://localhost:5672;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=SAS_KEY_VALUE;UseDevelopmentEmulator=true";

// Fail fast: default operation timeouts turn any broker regression into minutes of hang.
const client = new ServiceBusClient(conn, {
  retryOptions: { timeoutInMs: 15_000, maxRetries: 1 },
});
const results = [];
const check = (name, ok, extra = "") => {
  results.push(`${ok ? "PASS" : "FAIL"} ${name}${extra ? " " + extra : ""}`);
};

const run = async () => {
  const stamp = Date.now().toString(36);
  const messageId = `node-${stamp}`;

  // 1. send - exercises $cbs put-token.
  const sender = client.createSender("smoke-queue");
  await sender.sendMessages({ body: "hello from node", messageId });
  check("send", true);

  // 2. peek - $management request/response.
  const receiver = client.createReceiver("smoke-queue");
  const peeked = await receiver.peekMessages(10);
  check("peek", peeked.some((m) => m.messageId === messageId));

  // 3. receive + 4. complete.
  const msgs = await receiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  check("receive", msgs.length === 1 && msgs[0].body === "hello from node");
  await receiver.completeMessage(msgs[0]);
  check("complete", true);
  await receiver.close();

  // 5. schedule + 6. cancelSchedule - two more $management operations.
  const seq = await sender.scheduleMessages({ body: "future" }, new Date(Date.now() + 300_000));
  check("schedule", seq.length === 1);
  await sender.cancelScheduledMessages(seq);
  check("cancelSchedule", true);
  await sender.close();

  // 7. session receive - send into a session, accept it, receive in it.
  const sessionId = `node-session-${stamp}`;
  const sessionSender = client.createSender("smoke-sessions");
  await sessionSender.sendMessages({ body: "session msg", sessionId });
  await sessionSender.close();

  const session = await client.acceptSession("smoke-sessions", sessionId);
  const smsgs = await session.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  check("session receive", smsgs.length === 1 && smsgs[0].body === "session msg");
  await session.completeMessage(smsgs[0]);
  await session.close();

  // 8. topic session receive - publish with a session id, accept the session on a
  // session-enabled SUBSCRIPTION (regression guard for issue #18).
  const topicSessionId = `node-topic-session-${stamp}`;
  const topicSender = client.createSender("smoke-topic");
  await topicSender.sendMessages({ body: "topic session msg", sessionId: topicSessionId, messageId: `nts-${stamp}` });
  await topicSender.close();

  const topicSession = await client.acceptSession("smoke-topic", "smoke-topic-sessions", topicSessionId);
  const tsMsgs = await topicSession.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  check("topic session receive", tsMsgs.length === 1 && tsMsgs[0].body === "topic session msg");
  if (tsMsgs.length === 1) await topicSession.completeMessage(tsMsgs[0]);
  await topicSession.close();

  // 9-12. admin entity CRUD over the ATOM management API served on the same port as
  // AMQP. The JS SDK's ServiceBusAdministrationClient cannot target a plaintext
  // emulator yet - @azure/service-bus 7.9.5 hardcodes the scheme
  // (serviceBusAtomManagementClient.js: `https://${this.endpoint}/${path}`) - so this
  // exercises the exact same protocol with plain HTTP until the SDK catches up.
  const httpBase = `http://${conn.match(/Endpoint=sb:\/\/([^;/]+)/i)[1]}`;
  const adminQueue = `smoke-admin-node-${stamp}`;
  const queueXml =
    '<entry xmlns="http://www.w3.org/2005/Atom"><content type="application/xml">' +
    '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">' +
    "<MaxDeliveryCount>7</MaxDeliveryCount><AutoDeleteOnIdle>PT10M</AutoDeleteOnIdle><MaxSizeInMegabytes>2048</MaxSizeInMegabytes></QueueDescription></content></entry>";

  const put = await fetch(`${httpBase}/${adminQueue}?api-version=2021-05`, {
    method: "PUT",
    headers: { "Content-Type": "application/atom+xml" },
    body: queueXml,
  });
  check("admin create queue", put.status === 201, put.status === 201 ? "" : `status ${put.status}`);

  const got = await fetch(`${httpBase}/${adminQueue}?api-version=2021-05`);
  const gotBody = await got.text();
  check("admin get queue", got.status === 200 && gotBody.includes("<MaxDeliveryCount>7</MaxDeliveryCount>") && gotBody.includes("<AutoDeleteOnIdle>PT10M</AutoDeleteOnIdle>") && gotBody.includes("<MaxSizeInMegabytes>2048</MaxSizeInMegabytes>"));

  // The admin-created queue must be immediately usable on the data plane.
  const adminSender = client.createSender(adminQueue);
  // messageId is required: the JS SDK keys its auto-lock-renewal bookkeeping on it and
  // completeMessage throws on a message that has none.
  await adminSender.sendMessages({ body: "admin roundtrip", messageId: `node-admin-${stamp}` });
  await adminSender.close();
  const adminReceiver = client.createReceiver(adminQueue);
  const aMsgs = await adminReceiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  check("admin roundtrip", aMsgs.length === 1 && aMsgs[0].body === "admin roundtrip");
  if (aMsgs.length === 1) await adminReceiver.completeMessage(aMsgs[0]);
  await adminReceiver.close();

  // 13. admin size limit - a 300 KB message must be rejected against the default
  // 256 KB limit the sender link advertises (issue #24).
  let oversizeBlocked = false;
  try {
    await client
      .createSender(adminQueue)
      .sendMessages({ body: new Uint8Array(300 * 1024), messageId: `oversize-${stamp}` });
  } catch {
    oversizeBlocked = true;
  }
  check("admin size limit", oversizeBlocked);

  // 14. admin status gate - SendDisabled rejects sends, Active restores them (issue #22).
  const statusXml = (status) =>
    '<entry xmlns="http://www.w3.org/2005/Atom"><content type="application/xml">' +
    '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">' +
    `<MaxDeliveryCount>7</MaxDeliveryCount><Status>${status}</Status></QueueDescription></content></entry>`;
  const putStatus = (status) =>
    fetch(`${httpBase}/${adminQueue}?api-version=2021-05`, {
      method: "PUT",
      headers: { "Content-Type": "application/atom+xml", "If-Match": "*" },
      body: statusXml(status),
    });
  await putStatus("SendDisabled");
  let blocked = false;
  try {
    await client.createSender(adminQueue).sendMessages({ body: "must not land", messageId: `blocked-${stamp}` });
  } catch {
    blocked = true;
  }
  await putStatus("Active");
  const reopened = client.createSender(adminQueue);
  await reopened.sendMessages({ body: "flowing again", messageId: `reopened-${stamp}` });
  await reopened.close();
  check("admin status gate", blocked);

  // 15. admin delete detach - deleting the queue under a live receiver must detach the
  // link promptly instead of stalling the close on the SDK's drain timeout (issue #36).
  // Await the pending receive BEFORE closing: it settles once the broker detaches the
  // link, so the close never crosses the in-flight detach on the wire.
  const doomedReceiver = client.createReceiver(adminQueue);
  const leftover = await doomedReceiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  if (leftover.length === 1) await doomedReceiver.completeMessage(leftover[0]);
  const pendingReceive = doomedReceiver
    .receiveMessages(1, { maxWaitTimeInMs: 30_000 })
    .catch(() => []);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const detachStart = Date.now();
  const del = await fetch(`${httpBase}/${adminQueue}?api-version=2021-05`, { method: "DELETE" });
  await pendingReceive;
  await doomedReceiver.close();
  const detachMs = Date.now() - detachStart;
  check("admin delete detach", detachMs < 15_000, `${detachMs}ms`);

  const gone = await fetch(`${httpBase}/${adminQueue}?api-version=2021-05`);
  check("admin delete queue", del.status === 200 && gone.status === 404);

  // 16. purge - the emulator-native message purge on the JSON management API
  // (issue #36): every message goes, the queue itself stays.
  const mgmtBase = process.env.SMOKE_MANAGEMENT ?? "http://localhost:5300";
  const purgeQueue = `smoke-purge-node-${stamp}`;
  const emptyQueueXml =
    '<entry xmlns="http://www.w3.org/2005/Atom"><content type="application/xml">' +
    '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/></content></entry>';
  await fetch(`${httpBase}/${purgeQueue}?api-version=2021-05`, {
    method: "PUT",
    headers: { "Content-Type": "application/atom+xml" },
    body: emptyQueueXml,
  });
  const purgeSender = client.createSender(purgeQueue);
  await purgeSender.sendMessages({ body: "one", messageId: `purge-1-${stamp}` });
  await purgeSender.sendMessages({ body: "two", messageId: `purge-2-${stamp}` });
  await purgeSender.close();
  const crossSiteResp = await fetch(`${mgmtBase}/queues/${purgeQueue}/messages`, {
    method: "DELETE",
    headers: { Origin: "https://other-site.example" },
  });
  const purgeResp = await fetch(`${mgmtBase}/queues/${purgeQueue}/messages`, { method: "DELETE" });
  const purgeJson = purgeResp.ok ? await purgeResp.json() : {};
  const purgeReceiver = client.createReceiver(purgeQueue);
  const afterPurge = await purgeReceiver.receiveMessages(1, { maxWaitTimeInMs: 2_000 });
  await purgeReceiver.close();
  check("admin purge cross-site", crossSiteResp.status === 403, crossSiteResp.status === 403 ? "" : `status ${crossSiteResp.status}`);
  check("admin purge", purgeResp.ok && purgeJson.purged === 2 && afterPurge.length === 0,
    purgeResp.ok ? "" : `status ${purgeResp.status}`);
  await fetch(`${httpBase}/${purgeQueue}?api-version=2021-05`, { method: "DELETE" });

  // 17. transfer dlq - a send whose auto-forward target was deleted lands in the
  // source queue's $Transfer/$DeadLetterQueue with a descriptive reason (issue #25).
  const fwdTarget = `smoke-fwd-target-${stamp}`;
  const fwdSource = `smoke-fwd-${stamp}`;
  await fetch(`${httpBase}/${fwdTarget}?api-version=2021-05`, {
    method: "PUT",
    headers: { "Content-Type": "application/atom+xml" },
    body: emptyQueueXml,
  });
  const fwdXml =
    '<entry xmlns="http://www.w3.org/2005/Atom"><content type="application/xml">' +
    '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">' +
    `<ForwardTo>${fwdTarget}</ForwardTo></QueueDescription></content></entry>`;
  await fetch(`${httpBase}/${fwdSource}?api-version=2021-05`, {
    method: "PUT",
    headers: { "Content-Type": "application/atom+xml" },
    body: fwdXml,
  });
  await fetch(`${httpBase}/${fwdTarget}?api-version=2021-05`, { method: "DELETE" });
  const fwdSender = client.createSender(fwdSource);
  await fwdSender.sendMessages({ body: "undeliverable", messageId: `tdlq-${stamp}` });
  await fwdSender.close();
  const transferReceiver = client.createReceiver(fwdSource, { subQueueType: "transferDeadLetter" });
  const movedMsgs = await transferReceiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  if (movedMsgs.length === 1) await transferReceiver.completeMessage(movedMsgs[0]);
  await transferReceiver.close();
  const transferOk = movedMsgs.length === 1 && movedMsgs[0].deadLetterReason === "MessagingEntityNotFound";
  check(
    "transfer dlq",
    transferOk,
    transferOk ? "" : movedMsgs.length === 0 ? "no message" : movedMsgs[0].deadLetterReason ?? "no reason",
  );
  await fetch(`${httpBase}/${fwdSource}?api-version=2021-05`, { method: "DELETE" });

  // 18. sql filter - an arithmetic SQL rule routes only matching messages (issue #26).
  const filterTopic = `smoke-filter-${stamp}`;
  const atomPut = (path, descriptionXml) =>
    fetch(`${httpBase}/${path}?api-version=2021-05`, {
      method: "PUT",
      headers: { "Content-Type": "application/atom+xml" },
      body:
        '<entry xmlns="http://www.w3.org/2005/Atom"><content type="application/xml">' +
        descriptionXml +
        "</content></entry>",
    });
  await atomPut(filterTopic,
    '<TopicDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  await atomPut(`${filterTopic}/subscriptions/flt`,
    '<SubscriptionDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  await fetch(`${httpBase}/${filterTopic}/subscriptions/flt/rules/$Default?api-version=2021-05`, { method: "DELETE" });
  const ruleResp = await atomPut(`${filterTopic}/subscriptions/flt/rules/high`,
    '<RuleDescription xmlns:i="http://www.w3.org/2001/XMLSchema-instance" xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">' +
    '<Filter i:type="SqlFilter"><SqlExpression>priority + 1 >= @threshold</SqlExpression>' +
    '<Parameters><KeyValueOfstringanyType><Key>@threshold</Key>' +
    '<Value xmlns:d6p1="http://www.w3.org/2001/XMLSchema" i:type="d6p1:int">5</Value>' +
    '</KeyValueOfstringanyType></Parameters></Filter></RuleDescription>');
  const filterSender = client.createSender(filterTopic);
  await filterSender.sendMessages({ body: "match", messageId: `flt-match-${stamp}`, applicationProperties: { priority: 4 } });
  await filterSender.sendMessages({ body: "miss", messageId: `flt-miss-${stamp}`, applicationProperties: { priority: 1 } });
  await filterSender.close();
  const filterReceiver = client.createReceiver(filterTopic, "flt");
  const filtered = await filterReceiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  if (filtered.length === 1) await filterReceiver.completeMessage(filtered[0]);
  const extra = await filterReceiver.receiveMessages(1, { maxWaitTimeInMs: 2_000 });
  await filterReceiver.close();
  const filterOk =
    ruleResp.status === 201 &&
    filtered.length === 1 &&
    filtered[0].messageId === `flt-match-${stamp}` &&
    extra.length === 0;
  check(
    "sql filter",
    filterOk,
    filterOk ? "" : `rule ${ruleResp.status}, got ${filtered.length} msg(s), extra ${extra.length}`,
  );
  await fetch(`${httpBase}/${filterTopic}?api-version=2021-05`, { method: "DELETE" });

  // 19. dlq resend - the peek-clone-send recipe the Explorer's Resend rides on (issue
  // #28): dead-letter a message, peek it off the DLQ, send a cleaned copy with a fresh
  // id, receive the copy on the queue, and verify the DLQ original stays untouched.
  const resendQueue = `smoke-resend-${stamp}`;
  await atomPut(resendQueue,
    '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  const resendSender = client.createSender(resendQueue);
  await resendSender.sendMessages({
    body: "resend me",
    messageId: `resend-orig-${stamp}`,
    applicationProperties: { attempt: 1 },
  });
  const resendReceiver = client.createReceiver(resendQueue);
  const poison = await resendReceiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  if (poison.length === 1) {
    await resendReceiver.deadLetterMessage(poison[0], { deadLetterReason: "smoke-poison" });
  }
  const resendDlq = client.createReceiver(resendQueue, { subQueueType: "deadLetter" });
  const dead = (await resendDlq.peekMessages(10, { fromSequenceNumber: Long.fromNumber(1) })).find(
    (m) => m.messageId === `resend-orig-${stamp}`,
  );
  let resendOk = false;
  let resendDetail = "original not peekable from the DLQ";
  if (dead) {
    const props = { ...dead.applicationProperties };
    delete props.DeadLetterReason;
    delete props.DeadLetterErrorDescription;
    delete props["Diagnostic-Id"];
    await resendSender.sendMessages({
      body: dead.body,
      messageId: `resend-copy-${stamp}`,
      applicationProperties: props,
    });
    const redelivered = await resendReceiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
    if (redelivered.length === 1) await resendReceiver.completeMessage(redelivered[0]);
    const stillDead = (await resendDlq.peekMessages(10, { fromSequenceNumber: Long.fromNumber(1) })).some(
      (m) => m.messageId === `resend-orig-${stamp}`,
    );
    resendOk =
      redelivered.length === 1 &&
      redelivered[0].messageId === `resend-copy-${stamp}` &&
      redelivered[0].body === "resend me" &&
      (redelivered[0].deliveryCount ?? 1) <= 1 &&
      !("DeadLetterReason" in (redelivered[0].applicationProperties ?? {})) &&
      stillDead;
    resendDetail = redelivered.length === 0 ? "copy not received" : stillDead ? "" : "DLQ original vanished";
  }
  check("dlq resend", resendOk, resendOk ? "" : resendDetail);
  await resendSender.close();
  await resendReceiver.close();
  await resendDlq.close();
  await fetch(`${httpBase}/${resendQueue}?api-version=2021-05`, { method: "DELETE" });

  // 20. queue dedup - a duplicate-detection queue silently drops a repeated MessageId
  // within the window (issue #29 hardening): three sends, one shared id, two survivors.
  const dedupQueue = `smoke-dedup-${stamp}`;
  await atomPut(dedupQueue,
    '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">' +
    "<RequiresDuplicateDetection>true</RequiresDuplicateDetection>" +
    "<DuplicateDetectionHistoryTimeWindow>PT10M</DuplicateDetectionHistoryTimeWindow></QueueDescription>");
  const dedupSender = client.createSender(dedupQueue);
  await dedupSender.sendMessages({ body: "first", messageId: `dupq-${stamp}` });
  await dedupSender.sendMessages({ body: "retry", messageId: `dupq-${stamp}` });
  await dedupSender.sendMessages({ body: "unique", messageId: `dupq-other-${stamp}` });
  const dedupReceiver = client.createReceiver(dedupQueue);
  let dedupSeen = 0;
  for (;;) {
    const got = await dedupReceiver.receiveMessages(1, { maxWaitTimeInMs: 2000 });
    if (got.length === 0) break;
    await dedupReceiver.completeMessage(got[0]);
    dedupSeen++;
  }
  check("queue dedup", dedupSeen === 2, dedupSeen === 2 ? "" : `got ${dedupSeen} message(s)`);

  // 21. topic dedup - duplicate detection runs at the TOPIC before fan-out (issue #29):
  // a duplicate publish reaches zero subscriptions; each subscription sees exactly one copy.
  const dedupTopic = `smoke-dedup-topic-${stamp}`;
  await atomPut(dedupTopic,
    '<TopicDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">' +
    "<RequiresDuplicateDetection>true</RequiresDuplicateDetection></TopicDescription>");
  await atomPut(`${dedupTopic}/subscriptions/s1`,
    '<SubscriptionDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  await atomPut(`${dedupTopic}/subscriptions/s2`,
    '<SubscriptionDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  const topicDedupSender = client.createSender(dedupTopic);
  await topicDedupSender.sendMessages({ body: "evt", messageId: `dupt-${stamp}` });
  await topicDedupSender.sendMessages({ body: "evt-retry", messageId: `dupt-${stamp}` });
  await topicDedupSender.close();
  let topicDedupOk = true;
  let topicDedupDetail = "";
  for (const sub of ["s1", "s2"]) {
    const subReceiver = client.createReceiver(dedupTopic, sub);
    let got = 0;
    for (;;) {
      const batch = await subReceiver.receiveMessages(1, { maxWaitTimeInMs: 2000 });
      if (batch.length === 0) break;
      await subReceiver.completeMessage(batch[0]);
      got++;
    }
    await subReceiver.close();
    if (got !== 1) {
      topicDedupOk = false;
      topicDedupDetail = `subscription ${sub} got ${got} message(s)`;
    }
  }
  check("topic dedup", topicDedupOk, topicDedupDetail);
  await fetch(`${httpBase}/${dedupTopic}?api-version=2021-05`, { method: "DELETE" });

  // 22. batch dedup - one batched envelope with an in-batch duplicate: each inner
  // message is checked individually, so the duplicate is dropped and distinct ids land.
  await dedupSender.sendMessages([
    { body: "one", messageId: `dupb-${stamp}` },
    { body: "dup-of-one", messageId: `dupb-${stamp}` },
    { body: "two", messageId: `dupb2-${stamp}` },
  ]);
  let batchSeen = 0;
  for (;;) {
    const got = await dedupReceiver.receiveMessages(1, { maxWaitTimeInMs: 2000 });
    if (got.length === 0) break;
    await dedupReceiver.completeMessage(got[0]);
    batchSeen++;
  }
  check("batch dedup", batchSeen === 2, batchSeen === 2 ? "" : `got ${batchSeen} message(s)`);
  await dedupSender.close();
  await dedupReceiver.close();
  await fetch(`${httpBase}/${dedupQueue}?api-version=2021-05`, { method: "DELETE" });

  // 23. abandon props - PropertiesToModify on abandon (issue #30): the map merges into
  // the stored message so the redelivery carries it.
  const ptmQueue = `smoke-ptm-${stamp}`;
  await atomPut(ptmQueue,
    '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  const ptmSender = client.createSender(ptmQueue);
  await ptmSender.sendMessages({
    body: "try me",
    messageId: `ptm-${stamp}`,
    applicationProperties: { existing: "old" },
  });
  const ptmReceiver = client.createReceiver(ptmQueue);
  const [ptmFirst] = await ptmReceiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  if (ptmFirst) {
    await ptmReceiver.abandonMessage(ptmFirst, { "retry-reason": "timeout", existing: "new" });
  }
  const [ptmSecond] = await ptmReceiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  if (ptmSecond) await ptmReceiver.completeMessage(ptmSecond);
  const ptmOk =
    !!ptmSecond &&
    ptmSecond.applicationProperties?.["retry-reason"] === "timeout" &&
    ptmSecond.applicationProperties?.existing === "new" &&
    ptmSecond.deliveryCount === 1;
  check("abandon props", ptmOk, ptmOk ? "" : !ptmSecond ? "no redelivery" : "properties missing");
  await ptmSender.close();
  await ptmReceiver.close();
  await fetch(`${httpBase}/${ptmQueue}?api-version=2021-05`, { method: "DELETE" });

  // 24. lock lost - settling after the lock deadline fails with MessageLockLost instead
  // of silently succeeding, and the message redelivers (issue #52).
  const llQueue = `smoke-locklost-${stamp}`;
  await atomPut(llQueue,
    '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">' +
    "<LockDuration>PT5S</LockDuration></QueueDescription>");
  const llSender = client.createSender(llQueue);
  await llSender.sendMessages({ body: "expire me", messageId: `ll-${stamp}` });
  // The JS receiver auto-renews message locks for up to 5 minutes by default, which
  // would keep the lock alive through the sleep - disable it so expiry actually happens.
  const llReceiver = client.createReceiver(llQueue, { maxAutoLockRenewalDurationInMs: 0 });
  const [llMsg] = await llReceiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  let llOk = false;
  let llDetail = "no message";
  if (llMsg) {
    await new Promise((resolve) => setTimeout(resolve, 7000));
    try {
      await llReceiver.completeMessage(llMsg);
      llDetail = "complete unexpectedly succeeded";
    } catch (e) {
      llOk = e?.code === "MessageLockLost";
      llDetail = llOk ? "" : `${e?.code ?? e?.name}: ${e?.message}`;
    }
    const [llRedelivered] = await llReceiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
    if (llRedelivered) await llReceiver.completeMessage(llRedelivered);
    if (llOk && !llRedelivered) {
      llOk = false;
      llDetail = "no redelivery";
    }
  }
  check("lock lost", llOk, llDetail);
  await llSender.close();
  await llReceiver.close();
  await fetch(`${httpBase}/${llQueue}?api-version=2021-05`, { method: "DELETE" });

  // 25. topic schedule - scheduleMessages against a TOPIC sender (issue #53): the broker
  // holds the publish at the topic and fans it out at the due time; a cancelled schedule
  // never fans out.
  const schedTopic = `smoke-sched-topic-${stamp}`;
  await atomPut(schedTopic,
    '<TopicDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  await atomPut(`${schedTopic}/subscriptions/s1`,
    '<SubscriptionDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  const schedSender = client.createSender(schedTopic);
  const [dueSeq] = await schedSender.scheduleMessages(
    { body: "due soon", messageId: `ts-${stamp}` }, new Date(Date.now() + 2000));
  const [cancelSeq] = await schedSender.scheduleMessages(
    { body: "never", messageId: `ts-never-${stamp}` }, new Date(Date.now() + 300_000));
  await schedSender.cancelScheduledMessages([cancelSeq]);
  await schedSender.close();
  const schedReceiver = client.createReceiver(schedTopic, "s1");
  const [dueMsg] = await schedReceiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  if (dueMsg) await schedReceiver.completeMessage(dueMsg);
  const [extraSched] = await schedReceiver.receiveMessages(1, { maxWaitTimeInMs: 2000 });
  if (extraSched) await schedReceiver.completeMessage(extraSched);
  await schedReceiver.close();
  const schedOk = !!dueSeq && !!dueMsg && dueMsg.body === "due soon" && !extraSched;
  check("topic schedule", schedOk,
    schedOk ? "" : !dueMsg ? "scheduled message never arrived" : "cancelled message leaked");
  await fetch(`${httpBase}/${schedTopic}?api-version=2021-05`, { method: "DELETE" });

  // 26. correlation filter - a correlation rule with a numeric application property
  // matches across property-name casing and AMQP numeric width (issue #56): the rule
  // value is a long while rhea encodes plain JS numbers as uints.
  const corrTopic = `smoke-corr-${stamp}`;
  await atomPut(corrTopic,
    '<TopicDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  await atomPut(`${corrTopic}/subscriptions/cf`,
    '<SubscriptionDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  await fetch(`${httpBase}/${corrTopic}/subscriptions/cf/rules/$Default?api-version=2021-05`, { method: "DELETE" });
  const corrRuleResp = await atomPut(`${corrTopic}/subscriptions/cf/rules/prio`,
    '<RuleDescription xmlns:i="http://www.w3.org/2001/XMLSchema-instance" xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">' +
    '<Filter i:type="CorrelationFilter"><Properties><KeyValueOfstringanyType><Key>Priority</Key>' +
    '<Value xmlns:d6p1="http://www.w3.org/2001/XMLSchema" i:type="d6p1:long">5</Value>' +
    '</KeyValueOfstringanyType></Properties></Filter></RuleDescription>');
  const corrSender = client.createSender(corrTopic);
  await corrSender.sendMessages({ body: "corr-match", messageId: `corr-match-${stamp}`, applicationProperties: { priority: 5 } });
  await corrSender.sendMessages({ body: "corr-miss", messageId: `corr-miss-${stamp}`, applicationProperties: { priority: 7 } });
  await corrSender.close();
  const corrReceiver = client.createReceiver(corrTopic, "cf");
  const corrGot = await corrReceiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  if (corrGot.length === 1) await corrReceiver.completeMessage(corrGot[0]);
  const corrExtra = await corrReceiver.receiveMessages(1, { maxWaitTimeInMs: 2_000 });
  if (corrExtra.length === 1) await corrReceiver.completeMessage(corrExtra[0]);
  await corrReceiver.close();
  const corrOk =
    corrRuleResp.status === 201 &&
    corrGot.length === 1 &&
    corrGot[0].messageId === `corr-match-${stamp}` &&
    corrExtra.length === 0;
  check(
    "correlation filter",
    corrOk,
    corrOk ? "" : `rule ${corrRuleResp.status}, got ${corrGot.length} msg(s), extra ${corrExtra.length}`,
  );
  await fetch(`${httpBase}/${corrTopic}?api-version=2021-05`, { method: "DELETE" });
  // 27. system props - broker-stamped system properties (issue #55): a scheduled message
  // peeks as "scheduled"; the delivery carries state "active", the original scheduled
  // enqueue time, the round-tripped partitionKey, and enqueuedSequenceNumber; deferred
  // retrieval reports state "deferred".
  const spQueue = `smoke-sysprops-${stamp}`;
  await atomPut(spQueue,
    '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  const spSender = client.createSender(spQueue);
  const spWhen = new Date(Date.now() + 2000);
  const [spSeq] = await spSender.scheduleMessages(
    { body: "sys props", messageId: `sp-${stamp}`, partitionKey: `pk-${stamp}` }, spWhen);
  const spReceiver = client.createReceiver(spQueue);
  const spPeeked = (await spReceiver.peekMessages(10, { fromSequenceNumber: Long.fromNumber(1) }))
    .find((m) => m.messageId === `sp-${stamp}`);
  const [spReceived] = await spReceiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  let spOk = false;
  let spDetail = "scheduled message never arrived";
  if (spReceived) {
    await spReceiver.deferMessage(spReceived);
    const [spDeferred] = await spReceiver.receiveDeferredMessages([spReceived.sequenceNumber]);
    if (spDeferred) await spReceiver.completeMessage(spDeferred);
    spOk =
      spPeeked?.state === "scheduled" &&
      spReceived.state === "active" &&
      spReceived.partitionKey === `pk-${stamp}` &&
      Long.fromValue(spReceived.enqueuedSequenceNumber ?? 0).equals(spSeq) &&
      Math.abs(spReceived.scheduledEnqueueTimeUtc.getTime() - spWhen.getTime()) < 1000 &&
      spDeferred?.state === "deferred";
    spDetail = spOk ? "" :
      `peek=${spPeeked?.state ?? "miss"} state=${spReceived.state} pk=${spReceived.partitionKey ?? "<null>"}` +
      ` eseq=${spReceived.enqueuedSequenceNumber}/${spSeq} sched=${spReceived.scheduledEnqueueTimeUtc?.toISOString()}` +
      ` deferred=${spDeferred?.state ?? "miss"}`;
  }
  check("system props", spOk, spDetail);
  await spSender.close();
  await spReceiver.close();
  await fetch(`${httpBase}/${spQueue}?api-version=2021-05`, { method: "DELETE" });

  // 28. batch receive - one receiveMessages call returns a multi-message batch, a short
  // queue yields a partial batch, and an empty queue honors maxWaitTimeInMs.
  const brQueue = `smoke-batch-${stamp}`;
  await atomPut(brQueue,
    '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  const brSender = client.createSender(brQueue);
  await brSender.sendMessages([0, 1, 2].map((i) => ({
    body: `batch-${i}`,
    messageId: `br-${i}-${stamp}`,
  })));
  await brSender.close();
  const brReceiver = client.createReceiver(brQueue);
  const brBatch = await brReceiver.receiveMessages(5, { maxWaitTimeInMs: 10_000 });
  for (const brMsg of brBatch) await brReceiver.completeMessage(brMsg);
  const brEmpty = await brReceiver.receiveMessages(5, { maxWaitTimeInMs: 2_000 });
  await brReceiver.close();
  const brOk =
    brBatch.length === 3 &&
    brBatch.every((m, i) => m.messageId === `br-${i}-${stamp}`) &&
    brEmpty.length === 0;
  check("batch receive", brOk, brOk ? "" : `got ${brBatch.length} then ${brEmpty.length}`);
  await fetch(`${httpBase}/${brQueue}?api-version=2021-05`, { method: "DELETE" });

  // 29. hierarchical names - '/' inside queue and topic names, the MassTransit topology:
  // a namespaced topic whose subscription auto-forwards into a namespaced queue.
  const hnTopic = `smoke-hier-${stamp}/Contracts.OrderSubmitted`;
  const hnQueue = `smoke-hier-${stamp}/order-service`;
  await atomPut(hnQueue,
    '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  await atomPut(hnTopic,
    '<TopicDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  await atomPut(`${hnTopic}/subscriptions/order-service`,
    '<SubscriptionDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">' +
    `<ForwardTo>${hnQueue}</ForwardTo></SubscriptionDescription>`);
  const hnSender = client.createSender(hnTopic);
  await hnSender.sendMessages({ body: "nested", messageId: `hn-${stamp}` });
  await hnSender.close();
  const hnReceiver = client.createReceiver(hnQueue);
  const [hnMsg] = await hnReceiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  if (hnMsg) await hnReceiver.completeMessage(hnMsg);
  await hnReceiver.close();
  const hnOk = hnMsg?.messageId === `hn-${stamp}` && hnMsg.body === "nested";
  check("hierarchical names", hnOk, hnOk ? "" : "no message");
  await fetch(`${httpBase}/${hnTopic}?api-version=2021-05`, { method: "DELETE" });
  await fetch(`${httpBase}/${hnQueue}?api-version=2021-05`, { method: "DELETE" });

  // 30. topic runtime props - topic-level runtime info aggregates across the topic's
  // subscriptions instead of reporting zeros (issue #60): one message fanned out to two
  // subscriptions and dead-lettered on one, plus one scheduled publish held at the topic.
  // The JS admin client cannot target a plaintext emulator (see steps 9-12), so the ATOM
  // XML the SDK would parse is asserted directly.
  const rtTopic = `smoke-runtime-${stamp}`;
  await atomPut(rtTopic,
    '<TopicDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  await atomPut(`${rtTopic}/subscriptions/s1`,
    '<SubscriptionDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  await atomPut(`${rtTopic}/subscriptions/s2`,
    '<SubscriptionDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  const rtSender = client.createSender(rtTopic);
  await rtSender.sendMessages({ body: "counted", messageId: `rt-${stamp}` });
  await rtSender.scheduleMessages({ body: "held" }, new Date(Date.now() + 3_600_000));
  await rtSender.close();
  const rtReceiver = client.createReceiver(rtTopic, "s1");
  const [rtMsg] = await rtReceiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  if (rtMsg) await rtReceiver.deadLetterMessage(rtMsg, { deadLetterReason: "smoke-runtime" });
  await rtReceiver.close();
  const rtResp = await fetch(`${httpBase}/${rtTopic}?api-version=2021-05`);
  const rtBody = await rtResp.text();
  const rtSize = Number(rtBody.match(/<SizeInBytes>(\d+)<\/SizeInBytes>/)?.[1] ?? "0");
  const rtOk =
    Boolean(rtMsg) &&
    rtResp.status === 200 &&
    rtBody.includes("<SubscriptionCount>2</SubscriptionCount>") &&
    rtBody.includes(":ActiveMessageCount>1<") &&
    rtBody.includes(":DeadLetterMessageCount>1<") &&
    rtBody.includes(":ScheduledMessageCount>1<") &&
    rtSize > 0;
  check("topic runtime props", rtOk, rtOk ? "" : `status ${rtResp.status} size ${rtSize}`);
  await fetch(`${httpBase}/${rtTopic}?api-version=2021-05`, { method: "DELETE" });

  // 32. many links - one client holds more than 255 links at once (issue #93): the
  // broker used to cap a connection at 255 and fail every further attach with
  // QuotaExceeded. 260 idle receivers attach on one queue, then a send and a receive on
  // a separate probe queue (links 261 and 262) prove the connection still works. The
  // probe gets its own queue because some SDKs leave credit outstanding on a timed-out
  // receive, so a message on the crowded queue could land on any of the 260.
  const mlQueue = `smoke-links-${stamp}`;
  const mlProbe = `smoke-links-${stamp}-probe`;
  const mlQueueXml = '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>';
  await atomPut(mlQueue, mlQueueXml);
  await atomPut(mlProbe, mlQueueXml);
  const mlReceivers = Array.from({ length: 260 }, () => client.createReceiver(mlQueue));
  let mlAttachError = "";
  await Promise.all(mlReceivers.map((r) =>
    r.receiveMessages(1, { maxWaitTimeInMs: 1_000 }).catch((e) => { mlAttachError ||= e?.code ?? String(e); })));
  const mlSender = client.createSender(mlProbe);
  await mlSender.sendMessages({ body: "fits", messageId: `ml-${stamp}` });
  await mlSender.close();
  const mlReceiver = client.createReceiver(mlProbe);
  const [mlMsg] = await mlReceiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  if (mlMsg) await mlReceiver.completeMessage(mlMsg);
  await mlReceiver.close();
  await Promise.all(mlReceivers.map((r) => r.close()));
  const mlOk = !mlAttachError && mlMsg?.messageId === `ml-${stamp}`;
  check("many links", mlOk, mlOk ? "" : mlAttachError || "no message");
  await fetch(`${httpBase}/${mlQueue}?api-version=2021-05`, { method: "DELETE" });
  await fetch(`${httpBase}/${mlProbe}?api-version=2021-05`, { method: "DELETE" });

  // 33. idle receiver - a receiver that took one message out of a larger batch and then
  // sits idle still holds link credit. When the unsettled message's lock expires the
  // broker hands it back to that link, and a client with no receive pending settles it
  // as released. Released must not count as a delivery attempt (issue #99): the next
  // receive gets the message with its delivery count up by one (the lock expiry) and
  // nothing is dead-lettered.
  const irQueue = `smoke-idle-${stamp}`;
  await atomPut(irQueue,
    '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">' +
    "<LockDuration>PT5S</LockDuration><MaxDeliveryCount>3</MaxDeliveryCount></QueueDescription>");
  const irSender = client.createSender(irQueue);
  await irSender.sendMessages({ body: "wait for me", messageId: `ir-${stamp}` });
  await irSender.close();
  // Auto lock renewal would keep the lock alive through the sleep - disable it.
  const irReceiver = client.createReceiver(irQueue, { maxAutoLockRenewalDurationInMs: 0 });
  const irFirst = await irReceiver.receiveMessages(10, { maxWaitTimeInMs: 5_000 });
  await new Promise((resolve) => setTimeout(resolve, 7000));
  const irAgain = await irReceiver.receiveMessages(10, { maxWaitTimeInMs: 10_000 });
  for (const m of irAgain) await irReceiver.completeMessage(m);
  await irReceiver.close();
  const irDlq = client.createReceiver(irQueue, { subQueueType: "deadLetter" });
  const irDead = await irDlq.peekMessages(10);
  await irDlq.close();
  const irOk =
    irFirst.length === 1 &&
    irAgain.length === 1 &&
    irAgain[0].messageId === `ir-${stamp}` &&
    irAgain[0].deliveryCount === irFirst[0].deliveryCount + 1 &&
    irDead.length === 0;
  check("idle receiver", irOk,
    irOk ? "" : irDead.length > 0 ? "dead-lettered" : irAgain.length === 0 ? "no redelivery" : "delivery count");
  await fetch(`${httpBase}/${irQueue}?api-version=2021-05`, { method: "DELETE" });

  // 34. long session handler
  const lsQueue = `smoke-long-session-${stamp}`;
  await atomPut(lsQueue,
    '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">' +
    "<LockDuration>PT5S</LockDuration><RequiresSession>true</RequiresSession></QueueDescription>");
  const lsSender = client.createSender(lsQueue);
  await lsSender.sendMessages({ body: "slow work", messageId: `ls-${stamp}`, sessionId: "ls" });
  await lsSender.close();
  const lsSession = await client.acceptSession(lsQueue, "ls", { maxAutoLockRenewalDurationInMs: 0 });
  const [lsMsg] = await lsSession.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  for (let i = 0; i < 2; i++) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await lsSession.renewSessionLock();
  }
  await lsSession.completeMessage(lsMsg);
  const lsLeft = await lsSession.peekMessages(10);
  await lsSession.close();
  const lsOk = lsMsg.messageId === `ls-${stamp}` && lsMsg.lockedUntilUtc?.getUTCFullYear() === 9999 && lsLeft.length === 0;
  check("long session handler", lsOk,
    lsOk ? "" : lsLeft.length > 0 ? "message still there" : `locked until ${lsMsg.lockedUntilUtc}`);
  await fetch(`${httpBase}/${lsQueue}?api-version=2021-05`, { method: "DELETE" });

  // 35. like wildcards
  const lwTopic = `smoke-like-${stamp}`;
  await atomPut(lwTopic,
    '<TopicDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  await atomPut(`${lwTopic}/subscriptions/like`,
    '<SubscriptionDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>');
  await fetch(`${httpBase}/${lwTopic}/subscriptions/like/rules/$Default?api-version=2021-05`, { method: "DELETE" });
  await atomPut(`${lwTopic}/subscriptions/like/rules/wild`,
    '<RuleDescription xmlns:i="http://www.w3.org/2001/XMLSchema-instance" xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">' +
    `<Filter i:type="SqlFilter"><SqlExpression>code LIKE '%a%a%a%a%a%a%a%a%a%a%b'</SqlExpression></Filter></RuleDescription>`);
  const lwSender = client.createSender(lwTopic);
  await lwSender.sendMessages({ body: "miss", messageId: `lw-miss-${stamp}`, applicationProperties: { code: "a".repeat(200) } });
  await lwSender.sendMessages({ body: "match", messageId: `lw-match-${stamp}`, applicationProperties: { code: "a".repeat(200) + "b" } });
  await lwSender.close();
  const lwReceiver = client.createReceiver(lwTopic, "like");
  const lwMsgs = await lwReceiver.receiveMessages(1, { maxWaitTimeInMs: 10_000 });
  for (const m of lwMsgs) await lwReceiver.completeMessage(m);
  await lwReceiver.close();
  const lwOk = lwMsgs.length === 1 && lwMsgs[0].messageId === `lw-match-${stamp}`;
  check("like wildcards", lwOk, lwOk ? "" : lwMsgs.length === 0 ? "no message" : lwMsgs[0].messageId);
  await fetch(`${httpBase}/${lwTopic}?api-version=2021-05`, { method: "DELETE" });
};

const timeout = new Promise((_, rej) =>
  setTimeout(() => rej(new Error("smoke test timed out after 90s")), 90_000));

try {
  await Promise.race([run(), timeout]);
} catch (e) {
  check("EXCEPTION", false, e?.message ?? String(e));
}
await client.close().catch(() => {});

console.log(results.join("\n"));
const failed = results.some((r) => r.startsWith("FAIL"));
console.log(failed ? "NODE SMOKE: FAILED" : "NODE SMOKE: ALL PASS");
process.exit(failed ? 1 : 0);
