package io.openservicebus.smoke;

import com.azure.core.amqp.AmqpRetryOptions;
import com.azure.messaging.servicebus.ServiceBusClientBuilder;
import com.azure.messaging.servicebus.ServiceBusMessage;
import com.azure.messaging.servicebus.ServiceBusReceivedMessage;
import com.azure.messaging.servicebus.ServiceBusReceiverClient;
import com.azure.messaging.servicebus.ServiceBusSenderClient;
import com.azure.messaging.servicebus.ServiceBusException;
import com.azure.messaging.servicebus.ServiceBusFailureReason;
import com.azure.messaging.servicebus.ServiceBusSessionReceiverClient;
import com.azure.messaging.servicebus.ServiceBusTransactionContext;
import com.azure.messaging.servicebus.models.AbandonOptions;
import com.azure.messaging.servicebus.models.CompleteOptions;
import com.azure.messaging.servicebus.models.DeadLetterOptions;
import com.azure.messaging.servicebus.models.ServiceBusMessageState;
import com.azure.messaging.servicebus.models.SubQueue;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Java SDK smoke test against OpenServiceBus (proton-j AMQP stack).
 *
 * Canonical smoke sequence - identical across the dotnet/node/java/python smokes:
 *   send -> peek -> receive -> complete -> schedule -> cancelSchedule -> session receive
 *   -> topic session receive -> admin create/get/roundtrip/size limit/status gate/delete detach/delete (ATOM management API)
 *   -> purge (JSON management API) -> transfer dlq -> sql filter -> dlq resend
 *   -> queue dedup -> topic dedup -> batch dedup -> abandon props -> lock lost
 *   -> topic schedule -> correlation filter -> system props -> batch receive -> hierarchical names
 *   -> topic runtime props -> cross-entity txn -> many links -> idle receiver
 *   -> long session handler -> like wildcards
 * against the entities in ../config.json. Override the broker via SMOKE_CONNECTION.
 * Regression guard for GitHub issue #1 (proton-j sends ulong message-ids).
 *
 * Exit code 0 = all pass; 1 = at least one failure.
 */
public final class Smoke {

    private Smoke() { }

    public static void main(String[] args) {
        String conn = System.getenv().getOrDefault("SMOKE_CONNECTION",
            "Endpoint=sb://localhost:5672;SharedAccessKeyName=RootManageSharedAccessKey;"
                + "SharedAccessKey=SAS_KEY_VALUE;UseDevelopmentEmulator=true");

        // Fail fast: the SDK's default operation timeout is ~4 minutes PER operation,
        // which turns any broker regression into a 15+ minute hang.
        AmqpRetryOptions retry = new AmqpRetryOptions()
            .setTryTimeout(Duration.ofSeconds(15))
            .setMaxRetries(1);

        List<String> results = new ArrayList<>();
        String stamp = Long.toString(System.currentTimeMillis(), 36);
        String messageId = "java-" + stamp;

        try (ServiceBusSenderClient sender = new ServiceBusClientBuilder()
                .connectionString(conn).retryOptions(retry)
                .sender().queueName("smoke-queue").buildClient()) {

            // 1. send - exercises $cbs put-token.
            ServiceBusMessage message = new ServiceBusMessage("hello from java");
            message.setMessageId(messageId);
            sender.sendMessage(message);
            results.add("PASS send");

            try (ServiceBusReceiverClient receiver = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().queueName("smoke-queue").disableAutoComplete().buildClient()) {

                // 2. peek - $management request/response.
                ServiceBusReceivedMessage peeked = receiver.peekMessage();
                results.add(peeked != null && messageId.equals(peeked.getMessageId())
                    ? "PASS peek"
                    : "FAIL peek: got " + (peeked == null ? "null" : peeked.getMessageId()));

                // 3. receive + 4. complete.
                boolean received = false;
                for (ServiceBusReceivedMessage m : receiver.receiveMessages(1, Duration.ofSeconds(10))) {
                    received = "hello from java".equals(m.getBody().toString());
                    receiver.complete(m);
                }
                results.add(received ? "PASS receive" : "FAIL receive: no message within 10s");
                results.add(received ? "PASS complete" : "FAIL complete: nothing to complete");
            }

            // 5. schedule + 6. cancelSchedule - two more $management operations.
            Long sequenceNumber = sender.scheduleMessage(
                new ServiceBusMessage("future"), OffsetDateTime.now().plusMinutes(5));
            results.add("PASS schedule");
            sender.cancelScheduledMessage(sequenceNumber);
            results.add("PASS cancelSchedule");
        } catch (Exception e) {
            results.add("FAIL EXCEPTION " + e);
        }

        // 7. session receive - send into a session, accept it, receive in it.
        String sessionId = "java-session-" + stamp;
        try (ServiceBusSenderClient sessionSender = new ServiceBusClientBuilder()
                .connectionString(conn).retryOptions(retry)
                .sender().queueName("smoke-sessions").buildClient()) {

            ServiceBusMessage sessionMessage = new ServiceBusMessage("session msg");
            sessionMessage.setSessionId(sessionId);
            sessionSender.sendMessage(sessionMessage);

            try (ServiceBusSessionReceiverClient sessionClient = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sessionReceiver().queueName("smoke-sessions").disableAutoComplete().buildClient();
                 ServiceBusReceiverClient session = sessionClient.acceptSession(sessionId)) {

                boolean received = false;
                for (ServiceBusReceivedMessage m : session.receiveMessages(1, Duration.ofSeconds(10))) {
                    received = "session msg".equals(m.getBody().toString());
                    session.complete(m);
                }
                results.add(received ? "PASS session receive" : "FAIL session receive: no message within 10s");
            }
        } catch (Exception e) {
            results.add("FAIL session receive: " + e);
        }

        // 8. topic session receive - publish with a session id, accept the session on a
        // session-enabled SUBSCRIPTION (regression guard for issue #18).
        String topicSessionId = "java-topic-session-" + stamp;
        try (ServiceBusSenderClient topicSender = new ServiceBusClientBuilder()
                .connectionString(conn).retryOptions(retry)
                .sender().topicName("smoke-topic").buildClient()) {

            ServiceBusMessage topicMessage = new ServiceBusMessage("topic session msg");
            topicMessage.setSessionId(topicSessionId);
            topicSender.sendMessage(topicMessage);

            try (ServiceBusSessionReceiverClient topicSessionClient = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sessionReceiver().topicName("smoke-topic").subscriptionName("smoke-topic-sessions")
                    .disableAutoComplete().buildClient();
                 ServiceBusReceiverClient topicSession = topicSessionClient.acceptSession(topicSessionId)) {

                boolean received = false;
                for (ServiceBusReceivedMessage m : topicSession.receiveMessages(1, Duration.ofSeconds(10))) {
                    received = "topic session msg".equals(m.getBody().toString());
                    topicSession.complete(m);
                }
                results.add(received ? "PASS topic session receive" : "FAIL topic session receive: no message within 10s");
            }
        } catch (Exception e) {
            results.add("FAIL topic session receive: " + e);
        }

        // 9-12. admin entity CRUD over the ATOM management API served on the same port as
        // AMQP. The Java SDK's ServiceBusAdministrationClient cannot target a plaintext
        // emulator yet - verified against 7.17.11: it dials https://host:443 even with an
        // explicit http endpoint() override - so this exercises the exact same protocol
        // with plain HTTP until the SDK catches up.
        try {
            Matcher endpoint = Pattern.compile("Endpoint=sb://([^;/]+)", Pattern.CASE_INSENSITIVE).matcher(conn);
            if (!endpoint.find()) {
                throw new IllegalStateException("no sb:// endpoint in connection string");
            }
            String base = "http://" + endpoint.group(1);
            String adminQueue = "smoke-admin-java-" + stamp;
            String queueXml =
                "<entry xmlns=\"http://www.w3.org/2005/Atom\"><content type=\"application/xml\">"
                + "<QueueDescription xmlns=\"http://schemas.microsoft.com/netservices/2010/10/servicebus/connect\">"
                + "<MaxDeliveryCount>7</MaxDeliveryCount><AutoDeleteOnIdle>PT10M</AutoDeleteOnIdle><MaxSizeInMegabytes>2048</MaxSizeInMegabytes></QueueDescription></content></entry>";
            HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
            URI queueUri = URI.create(base + "/" + adminQueue + "?api-version=2021-05");

            HttpResponse<String> put = http.send(
                HttpRequest.newBuilder(queueUri)
                    .header("Content-Type", "application/atom+xml")
                    .PUT(HttpRequest.BodyPublishers.ofString(queueXml)).build(),
                HttpResponse.BodyHandlers.ofString());
            results.add(put.statusCode() == 201
                ? "PASS admin create queue"
                : "FAIL admin create queue: status " + put.statusCode());

            HttpResponse<String> got = http.send(
                HttpRequest.newBuilder(queueUri).GET().build(), HttpResponse.BodyHandlers.ofString());
            results.add(got.statusCode() == 200 && got.body().contains("<MaxDeliveryCount>7</MaxDeliveryCount>") && got.body().contains("<AutoDeleteOnIdle>PT10M</AutoDeleteOnIdle>") && got.body().contains("<MaxSizeInMegabytes>2048</MaxSizeInMegabytes>")
                ? "PASS admin get queue"
                : "FAIL admin get queue: status " + got.statusCode());

            // The admin-created queue must be immediately usable on the data plane.
            boolean roundTripped = false;
            try (ServiceBusSenderClient adminSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().queueName(adminQueue).buildClient();
                 ServiceBusReceiverClient adminReceiver = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().queueName(adminQueue).disableAutoComplete().buildClient()) {
                adminSender.sendMessage(new ServiceBusMessage("admin roundtrip"));
                for (ServiceBusReceivedMessage m : adminReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                    roundTripped = "admin roundtrip".equals(m.getBody().toString());
                    adminReceiver.complete(m);
                }
            }
            results.add(roundTripped ? "PASS admin roundtrip" : "FAIL admin roundtrip: no message within 10s");

            // 13. admin size limit - a 300 KB message must be rejected against the default
            // 256 KB limit the sender link advertises (issue #24).
            boolean oversizeBlocked = false;
            try (ServiceBusSenderClient oversizeSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().queueName(adminQueue).buildClient()) {
                oversizeSender.sendMessage(new ServiceBusMessage(new byte[300 * 1024]));
            } catch (Exception e) {
                oversizeBlocked = true;
            }
            results.add(oversizeBlocked ? "PASS admin size limit" : "FAIL admin size limit: 300 KB send succeeded");

            // 14. admin status gate - SendDisabled rejects sends, Active restores them (issue #22).
            String statusXmlTemplate =
                "<entry xmlns=\"http://www.w3.org/2005/Atom\"><content type=\"application/xml\">"
                + "<QueueDescription xmlns=\"http://schemas.microsoft.com/netservices/2010/10/servicebus/connect\">"
                + "<MaxDeliveryCount>7</MaxDeliveryCount><Status>%s</Status></QueueDescription></content></entry>";
            http.send(
                HttpRequest.newBuilder(queueUri)
                    .header("Content-Type", "application/atom+xml").header("If-Match", "*")
                    .PUT(HttpRequest.BodyPublishers.ofString(String.format(statusXmlTemplate, "SendDisabled"))).build(),
                HttpResponse.BodyHandlers.ofString());
            boolean blocked = false;
            try (ServiceBusSenderClient blockedSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().queueName(adminQueue).buildClient()) {
                blockedSender.sendMessage(new ServiceBusMessage("must not land"));
            } catch (Exception e) {
                blocked = true;
            }
            http.send(
                HttpRequest.newBuilder(queueUri)
                    .header("Content-Type", "application/atom+xml").header("If-Match", "*")
                    .PUT(HttpRequest.BodyPublishers.ofString(String.format(statusXmlTemplate, "Active"))).build(),
                HttpResponse.BodyHandlers.ofString());
            try (ServiceBusSenderClient reopenedSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().queueName(adminQueue).buildClient()) {
                reopenedSender.sendMessage(new ServiceBusMessage("flowing again"));
            }
            results.add(blocked ? "PASS admin status gate" : "FAIL admin status gate: send on SendDisabled queue succeeded");

            // 15. admin delete detach - deleting the queue while a receiver is live must
            // not stall that receiver's close on a drain timeout (issue #36). The delete
            // fires from a helper thread while the main thread waits in receiveMessages;
            // the sync Java client sits out its own maxWaitTime after the detach, so the
            // prompt-close assertion is on close() itself.
            long closeElapsedMs = -1;
            final int[] deleteStatus = {0};
            ServiceBusReceiverClient doomedReceiver = new ServiceBusClientBuilder()
                .connectionString(conn).retryOptions(retry)
                .receiver().queueName(adminQueue).disableAutoComplete().buildClient();
            try {
                for (ServiceBusReceivedMessage m : doomedReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                    doomedReceiver.complete(m);
                }
                Thread deleter = new Thread(() -> {
                    try {
                        Thread.sleep(500);
                        deleteStatus[0] = http.send(
                            HttpRequest.newBuilder(queueUri).DELETE().build(),
                            HttpResponse.BodyHandlers.ofString()).statusCode();
                    } catch (Exception ignored) {
                    }
                });
                deleter.start();
                try {
                    for (ServiceBusReceivedMessage m : doomedReceiver.receiveMessages(1, Duration.ofSeconds(5))) {
                        // deleted entity - nothing is expected here
                    }
                } catch (Exception ignored) {
                }
                deleter.join();
                long started = System.nanoTime();
                doomedReceiver.close();
                closeElapsedMs = (System.nanoTime() - started) / 1_000_000;
            } catch (Exception e) {
                results.add("FAIL admin delete detach: " + e);
            } finally {
                try {
                    doomedReceiver.close();
                } catch (Exception ignored) {
                }
            }
            if (closeElapsedMs >= 0) {
                results.add(closeElapsedMs < 10_000
                    ? "PASS admin delete detach"
                    : "FAIL admin delete detach: close took " + closeElapsedMs + "ms");
            }

            HttpResponse<String> gone = http.send(
                HttpRequest.newBuilder(queueUri).GET().build(), HttpResponse.BodyHandlers.ofString());
            results.add(deleteStatus[0] == 200 && gone.statusCode() == 404
                ? "PASS admin delete queue"
                : "FAIL admin delete queue: delete " + deleteStatus[0] + ", get-after " + gone.statusCode());

            // 16. purge - the emulator-native message purge on the JSON management API
            // (issue #36): every message goes, the queue itself stays.
            String mgmtBase = System.getenv().getOrDefault("SMOKE_MANAGEMENT", "http://localhost:5300");
            String purgeQueue = "smoke-purge-java-" + stamp;
            String emptyQueueXml =
                "<entry xmlns=\"http://www.w3.org/2005/Atom\"><content type=\"application/xml\">"
                + "<QueueDescription xmlns=\"http://schemas.microsoft.com/netservices/2010/10/servicebus/connect\"/></content></entry>";
            URI purgeQueueUri = URI.create(base + "/" + purgeQueue + "?api-version=2021-05");
            http.send(
                HttpRequest.newBuilder(purgeQueueUri)
                    .header("Content-Type", "application/atom+xml")
                    .PUT(HttpRequest.BodyPublishers.ofString(emptyQueueXml)).build(),
                HttpResponse.BodyHandlers.ofString());
            try (ServiceBusSenderClient purgeSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().queueName(purgeQueue).buildClient()) {
                purgeSender.sendMessage(new ServiceBusMessage("one"));
                purgeSender.sendMessage(new ServiceBusMessage("two"));
            }
            int crossSiteStatus = http.send(
                HttpRequest.newBuilder(URI.create(mgmtBase + "/queues/" + purgeQueue + "/messages"))
                    .header("Origin", "https://other-site.example").DELETE().build(),
                HttpResponse.BodyHandlers.ofString()).statusCode();
            HttpResponse<String> purgeResp = http.send(
                HttpRequest.newBuilder(URI.create(mgmtBase + "/queues/" + purgeQueue + "/messages"))
                    .DELETE().build(),
                HttpResponse.BodyHandlers.ofString());
            boolean afterPurgeEmpty = true;
            try (ServiceBusReceiverClient purgeReceiver = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().queueName(purgeQueue).disableAutoComplete().buildClient()) {
                for (ServiceBusReceivedMessage m : purgeReceiver.receiveMessages(1, Duration.ofSeconds(2))) {
                    afterPurgeEmpty = false;
                }
            }
            results.add(crossSiteStatus == 403
                ? "PASS admin purge cross-site"
                : "FAIL admin purge cross-site: status " + crossSiteStatus);
            results.add(purgeResp.statusCode() == 200
                    && purgeResp.body().replace(" ", "").contains("\"purged\":2")
                    && afterPurgeEmpty
                ? "PASS admin purge"
                : "FAIL admin purge: status " + purgeResp.statusCode() + ", body " + purgeResp.body());
            http.send(
                HttpRequest.newBuilder(purgeQueueUri).DELETE().build(), HttpResponse.BodyHandlers.ofString());

            // 17. transfer dlq - a send whose auto-forward target was deleted lands in the
            // source queue's $Transfer/$DeadLetterQueue with a descriptive reason (issue #25).
            String fwdTarget = "smoke-fwd-target-" + stamp;
            String fwdSource = "smoke-fwd-" + stamp;
            URI fwdTargetUri = URI.create(base + "/" + fwdTarget + "?api-version=2021-05");
            URI fwdSourceUri = URI.create(base + "/" + fwdSource + "?api-version=2021-05");
            http.send(
                HttpRequest.newBuilder(fwdTargetUri)
                    .header("Content-Type", "application/atom+xml")
                    .PUT(HttpRequest.BodyPublishers.ofString(emptyQueueXml)).build(),
                HttpResponse.BodyHandlers.ofString());
            String fwdXml =
                "<entry xmlns=\"http://www.w3.org/2005/Atom\"><content type=\"application/xml\">"
                + "<QueueDescription xmlns=\"http://schemas.microsoft.com/netservices/2010/10/servicebus/connect\">"
                + "<ForwardTo>" + fwdTarget + "</ForwardTo></QueueDescription></content></entry>";
            http.send(
                HttpRequest.newBuilder(fwdSourceUri)
                    .header("Content-Type", "application/atom+xml")
                    .PUT(HttpRequest.BodyPublishers.ofString(fwdXml)).build(),
                HttpResponse.BodyHandlers.ofString());
            http.send(
                HttpRequest.newBuilder(fwdTargetUri).DELETE().build(), HttpResponse.BodyHandlers.ofString());
            try (ServiceBusSenderClient fwdSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().queueName(fwdSource).buildClient()) {
                fwdSender.sendMessage(new ServiceBusMessage("undeliverable"));
            }
            String movedReason = null;
            try (ServiceBusReceiverClient transferReceiver = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().queueName(fwdSource).subQueue(SubQueue.TRANSFER_DEAD_LETTER_QUEUE)
                    .disableAutoComplete().buildClient()) {
                for (ServiceBusReceivedMessage m : transferReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                    movedReason = m.getDeadLetterReason();
                    transferReceiver.complete(m);
                }
            }
            results.add("MessagingEntityNotFound".equals(movedReason)
                ? "PASS transfer dlq"
                : "FAIL transfer dlq: reason " + movedReason);
            http.send(
                HttpRequest.newBuilder(fwdSourceUri).DELETE().build(), HttpResponse.BodyHandlers.ofString());

            // 18. sql filter - an arithmetic SQL rule routes only matching messages (issue #26).
            String filterTopic = "smoke-filter-" + stamp;
            String sbNs = "http://schemas.microsoft.com/netservices/2010/10/servicebus/connect";
            java.util.function.BiFunction<String, String, HttpRequest> atomPut = (path, descriptionXml) ->
                HttpRequest.newBuilder(URI.create(base + "/" + path + "?api-version=2021-05"))
                    .header("Content-Type", "application/atom+xml")
                    .PUT(HttpRequest.BodyPublishers.ofString(
                        "<entry xmlns=\"http://www.w3.org/2005/Atom\"><content type=\"application/xml\">"
                        + descriptionXml + "</content></entry>"))
                    .build();
            http.send(atomPut.apply(filterTopic,
                "<TopicDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            http.send(atomPut.apply(filterTopic + "/subscriptions/flt",
                "<SubscriptionDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + filterTopic + "/subscriptions/flt/rules/$Default?api-version=2021-05"))
                    .DELETE().build(),
                HttpResponse.BodyHandlers.ofString());
            HttpResponse<String> ruleResp = http.send(atomPut.apply(filterTopic + "/subscriptions/flt/rules/high",
                "<RuleDescription xmlns:i=\"http://www.w3.org/2001/XMLSchema-instance\" xmlns=\"" + sbNs + "\">"
                + "<Filter i:type=\"SqlFilter\"><SqlExpression>priority + 1 &gt;= @threshold</SqlExpression>"
                + "<Parameters><KeyValueOfstringanyType><Key>@threshold</Key>"
                + "<Value xmlns:d6p1=\"http://www.w3.org/2001/XMLSchema\" i:type=\"d6p1:int\">5</Value>"
                + "</KeyValueOfstringanyType></Parameters></Filter></RuleDescription>"),
                HttpResponse.BodyHandlers.ofString());
            try (ServiceBusSenderClient filterSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().topicName(filterTopic).buildClient()) {
                ServiceBusMessage match = new ServiceBusMessage("match");
                match.setMessageId("flt-match-" + stamp);
                match.getApplicationProperties().put("priority", 4);
                filterSender.sendMessage(match);
                ServiceBusMessage miss = new ServiceBusMessage("miss");
                miss.setMessageId("flt-miss-" + stamp);
                miss.getApplicationProperties().put("priority", 1);
                filterSender.sendMessage(miss);
            }
            String filteredId = null;
            int filteredCount = 0;
            try (ServiceBusReceiverClient filterReceiver = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().topicName(filterTopic).subscriptionName("flt")
                    .disableAutoComplete().buildClient()) {
                for (ServiceBusReceivedMessage m : filterReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                    filteredId = m.getMessageId();
                    filteredCount++;
                    filterReceiver.complete(m);
                }
                for (ServiceBusReceivedMessage m : filterReceiver.receiveMessages(1, Duration.ofSeconds(2))) {
                    filteredCount++;
                    filterReceiver.complete(m);
                }
            }
            results.add(ruleResp.statusCode() == 201 && filteredCount == 1 && ("flt-match-" + stamp).equals(filteredId)
                ? "PASS sql filter"
                : "FAIL sql filter: rule " + ruleResp.statusCode() + ", got " + filteredCount + " msg(s), id " + filteredId);
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + filterTopic + "?api-version=2021-05")).DELETE().build(),
                HttpResponse.BodyHandlers.ofString());

            // 19. dlq resend - the peek-clone-send recipe the Explorer's Resend rides on
            // (issue #28): dead-letter a message, peek it off the DLQ, send a cleaned copy
            // with a fresh id, receive the copy, and verify the DLQ original stays untouched.
            String resendQueue = "smoke-resend-" + stamp;
            URI resendQueueUri = URI.create(base + "/" + resendQueue + "?api-version=2021-05");
            http.send(
                HttpRequest.newBuilder(resendQueueUri)
                    .header("Content-Type", "application/atom+xml")
                    .PUT(HttpRequest.BodyPublishers.ofString(emptyQueueXml)).build(),
                HttpResponse.BodyHandlers.ofString());
            try (ServiceBusSenderClient resendSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().queueName(resendQueue).buildClient();
                 ServiceBusReceiverClient resendReceiver = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().queueName(resendQueue).disableAutoComplete().buildClient();
                 ServiceBusReceiverClient resendDlq = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().queueName(resendQueue).subQueue(SubQueue.DEAD_LETTER_QUEUE)
                    .disableAutoComplete().buildClient()) {
                ServiceBusMessage poison = new ServiceBusMessage("resend me");
                poison.setMessageId("resend-orig-" + stamp);
                poison.getApplicationProperties().put("attempt", 1);
                resendSender.sendMessage(poison);
                for (ServiceBusReceivedMessage m : resendReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                    resendReceiver.deadLetter(m, new DeadLetterOptions().setDeadLetterReason("smoke-poison"));
                }
                ServiceBusReceivedMessage dead = null;
                for (ServiceBusReceivedMessage m : resendDlq.peekMessages(10, 1)) {
                    if (("resend-orig-" + stamp).equals(m.getMessageId())) {
                        dead = m;
                    }
                }
                boolean resendOk = false;
                String resendFail = "original not peekable from the DLQ";
                if (dead != null) {
                    ServiceBusMessage resendCopy = new ServiceBusMessage(dead.getBody());
                    resendCopy.setMessageId("resend-copy-" + stamp);
                    dead.getApplicationProperties().forEach((k, v) -> {
                        if (!"DeadLetterReason".equals(k) && !"DeadLetterErrorDescription".equals(k)
                                && !"Diagnostic-Id".equals(k)) {
                            resendCopy.getApplicationProperties().put(k, v);
                        }
                    });
                    resendSender.sendMessage(resendCopy);
                    ServiceBusReceivedMessage redelivered = null;
                    for (ServiceBusReceivedMessage m : resendReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                        redelivered = m;
                        resendReceiver.complete(m);
                    }
                    boolean stillDead = false;
                    for (ServiceBusReceivedMessage m : resendDlq.peekMessages(10, 1)) {
                        if (("resend-orig-" + stamp).equals(m.getMessageId())) {
                            stillDead = true;
                        }
                    }
                    resendOk = redelivered != null
                        && ("resend-copy-" + stamp).equals(redelivered.getMessageId())
                        && "resend me".equals(redelivered.getBody().toString())
                        && !redelivered.getApplicationProperties().containsKey("DeadLetterReason")
                        && stillDead;
                    resendFail = redelivered == null ? "copy not received"
                        : stillDead ? "copy mismatch" : "DLQ original vanished";
                }
                results.add(resendOk ? "PASS dlq resend" : "FAIL dlq resend: " + resendFail);
            }
            http.send(
                HttpRequest.newBuilder(resendQueueUri).DELETE().build(), HttpResponse.BodyHandlers.ofString());

            // 20. queue dedup - a duplicate-detection queue silently drops a repeated
            // MessageId within the window (issue #29 hardening): three sends, one shared
            // id, two survivors.
            String dedupQueue = "smoke-dedup-" + stamp;
            URI dedupQueueUri = URI.create(base + "/" + dedupQueue + "?api-version=2021-05");
            http.send(atomPut.apply(dedupQueue,
                "<QueueDescription xmlns=\"" + sbNs + "\">"
                + "<RequiresDuplicateDetection>true</RequiresDuplicateDetection>"
                + "<DuplicateDetectionHistoryTimeWindow>PT10M</DuplicateDetectionHistoryTimeWindow>"
                + "</QueueDescription>"), HttpResponse.BodyHandlers.ofString());
            int dedupSeen = 0;
            try (ServiceBusSenderClient dedupSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().queueName(dedupQueue).buildClient();
                 ServiceBusReceiverClient dedupReceiver = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().queueName(dedupQueue).disableAutoComplete().buildClient()) {
                ServiceBusMessage firstSend = new ServiceBusMessage("first");
                firstSend.setMessageId("dupq-" + stamp);
                dedupSender.sendMessage(firstSend);
                ServiceBusMessage retrySend = new ServiceBusMessage("retry");
                retrySend.setMessageId("dupq-" + stamp);
                dedupSender.sendMessage(retrySend);
                ServiceBusMessage uniqueSend = new ServiceBusMessage("unique");
                uniqueSend.setMessageId("dupq-other-" + stamp);
                dedupSender.sendMessage(uniqueSend);
                for (ServiceBusReceivedMessage m : dedupReceiver.receiveMessages(5, Duration.ofSeconds(2))) {
                    dedupReceiver.complete(m);
                    dedupSeen++;
                }
            }
            results.add(dedupSeen == 2
                ? "PASS queue dedup"
                : "FAIL queue dedup: got " + dedupSeen + " message(s)");

            // 21. topic dedup - duplicate detection runs at the TOPIC before fan-out
            // (issue #29): a duplicate publish reaches zero subscriptions; each
            // subscription sees exactly one copy.
            String dedupTopic = "smoke-dedup-topic-" + stamp;
            http.send(atomPut.apply(dedupTopic,
                "<TopicDescription xmlns=\"" + sbNs + "\">"
                + "<RequiresDuplicateDetection>true</RequiresDuplicateDetection></TopicDescription>"),
                HttpResponse.BodyHandlers.ofString());
            http.send(atomPut.apply(dedupTopic + "/subscriptions/s1",
                "<SubscriptionDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            http.send(atomPut.apply(dedupTopic + "/subscriptions/s2",
                "<SubscriptionDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            try (ServiceBusSenderClient topicDedupSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().topicName(dedupTopic).buildClient()) {
                ServiceBusMessage evt = new ServiceBusMessage("evt");
                evt.setMessageId("dupt-" + stamp);
                topicDedupSender.sendMessage(evt);
                ServiceBusMessage evtRetry = new ServiceBusMessage("evt-retry");
                evtRetry.setMessageId("dupt-" + stamp);
                topicDedupSender.sendMessage(evtRetry);
            }
            boolean topicDedupOk = true;
            String topicDedupDetail = "";
            for (String sub : new String[] { "s1", "s2" }) {
                int subSeen = 0;
                try (ServiceBusReceiverClient subReceiver = new ServiceBusClientBuilder()
                        .connectionString(conn).retryOptions(retry)
                        .receiver().topicName(dedupTopic).subscriptionName(sub)
                        .disableAutoComplete().buildClient()) {
                    for (ServiceBusReceivedMessage m : subReceiver.receiveMessages(5, Duration.ofSeconds(2))) {
                        subReceiver.complete(m);
                        subSeen++;
                    }
                }
                if (subSeen != 1) {
                    topicDedupOk = false;
                    topicDedupDetail = "subscription " + sub + " got " + subSeen + " message(s)";
                }
            }
            results.add(topicDedupOk ? "PASS topic dedup" : "FAIL topic dedup: " + topicDedupDetail);
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + dedupTopic + "?api-version=2021-05")).DELETE().build(),
                HttpResponse.BodyHandlers.ofString());

            // 22. batch dedup - one batched envelope with an in-batch duplicate: each
            // inner message is checked individually, so the duplicate is dropped and
            // distinct ids land.
            int batchSeen = 0;
            try (ServiceBusSenderClient batchSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().queueName(dedupQueue).buildClient();
                 ServiceBusReceiverClient batchReceiver = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().queueName(dedupQueue).disableAutoComplete().buildClient()) {
                ServiceBusMessage one = new ServiceBusMessage("one");
                one.setMessageId("dupb-" + stamp);
                ServiceBusMessage dupOfOne = new ServiceBusMessage("dup-of-one");
                dupOfOne.setMessageId("dupb-" + stamp);
                ServiceBusMessage two = new ServiceBusMessage("two");
                two.setMessageId("dupb2-" + stamp);
                batchSender.sendMessages(java.util.List.of(one, dupOfOne, two));
                for (ServiceBusReceivedMessage m : batchReceiver.receiveMessages(5, Duration.ofSeconds(2))) {
                    batchReceiver.complete(m);
                    batchSeen++;
                }
            }
            results.add(batchSeen == 2
                ? "PASS batch dedup"
                : "FAIL batch dedup: got " + batchSeen + " message(s)");
            http.send(
                HttpRequest.newBuilder(dedupQueueUri).DELETE().build(), HttpResponse.BodyHandlers.ofString());

            // 23. abandon props - PropertiesToModify on abandon (issue #30): the map merges
            // into the stored message so the redelivery carries it.
            String ptmQueue = "smoke-ptm-" + stamp;
            URI ptmQueueUri = URI.create(base + "/" + ptmQueue + "?api-version=2021-05");
            http.send(atomPut.apply(ptmQueue,
                "<QueueDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            boolean ptmOk = false;
            String ptmDetail = "no redelivery";
            try (ServiceBusSenderClient ptmSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().queueName(ptmQueue).buildClient();
                 ServiceBusReceiverClient ptmReceiver = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().queueName(ptmQueue).disableAutoComplete().buildClient()) {
                ServiceBusMessage tryMe = new ServiceBusMessage("try me");
                tryMe.setMessageId("ptm-" + stamp);
                tryMe.getApplicationProperties().put("existing", "old");
                ptmSender.sendMessage(tryMe);
                for (ServiceBusReceivedMessage m : ptmReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                    java.util.Map<String, Object> mods = new java.util.HashMap<>();
                    mods.put("retry-reason", "timeout");
                    mods.put("existing", "new");
                    ptmReceiver.abandon(m, new AbandonOptions().setPropertiesToModify(mods));
                }
                for (ServiceBusReceivedMessage m : ptmReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                    ptmOk = "timeout".equals(m.getApplicationProperties().get("retry-reason"))
                        && "new".equals(m.getApplicationProperties().get("existing"));
                    ptmDetail = ptmOk ? "" : "properties missing";
                    ptmReceiver.complete(m);
                }
            }
            results.add(ptmOk ? "PASS abandon props" : "FAIL abandon props: " + ptmDetail);
            http.send(
                HttpRequest.newBuilder(ptmQueueUri).DELETE().build(), HttpResponse.BodyHandlers.ofString());

            // 24. lock lost - settling after the lock deadline fails with MessageLockLost
            // instead of silently succeeding, and the message redelivers (issue #52).
            String llQueue = "smoke-locklost-" + stamp;
            URI llQueueUri = URI.create(base + "/" + llQueue + "?api-version=2021-05");
            http.send(atomPut.apply(llQueue,
                "<QueueDescription xmlns=\"" + sbNs + "\">"
                + "<LockDuration>PT5S</LockDuration></QueueDescription>"), HttpResponse.BodyHandlers.ofString());
            boolean llOk = false;
            String llDetail = "no message";
            try (ServiceBusSenderClient llSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().queueName(llQueue).buildClient();
                 // The Java receiver auto-renews message locks for up to 5 minutes by
                 // default - disable it so the lock actually expires during the sleep.
                 ServiceBusReceiverClient llReceiver = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().queueName(llQueue).disableAutoComplete()
                    .maxAutoLockRenewDuration(Duration.ZERO).buildClient()) {
                ServiceBusMessage expireMe = new ServiceBusMessage("expire me");
                expireMe.setMessageId("ll-" + stamp);
                llSender.sendMessage(expireMe);
                ServiceBusReceivedMessage llMsg = null;
                for (ServiceBusReceivedMessage m : llReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                    llMsg = m;
                }
                if (llMsg != null) {
                    Thread.sleep(7000);
                    try {
                        llReceiver.complete(llMsg);
                        llDetail = "complete unexpectedly succeeded";
                    } catch (ServiceBusException e) {
                        llOk = e.getReason() == ServiceBusFailureReason.MESSAGE_LOCK_LOST;
                        llDetail = llOk ? "" : "reason " + e.getReason();
                    }
                    ServiceBusReceivedMessage llRedelivered = null;
                    for (ServiceBusReceivedMessage m : llReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                        llRedelivered = m;
                        llReceiver.complete(m);
                    }
                    if (llOk && llRedelivered == null) {
                        llOk = false;
                        llDetail = "no redelivery";
                    }
                }
            }
            results.add(llOk ? "PASS lock lost" : "FAIL lock lost: " + llDetail);
            http.send(
                HttpRequest.newBuilder(llQueueUri).DELETE().build(), HttpResponse.BodyHandlers.ofString());

            // 25. topic schedule - scheduleMessage against a TOPIC sender (issue #53): the
            // broker holds the publish at the topic and fans it out at the due time; a
            // cancelled schedule never fans out.
            String schedTopic = "smoke-sched-topic-" + stamp;
            http.send(atomPut.apply(schedTopic,
                "<TopicDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            http.send(atomPut.apply(schedTopic + "/subscriptions/s1",
                "<SubscriptionDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            boolean schedOk = false;
            String schedDetail = "scheduled message never arrived";
            try (ServiceBusSenderClient schedSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().topicName(schedTopic).buildClient()) {
                ServiceBusMessage dueSoon = new ServiceBusMessage("due soon");
                dueSoon.setMessageId("ts-" + stamp);
                Long dueSeq = schedSender.scheduleMessage(dueSoon, OffsetDateTime.now().plusSeconds(2));
                ServiceBusMessage never = new ServiceBusMessage("never");
                never.setMessageId("ts-never-" + stamp);
                Long cancelSeq = schedSender.scheduleMessage(never, OffsetDateTime.now().plusMinutes(5));
                schedSender.cancelScheduledMessage(cancelSeq);
                if (dueSeq != null && dueSeq > 0) {
                    try (ServiceBusReceiverClient schedReceiver = new ServiceBusClientBuilder()
                            .connectionString(conn).retryOptions(retry)
                            .receiver().topicName(schedTopic).subscriptionName("s1")
                            .disableAutoComplete().buildClient()) {
                        ServiceBusReceivedMessage dueMsg = null;
                        for (ServiceBusReceivedMessage m : schedReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                            dueMsg = m;
                            schedReceiver.complete(m);
                        }
                        ServiceBusReceivedMessage extraSched = null;
                        for (ServiceBusReceivedMessage m : schedReceiver.receiveMessages(1, Duration.ofSeconds(2))) {
                            extraSched = m;
                            schedReceiver.complete(m);
                        }
                        schedOk = dueMsg != null && "due soon".equals(dueMsg.getBody().toString()) && extraSched == null;
                        schedDetail = schedOk ? ""
                            : dueMsg == null ? "scheduled message never arrived" : "cancelled message leaked";
                    }
                }
            }
            results.add(schedOk ? "PASS topic schedule" : "FAIL topic schedule: " + schedDetail);
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + schedTopic + "?api-version=2021-05")).DELETE().build(),
                HttpResponse.BodyHandlers.ofString());

            // 26. correlation filter - a correlation rule with a numeric application
            // property matches across property-name casing and AMQP numeric width (issue
            // #56): the rule value is a long while the published property is a plain int.
            String corrTopic = "smoke-corr-" + stamp;
            http.send(atomPut.apply(corrTopic,
                "<TopicDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            http.send(atomPut.apply(corrTopic + "/subscriptions/cf",
                "<SubscriptionDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + corrTopic + "/subscriptions/cf/rules/$Default?api-version=2021-05"))
                    .DELETE().build(),
                HttpResponse.BodyHandlers.ofString());
            HttpResponse<String> corrRuleResp = http.send(atomPut.apply(corrTopic + "/subscriptions/cf/rules/prio",
                "<RuleDescription xmlns:i=\"http://www.w3.org/2001/XMLSchema-instance\" xmlns=\"" + sbNs + "\">"
                + "<Filter i:type=\"CorrelationFilter\"><Properties><KeyValueOfstringanyType><Key>Priority</Key>"
                + "<Value xmlns:d6p1=\"http://www.w3.org/2001/XMLSchema\" i:type=\"d6p1:long\">5</Value>"
                + "</KeyValueOfstringanyType></Properties></Filter></RuleDescription>"),
                HttpResponse.BodyHandlers.ofString());
            try (ServiceBusSenderClient corrSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().topicName(corrTopic).buildClient()) {
                ServiceBusMessage corrMatch = new ServiceBusMessage("corr-match");
                corrMatch.setMessageId("corr-match-" + stamp);
                corrMatch.getApplicationProperties().put("priority", 5);
                corrSender.sendMessage(corrMatch);
                ServiceBusMessage corrMiss = new ServiceBusMessage("corr-miss");
                corrMiss.setMessageId("corr-miss-" + stamp);
                corrMiss.getApplicationProperties().put("priority", 7);
                corrSender.sendMessage(corrMiss);
            }
            String corrId = null;
            int corrCount = 0;
            try (ServiceBusReceiverClient corrReceiver = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().topicName(corrTopic).subscriptionName("cf")
                    .disableAutoComplete().buildClient()) {
                for (ServiceBusReceivedMessage m : corrReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                    corrId = m.getMessageId();
                    corrCount++;
                    corrReceiver.complete(m);
                }
                for (ServiceBusReceivedMessage m : corrReceiver.receiveMessages(1, Duration.ofSeconds(2))) {
                    corrCount++;
                    corrReceiver.complete(m);
                }
            }
            results.add(corrRuleResp.statusCode() == 201 && corrCount == 1 && ("corr-match-" + stamp).equals(corrId)
                ? "PASS correlation filter"
                : "FAIL correlation filter: rule " + corrRuleResp.statusCode() + ", got " + corrCount + " msg(s), id " + corrId);
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + corrTopic + "?api-version=2021-05")).DELETE().build(),
                HttpResponse.BodyHandlers.ofString());
            // 27. system props - broker-stamped system properties (issue #55): a scheduled
            // message peeks as SCHEDULED; the delivery carries state ACTIVE, the original
            // scheduled enqueue time, the round-tripped partition key, and the enqueued
            // sequence number; deferred retrieval reports state DEFERRED.
            String spQueue = "smoke-sysprops-" + stamp;
            http.send(atomPut.apply(spQueue,
                "<QueueDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            boolean spOk = false;
            String spDetail = "scheduled message never arrived";
            try (ServiceBusSenderClient spSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().queueName(spQueue).buildClient();
                 ServiceBusReceiverClient spReceiver = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().queueName(spQueue).disableAutoComplete().buildClient()) {
                ServiceBusMessage spMsg = new ServiceBusMessage("sys props");
                spMsg.setMessageId("sp-" + stamp);
                spMsg.setPartitionKey("pk-" + stamp);
                OffsetDateTime spWhen = OffsetDateTime.now().plusSeconds(2);
                Long spSeq = spSender.scheduleMessage(spMsg, spWhen);
                ServiceBusReceivedMessage spPeeked = spReceiver.peekMessage(spSeq);
                ServiceBusReceivedMessage spReceived = null;
                for (ServiceBusReceivedMessage m : spReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                    spReceived = m;
                }
                if (spReceived != null) {
                    spReceiver.defer(spReceived);
                    ServiceBusReceivedMessage spDeferred = spReceiver.receiveDeferredMessage(spReceived.getSequenceNumber());
                    if (spDeferred != null) {
                        spReceiver.complete(spDeferred);
                    }
                    spOk = spPeeked != null && spPeeked.getState() == ServiceBusMessageState.SCHEDULED
                        && spReceived.getState() == ServiceBusMessageState.ACTIVE
                        && ("pk-" + stamp).equals(spReceived.getPartitionKey())
                        && spReceived.getEnqueuedSequenceNumber() == spSeq
                        && spReceived.getScheduledEnqueueTime() != null
                        && Math.abs(Duration.between(spReceived.getScheduledEnqueueTime(), spWhen).toMillis()) < 1000
                        && spDeferred != null && spDeferred.getState() == ServiceBusMessageState.DEFERRED;
                    spDetail = spOk ? ""
                        : "peek=" + (spPeeked == null ? "miss" : spPeeked.getState())
                        + " state=" + spReceived.getState()
                        + " pk=" + spReceived.getPartitionKey()
                        + " eseq=" + spReceived.getEnqueuedSequenceNumber() + "/" + spSeq
                        + " sched=" + spReceived.getScheduledEnqueueTime()
                        + " deferred=" + (spDeferred == null ? "miss" : spDeferred.getState());
                }
            }
            results.add(spOk ? "PASS system props" : "FAIL system props: " + spDetail);
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + spQueue + "?api-version=2021-05")).DELETE().build(),
                HttpResponse.BodyHandlers.ofString());

            // 28. batch receive - one receiveMessages call returns a multi-message batch,
            // a short queue yields a partial batch, and an empty queue honors the wait time.
            String brQueue = "smoke-batch-" + stamp;
            http.send(atomPut.apply(brQueue,
                "<QueueDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            List<String> brSeen = new ArrayList<>();
            int brExtra = 0;
            try (ServiceBusSenderClient brSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().queueName(brQueue).buildClient();
                 ServiceBusReceiverClient brReceiver = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().queueName(brQueue).disableAutoComplete().buildClient()) {
                for (int i = 0; i < 3; i++) {
                    ServiceBusMessage brMsg = new ServiceBusMessage("batch-" + i);
                    brMsg.setMessageId("br-" + i + "-" + stamp);
                    brSender.sendMessage(brMsg);
                }
                for (ServiceBusReceivedMessage m : brReceiver.receiveMessages(5, Duration.ofSeconds(10))) {
                    brSeen.add(m.getMessageId());
                    brReceiver.complete(m);
                }
                for (ServiceBusReceivedMessage m : brReceiver.receiveMessages(5, Duration.ofSeconds(2))) {
                    brExtra++;
                    brReceiver.complete(m);
                }
            }
            boolean brOk = brSeen.size() == 3 && brExtra == 0;
            for (int i = 0; brOk && i < 3; i++) {
                brOk = brSeen.get(i).equals("br-" + i + "-" + stamp);
            }
            results.add(brOk ? "PASS batch receive"
                : "FAIL batch receive: got " + brSeen.size() + " then " + brExtra);
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + brQueue + "?api-version=2021-05")).DELETE().build(),
                HttpResponse.BodyHandlers.ofString());

            // 29. hierarchical names - '/' inside queue and topic names, the MassTransit
            // topology: a namespaced topic whose subscription auto-forwards into a namespaced queue.
            String hnTopic = "smoke-hier-" + stamp + "/Contracts.OrderSubmitted";
            String hnQueue = "smoke-hier-" + stamp + "/order-service";
            http.send(atomPut.apply(hnQueue,
                "<QueueDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            http.send(atomPut.apply(hnTopic,
                "<TopicDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            http.send(atomPut.apply(hnTopic + "/subscriptions/order-service",
                "<SubscriptionDescription xmlns=\"" + sbNs + "\"><ForwardTo>" + hnQueue
                    + "</ForwardTo></SubscriptionDescription>"), HttpResponse.BodyHandlers.ofString());
            ServiceBusReceivedMessage hnMsg = null;
            try (ServiceBusSenderClient hnSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().topicName(hnTopic).buildClient();
                 ServiceBusReceiverClient hnReceiver = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().queueName(hnQueue).disableAutoComplete().buildClient()) {
                ServiceBusMessage nested = new ServiceBusMessage("nested");
                nested.setMessageId("hn-" + stamp);
                hnSender.sendMessage(nested);
                for (ServiceBusReceivedMessage m : hnReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                    hnMsg = m;
                    hnReceiver.complete(m);
                }
            }
            boolean hnOk = hnMsg != null && ("hn-" + stamp).equals(hnMsg.getMessageId())
                && "nested".equals(hnMsg.getBody().toString());
            results.add(hnOk ? "PASS hierarchical names" : "FAIL hierarchical names: no message");
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + hnTopic + "?api-version=2021-05")).DELETE().build(),
                HttpResponse.BodyHandlers.ofString());
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + hnQueue + "?api-version=2021-05")).DELETE().build(),
                HttpResponse.BodyHandlers.ofString());

            // 30. topic runtime props - topic-level runtime info aggregates across the
            // topic's subscriptions instead of reporting zeros (issue #60): one message
            // fanned out to two subscriptions and dead-lettered on one, plus one scheduled
            // publish held at the topic. The Java admin client cannot target a plaintext
            // emulator (see steps 9-12), so the ATOM XML the SDK would parse is asserted
            // directly.
            String rtTopic = "smoke-runtime-" + stamp;
            http.send(atomPut.apply(rtTopic,
                "<TopicDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            http.send(atomPut.apply(rtTopic + "/subscriptions/s1",
                "<SubscriptionDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            http.send(atomPut.apply(rtTopic + "/subscriptions/s2",
                "<SubscriptionDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            ServiceBusReceivedMessage rtMsg = null;
            try (ServiceBusSenderClient rtSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().topicName(rtTopic).buildClient();
                 ServiceBusReceiverClient rtReceiver = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().topicName(rtTopic).subscriptionName("s1")
                    .disableAutoComplete().buildClient()) {
                ServiceBusMessage counted = new ServiceBusMessage("counted");
                counted.setMessageId("rt-" + stamp);
                rtSender.sendMessage(counted);
                rtSender.scheduleMessage(new ServiceBusMessage("held"), OffsetDateTime.now().plusHours(1));
                for (ServiceBusReceivedMessage m : rtReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                    rtMsg = m;
                    rtReceiver.deadLetter(m, new DeadLetterOptions().setDeadLetterReason("smoke-runtime"));
                }
            }
            HttpResponse<String> rtResp = http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + rtTopic + "?api-version=2021-05")).GET().build(),
                HttpResponse.BodyHandlers.ofString());
            String rtBody = rtResp.body();
            Matcher rtSizeMatcher = Pattern.compile("<SizeInBytes>(\\d+)</SizeInBytes>").matcher(rtBody);
            long rtSize = rtSizeMatcher.find() ? Long.parseLong(rtSizeMatcher.group(1)) : 0;
            boolean rtOk = rtMsg != null
                && rtResp.statusCode() == 200
                && rtBody.contains("<SubscriptionCount>2</SubscriptionCount>")
                && rtBody.contains(":ActiveMessageCount>1<")
                && rtBody.contains(":DeadLetterMessageCount>1<")
                && rtBody.contains(":ScheduledMessageCount>1<")
                && rtSize > 0;
            results.add(rtOk ? "PASS topic runtime props"
                : "FAIL topic runtime props: status " + rtResp.statusCode() + " size " + rtSize);
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + rtTopic + "?api-version=2021-05")).DELETE().build(),
                HttpResponse.BodyHandlers.ofString());

            // 31. cross-entity txn - enableCrossEntityTransactions (issue #58): receive from A
            // and send to B under one ServiceBusTransactionContext. Rollback discards both,
            // commit lands both, and receiving from a second entity after the via entity (A)
            // is pinned is refused by the broker (amqp:not-allowed).
            String ceQueueA = "smoke-ce-a-" + stamp;
            String ceQueueB = "smoke-ce-b-" + stamp;
            http.send(atomPut.apply(ceQueueA,
                "<QueueDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            http.send(atomPut.apply(ceQueueB,
                "<QueueDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            try (ServiceBusSenderClient ceSeed = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().queueName(ceQueueA).buildClient()) {
                ServiceBusMessage ceIn1 = new ServiceBusMessage("ce-in-1");
                ceIn1.setMessageId("ce-in-1-" + stamp);
                ceSeed.sendMessage(ceIn1);
                ServiceBusMessage ceIn2 = new ServiceBusMessage("ce-in-2");
                ceIn2.setMessageId("ce-in-2-" + stamp);
                ceSeed.sendMessage(ceIn2);
            }
            // Clients built from the SAME builder share the connection - the requirement for
            // cross-entity transactions, mirroring the .NET smoke's single ServiceBusClient.
            ServiceBusClientBuilder ceBuilder = new ServiceBusClientBuilder()
                .connectionString(conn).retryOptions(retry).enableCrossEntityTransactions();
            try (ServiceBusReceiverClient ceReceiver = ceBuilder
                    .receiver().queueName(ceQueueA).disableAutoComplete().buildClient();
                 ServiceBusSenderClient ceSender = ceBuilder
                    .sender().queueName(ceQueueB).buildClient();
                 ServiceBusReceiverClient ceCheck = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().queueName(ceQueueB).disableAutoComplete().buildClient()) {

                // Rollback: neither the settle on A nor the send to B lands.
                ServiceBusReceivedMessage ceFirst = null;
                for (ServiceBusReceivedMessage m : ceReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                    ceFirst = m;
                }
                ServiceBusTransactionContext ceTxnRb = ceReceiver.createTransaction();
                ceReceiver.complete(ceFirst, new CompleteOptions().setTransactionContext(ceTxnRb));
                ServiceBusMessage ceOutRb = new ServiceBusMessage("ce-out-rb");
                ceOutRb.setMessageId("ce-out-rb-" + stamp);
                ceSender.sendMessage(ceOutRb, ceTxnRb);
                ceReceiver.rollbackTransaction(ceTxnRb);
                boolean ceLeaked = false;
                for (ServiceBusReceivedMessage m : ceCheck.receiveMessages(1, Duration.ofSeconds(2))) {
                    ceLeaked = true;
                    ceCheck.complete(m);
                }
                results.add(!ceLeaked ? "PASS cross-entity txn rollback"
                    : "FAIL cross-entity txn rollback: rolled-back send leaked to B");

                // Commit: the second message's complete on A and the send to B land together.
                ServiceBusReceivedMessage ceSecond = null;
                for (ServiceBusReceivedMessage m : ceReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                    ceSecond = m;
                }
                ServiceBusTransactionContext ceTxnOk = ceReceiver.createTransaction();
                ceReceiver.complete(ceSecond, new CompleteOptions().setTransactionContext(ceTxnOk));
                ServiceBusMessage ceOutOk = new ServiceBusMessage("ce-out-ok");
                ceOutOk.setMessageId("ce-out-ok-" + stamp);
                ceSender.sendMessage(ceOutOk, ceTxnOk);
                ceReceiver.commitTransaction(ceTxnOk);
                ServiceBusReceivedMessage ceLanded = null;
                for (ServiceBusReceivedMessage m : ceCheck.receiveMessages(1, Duration.ofSeconds(10))) {
                    ceLanded = m;
                    ceCheck.complete(m);
                }
                results.add(ceLanded != null && ("ce-out-ok-" + stamp).equals(ceLanded.getMessageId())
                    ? "PASS cross-entity txn commit"
                    : "FAIL cross-entity txn commit: committed send never landed on B");

                // Single-via-entity restriction: the group is pinned to A, so a receiver on B
                // on the same shared connection is refused. Seed a bait message from a plain
                // client first so an (incorrectly) allowed receive is distinguishable.
                try (ServiceBusSenderClient ceBait = new ServiceBusClientBuilder()
                        .connectionString(conn).retryOptions(retry)
                        .sender().queueName(ceQueueB).buildClient()) {
                    ServiceBusMessage bait = new ServiceBusMessage("ce-bait");
                    bait.setMessageId("ce-bait-" + stamp);
                    ceBait.sendMessage(bait);
                }
                boolean ceViaBlocked = false;
                String ceViaDetail = "receive from second entity unexpectedly succeeded";
                try (ServiceBusReceiverClient ceWrong = ceBuilder
                        .receiver().queueName(ceQueueB).disableAutoComplete().buildClient()) {
                    for (ServiceBusReceivedMessage m : ceWrong.receiveMessages(1, Duration.ofSeconds(5))) {
                        ceViaDetail = "received " + m.getMessageId();
                    }
                } catch (Exception ex) {
                    ceViaBlocked = true;
                    ceViaDetail = "";
                }
                results.add(ceViaBlocked ? "PASS cross-entity txn via restriction"
                    : "FAIL cross-entity txn via restriction: " + ceViaDetail);
            }
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + ceQueueA + "?api-version=2021-05")).DELETE().build(),
                HttpResponse.BodyHandlers.ofString());
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + ceQueueB + "?api-version=2021-05")).DELETE().build(),
                HttpResponse.BodyHandlers.ofString());

            // 32. many links - one client holds more than 255 links at once (issue #93): the
            // broker used to cap a connection at 255 and fail every further attach with
            // QuotaExceeded. 260 idle receivers attach on one queue, then a send and a receive
            // on a separate probe queue (links 261 and 262) prove the connection still works.
            // The probe gets its own queue because some SDKs leave credit outstanding on a
            // timed-out receive, so a message on the crowded queue could land on any of the
            // 260. Every client is built from one builder so they share one AMQP connection.
            String mlQueue = "smoke-links-" + stamp;
            String mlProbe = "smoke-links-" + stamp + "-probe";
            http.send(atomPut.apply(mlQueue, "<QueueDescription xmlns=\"" + sbNs + "\"/>"),
                HttpResponse.BodyHandlers.ofString());
            http.send(atomPut.apply(mlProbe, "<QueueDescription xmlns=\"" + sbNs + "\"/>"),
                HttpResponse.BodyHandlers.ofString());
            ServiceBusClientBuilder mlBuilder = new ServiceBusClientBuilder().connectionString(conn).retryOptions(retry);
            List<ServiceBusReceiverClient> mlReceivers = new ArrayList<>();
            for (int i = 0; i < 260; i++) {
                mlReceivers.add(mlBuilder.receiver().queueName(mlQueue).disableAutoComplete().buildClient());
            }
            List<String> mlErrors = java.util.Collections.synchronizedList(new ArrayList<>());
            java.util.concurrent.ExecutorService mlPool = java.util.concurrent.Executors.newFixedThreadPool(32);
            List<java.util.concurrent.Future<?>> mlAttaches = new ArrayList<>();
            for (ServiceBusReceiverClient r : mlReceivers) {
                mlAttaches.add(mlPool.submit(() -> {
                    try {
                        r.receiveMessages(1, Duration.ofSeconds(1)).forEach(m -> { });
                    } catch (Exception ex) {
                        mlErrors.add(ex.getClass().getSimpleName());
                    }
                }));
            }
            for (java.util.concurrent.Future<?> f : mlAttaches) {
                f.get();
            }
            mlPool.shutdown();
            ServiceBusReceivedMessage mlMsg = null;
            try (ServiceBusSenderClient mlSender = mlBuilder.sender().queueName(mlProbe).buildClient();
                 ServiceBusReceiverClient mlReceiver = mlBuilder.receiver().queueName(mlProbe).disableAutoComplete().buildClient()) {
                ServiceBusMessage fits = new ServiceBusMessage("fits");
                fits.setMessageId("ml-" + stamp);
                mlSender.sendMessage(fits);
                for (ServiceBusReceivedMessage m : mlReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                    mlMsg = m;
                    mlReceiver.complete(m);
                }
            }
            mlReceivers.forEach(ServiceBusReceiverClient::close);
            boolean mlOk = mlErrors.isEmpty() && mlMsg != null && ("ml-" + stamp).equals(mlMsg.getMessageId());
            results.add(mlOk ? "PASS many links"
                : "FAIL many links: " + (mlErrors.isEmpty() ? "no message" : mlErrors.get(0)));
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + mlQueue + "?api-version=2021-05")).DELETE().build(),
                HttpResponse.BodyHandlers.ofString());
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + mlProbe + "?api-version=2021-05")).DELETE().build(),
                HttpResponse.BodyHandlers.ofString());

            // 33. idle receiver - a receiver that took one message out of a larger batch and
            // then sits idle still holds link credit. When the unsettled message's lock
            // expires the broker hands it back to that link, and a client with no receive
            // pending settles it as released. Released must not count as a delivery attempt
            // (issue #99): the next receive gets the message with its delivery count up by
            // one (the lock expiry) and nothing is dead-lettered.
            String irQueue = "smoke-idle-" + stamp;
            http.send(atomPut.apply(irQueue,
                "<QueueDescription xmlns=\"" + sbNs + "\">"
                + "<LockDuration>PT5S</LockDuration><MaxDeliveryCount>3</MaxDeliveryCount></QueueDescription>"),
                HttpResponse.BodyHandlers.ofString());
            List<ServiceBusReceivedMessage> irFirst = new ArrayList<>();
            List<ServiceBusReceivedMessage> irAgain = new ArrayList<>();
            List<ServiceBusReceivedMessage> irDead = new ArrayList<>();
            try (ServiceBusSenderClient irSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().queueName(irQueue).buildClient();
                 // Auto lock renewal would keep the lock alive through the sleep - disable it.
                 ServiceBusReceiverClient irReceiver = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().queueName(irQueue).disableAutoComplete()
                    .maxAutoLockRenewDuration(Duration.ZERO).buildClient();
                 ServiceBusReceiverClient irDlq = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().queueName(irQueue).subQueue(SubQueue.DEAD_LETTER_QUEUE).buildClient()) {
                ServiceBusMessage waitForMe = new ServiceBusMessage("wait for me");
                waitForMe.setMessageId("ir-" + stamp);
                irSender.sendMessage(waitForMe);
                irReceiver.receiveMessages(10, Duration.ofSeconds(5)).forEach(irFirst::add);
                Thread.sleep(7000);
                irReceiver.receiveMessages(10, Duration.ofSeconds(10)).forEach(irAgain::add);
                for (ServiceBusReceivedMessage m : irAgain) {
                    irReceiver.complete(m);
                }
                irDlq.peekMessages(10).forEach(irDead::add);
            }
            boolean irOk = irFirst.size() == 1 && irAgain.size() == 1
                && ("ir-" + stamp).equals(irAgain.get(0).getMessageId())
                && irAgain.get(0).getDeliveryCount() == irFirst.get(0).getDeliveryCount() + 1
                && irDead.isEmpty();
            results.add(irOk ? "PASS idle receiver" : "FAIL idle receiver: "
                + (!irDead.isEmpty() ? "dead-lettered" : irAgain.isEmpty() ? "no redelivery" : "delivery count"));
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + irQueue + "?api-version=2021-05")).DELETE().build(),
                HttpResponse.BodyHandlers.ofString());

            // 34. long session handler
            String lsQueue = "smoke-long-session-" + stamp;
            http.send(atomPut.apply(lsQueue,
                "<QueueDescription xmlns=\"" + sbNs + "\">"
                + "<LockDuration>PT5S</LockDuration><RequiresSession>true</RequiresSession></QueueDescription>"),
                HttpResponse.BodyHandlers.ofString());
            ServiceBusReceivedMessage lsMsg;
            List<ServiceBusReceivedMessage> lsLeft = new ArrayList<>();
            try (ServiceBusSenderClient lsSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().queueName(lsQueue).buildClient();
                 ServiceBusSessionReceiverClient lsClient = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sessionReceiver().queueName(lsQueue).disableAutoComplete()
                    .maxAutoLockRenewDuration(Duration.ZERO).buildClient()) {
                ServiceBusMessage slowWork = new ServiceBusMessage("slow work");
                slowWork.setMessageId("ls-" + stamp);
                slowWork.setSessionId("ls");
                lsSender.sendMessage(slowWork);
                try (ServiceBusReceiverClient lsSession = lsClient.acceptSession("ls")) {
                    lsMsg = lsSession.receiveMessages(1, Duration.ofSeconds(10)).iterator().next();
                    for (int i = 0; i < 2; i++) {
                        Thread.sleep(3000);
                        lsSession.renewSessionLock();
                    }
                    lsSession.complete(lsMsg);
                    lsSession.peekMessages(10).forEach(lsLeft::add);
                }
            }
            boolean lsOk = ("ls-" + stamp).equals(lsMsg.getMessageId())
                && lsMsg.getLockedUntil().getYear() == 9999 && lsLeft.isEmpty();
            results.add(lsOk ? "PASS long session handler" : "FAIL long session handler: "
                + (!lsLeft.isEmpty() ? "message still there" : "locked until " + lsMsg.getLockedUntil()));
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + lsQueue + "?api-version=2021-05")).DELETE().build(),
                HttpResponse.BodyHandlers.ofString());

            // 35. like wildcards
            String lwTopic = "smoke-like-" + stamp;
            http.send(atomPut.apply(lwTopic,
                "<TopicDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            http.send(atomPut.apply(lwTopic + "/subscriptions/like",
                "<SubscriptionDescription xmlns=\"" + sbNs + "\"/>"), HttpResponse.BodyHandlers.ofString());
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + lwTopic + "/subscriptions/like/rules/$Default?api-version=2021-05"))
                    .DELETE().build(),
                HttpResponse.BodyHandlers.ofString());
            http.send(atomPut.apply(lwTopic + "/subscriptions/like/rules/wild",
                "<RuleDescription xmlns:i=\"http://www.w3.org/2001/XMLSchema-instance\" xmlns=\"" + sbNs + "\">"
                + "<Filter i:type=\"SqlFilter\"><SqlExpression>code LIKE '%a%a%a%a%a%a%a%a%a%a%b'</SqlExpression>"
                + "</Filter></RuleDescription>"),
                HttpResponse.BodyHandlers.ofString());
            String lwId = null;
            try (ServiceBusSenderClient lwSender = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .sender().topicName(lwTopic).buildClient();
                 ServiceBusReceiverClient lwReceiver = new ServiceBusClientBuilder()
                    .connectionString(conn).retryOptions(retry)
                    .receiver().topicName(lwTopic).subscriptionName("like")
                    .disableAutoComplete().buildClient()) {
                ServiceBusMessage lwMiss = new ServiceBusMessage("miss");
                lwMiss.setMessageId("lw-miss-" + stamp);
                lwMiss.getApplicationProperties().put("code", "a".repeat(200));
                lwSender.sendMessage(lwMiss);
                ServiceBusMessage lwMatch = new ServiceBusMessage("match");
                lwMatch.setMessageId("lw-match-" + stamp);
                lwMatch.getApplicationProperties().put("code", "a".repeat(200) + "b");
                lwSender.sendMessage(lwMatch);
                for (ServiceBusReceivedMessage m : lwReceiver.receiveMessages(1, Duration.ofSeconds(10))) {
                    lwId = m.getMessageId();
                    lwReceiver.complete(m);
                }
            }
            results.add(("lw-match-" + stamp).equals(lwId)
                ? "PASS like wildcards" : "FAIL like wildcards: " + (lwId == null ? "no message" : lwId));
            http.send(
                HttpRequest.newBuilder(URI.create(base + "/" + lwTopic + "?api-version=2021-05")).DELETE().build(),
                HttpResponse.BodyHandlers.ofString());
        } catch (Exception e) {
            results.add("FAIL admin: " + e);
        }

        results.forEach(System.out::println);
        boolean failed = results.stream().anyMatch(r -> r.startsWith("FAIL"));
        System.out.println(failed ? "JAVA SMOKE: FAILED" : "JAVA SMOKE: ALL PASS");
        System.exit(failed ? 1 : 0);
    }
}
