"""Python SDK smoke test against OpenServiceBus (pyamqp stack).

Canonical smoke sequence - identical across the dotnet/node/java/python smokes:
  send -> peek -> receive -> complete -> schedule -> cancelSchedule -> session receive
  -> topic session receive -> admin create/get/roundtrip/size limit/status gate/delete detach/delete (ATOM management API)
  -> purge (JSON management API) -> transfer dlq -> sql filter -> dlq resend
  -> queue dedup -> topic dedup -> batch dedup -> lock lost -> topic schedule
  -> correlation filter -> system props -> batch receive -> hierarchical names
  -> topic runtime props -> many links -> idle receiver -> long session handler -> like wildcards
  (-> abandon props runs in the other three smokes; azure-servicebus for Python does not
   expose propertiesToModify on its settlement methods, so there is nothing to exercise)
  (-> cross-entity txn runs in the dotnet and java smokes; azure-servicebus for Python
   does not expose AMQP transactions, so there is nothing to exercise)
against the entities in ../config.json. Override the broker via SMOKE_CONNECTION.

Exit code 0 = all pass; 1 = at least one failure.
"""

import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from azure.servicebus import (
    ServiceBusClient,
    ServiceBusMessage,
    ServiceBusMessageState,
    ServiceBusSubQueue,
)

CONN = os.environ.get(
    "SMOKE_CONNECTION",
    "Endpoint=sb://localhost:5672;SharedAccessKeyName=RootManageSharedAccessKey;"
    "SharedAccessKey=SAS_KEY_VALUE;UseDevelopmentEmulator=true",
)

results: list[str] = []


def check(name: str, ok: bool, extra: str = "") -> None:
    results.append(f"{'PASS' if ok else 'FAIL'} {name}{' ' + extra if extra else ''}")


def http(method: str, url: str, body: "bytes | None" = None, origin: "str | None" = None) -> "tuple[int, str]":
    """Bare HTTP helper for the ATOM management steps; returns (status, body)."""
    request = urllib.request.Request(url, data=body, method=method)
    if body is not None:
        request.add_header("Content-Type", "application/atom+xml")
    if origin is not None:
        request.add_header("Origin", origin)
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status, response.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()


def run() -> None:
    stamp = format(int(time.time() * 1000), "x")
    message_id = f"python-{stamp}"

    with ServiceBusClient.from_connection_string(CONN, retry_total=1) as client:
        # 1. send - exercises $cbs put-token.
        with client.get_queue_sender("smoke-queue") as sender:
            sender.send_messages(ServiceBusMessage("hello from python", message_id=message_id))
            check("send", True)

            with client.get_queue_receiver("smoke-queue", max_wait_time=10) as receiver:
                # 2. peek - $management request/response.
                peeked = receiver.peek_messages(max_message_count=10)
                check("peek", any(m.message_id == message_id for m in peeked))

                # 3. receive + 4. complete.
                msgs = receiver.receive_messages(max_message_count=1, max_wait_time=10)
                got = len(msgs) == 1 and str(msgs[0]) == "hello from python"
                check("receive", got)
                if msgs:
                    receiver.complete_message(msgs[0])
                check("complete", got)

            # 5. schedule + 6. cancelSchedule - two more $management operations.
            due = datetime.now(timezone.utc) + timedelta(minutes=5)
            seqs = sender.schedule_messages(ServiceBusMessage("future"), due)
            check("schedule", len(seqs) == 1)
            sender.cancel_scheduled_messages(seqs)
            check("cancelSchedule", True)

        # 7. session receive - send into a session, accept it, receive in it.
        session_id = f"python-session-{stamp}"
        with client.get_queue_sender("smoke-sessions") as session_sender:
            session_sender.send_messages(ServiceBusMessage("session msg", session_id=session_id))

        with client.get_queue_receiver("smoke-sessions", session_id=session_id, max_wait_time=10) as session:
            smsgs = session.receive_messages(max_message_count=1, max_wait_time=10)
            got = len(smsgs) == 1 and str(smsgs[0]) == "session msg"
            check("session receive", got)
            if smsgs:
                session.complete_message(smsgs[0])

        # 8. topic session receive - publish with a session id, accept the session on a
        # session-enabled SUBSCRIPTION (regression guard for issue #18).
        topic_session_id = f"python-topic-session-{stamp}"
        with client.get_topic_sender("smoke-topic") as topic_sender:
            topic_sender.send_messages(ServiceBusMessage("topic session msg", session_id=topic_session_id))

        with client.get_subscription_receiver(
            "smoke-topic", "smoke-topic-sessions", session_id=topic_session_id, max_wait_time=10
        ) as topic_session:
            tmsgs = topic_session.receive_messages(max_message_count=1, max_wait_time=10)
            got = len(tmsgs) == 1 and str(tmsgs[0]) == "topic session msg"
            check("topic session receive", got)
            if tmsgs:
                topic_session.complete_message(tmsgs[0])

        # 9-12. admin entity CRUD over the ATOM management API served on the same port
        # as AMQP. The Python SDK's ServiceBusAdministrationClient cannot target a
        # plaintext emulator yet - azure-servicebus 7.14.3 hardcodes the scheme
        # (_management_client.py: `self._endpoint = "https://" + fully_qualified_namespace`)
        # - so this exercises the exact same protocol with plain HTTP until the SDK
        # catches up.
        base = "http://" + re.search(r"Endpoint=sb://([^;/]+)", CONN, re.I).group(1)
        admin_queue = f"smoke-admin-python-{stamp}"
        queue_xml = (
            '<entry xmlns="http://www.w3.org/2005/Atom"><content type="application/xml">'
            '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">'
            "<MaxDeliveryCount>7</MaxDeliveryCount><AutoDeleteOnIdle>PT10M</AutoDeleteOnIdle><MaxSizeInMegabytes>2048</MaxSizeInMegabytes></QueueDescription></content></entry>"
        )

        status, _ = http("PUT", f"{base}/{admin_queue}?api-version=2021-05", queue_xml.encode())
        check("admin create queue", status == 201, "" if status == 201 else f"status {status}")

        status, body = http("GET", f"{base}/{admin_queue}?api-version=2021-05")
        check("admin get queue", status == 200 and "<MaxDeliveryCount>7</MaxDeliveryCount>" in body and "<AutoDeleteOnIdle>PT10M</AutoDeleteOnIdle>" in body and "<MaxSizeInMegabytes>2048</MaxSizeInMegabytes>" in body)

        # The admin-created queue must be immediately usable on the data plane.
        with client.get_queue_sender(admin_queue) as admin_sender:
            admin_sender.send_messages(ServiceBusMessage("admin roundtrip"))
        with client.get_queue_receiver(admin_queue, max_wait_time=10) as admin_receiver:
            amsgs = admin_receiver.receive_messages(max_message_count=1, max_wait_time=10)
            got = len(amsgs) == 1 and str(amsgs[0]) == "admin roundtrip"
            check("admin roundtrip", got)
            if amsgs:
                admin_receiver.complete_message(amsgs[0])

        # 13. admin size limit - a 300 KB message must be rejected against the default
        # 256 KB limit the sender link advertises (issue #24).
        oversize_blocked = False
        try:
            with client.get_queue_sender(admin_queue) as oversize_sender:
                oversize_sender.send_messages(ServiceBusMessage(b"x" * (300 * 1024)))
        except Exception:  # noqa: BLE001 - any SDK error counts as "send rejected"
            oversize_blocked = True
        check("admin size limit", oversize_blocked)

        # 14. admin status gate - SendDisabled rejects sends, Active restores them (issue #22).
        def status_xml(entity_status: str) -> bytes:
            return (
                '<entry xmlns="http://www.w3.org/2005/Atom"><content type="application/xml">'
                '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">'
                f"<MaxDeliveryCount>7</MaxDeliveryCount><Status>{entity_status}</Status></QueueDescription></content></entry>"
            ).encode()

        def put_status(entity_status: str) -> int:
            request = urllib.request.Request(
                f"{base}/{admin_queue}?api-version=2021-05", data=status_xml(entity_status), method="PUT"
            )
            request.add_header("Content-Type", "application/atom+xml")
            request.add_header("If-Match", "*")
            try:
                with urllib.request.urlopen(request, timeout=10) as response:
                    return response.status
            except urllib.error.HTTPError as e:
                return e.code

        put_status("SendDisabled")
        blocked = False
        try:
            with client.get_queue_sender(admin_queue) as blocked_sender:
                blocked_sender.send_messages(ServiceBusMessage("must not land"))
        except Exception:  # noqa: BLE001 - any SDK error counts as "send rejected"
            blocked = True
        put_status("Active")
        with client.get_queue_sender(admin_queue) as reopened_sender:
            reopened_sender.send_messages(ServiceBusMessage("flowing again"))
        check("admin status gate", blocked)

        # 15. admin delete detach - deleting the queue while a receive is blocked on it
        # must detach the link promptly instead of stalling until the SDK's timeout
        # (issue #36). The delete fires from a timer thread while the main thread waits
        # in receive_messages.
        doomed_receiver = client.get_queue_receiver(admin_queue)
        leftover = doomed_receiver.receive_messages(max_message_count=1, max_wait_time=10)
        if leftover:
            doomed_receiver.complete_message(leftover[0])

        delete_status: "list[int]" = []
        deleter = threading.Timer(
            0.5, lambda: delete_status.append(http("DELETE", f"{base}/{admin_queue}?api-version=2021-05")[0])
        )
        deleter.start()
        started = time.monotonic()
        try:
            doomed_receiver.receive_messages(max_message_count=1, max_wait_time=30)
        except Exception:  # noqa: BLE001 - a not-found detach error is the expected shape
            pass
        elapsed = time.monotonic() - started
        deleter.join()
        try:
            doomed_receiver.close()
        except Exception:  # noqa: BLE001 - closing a detached receiver may re-raise
            pass
        check("admin delete detach", elapsed < 10, f"{elapsed:.1f}s")

        gone, _ = http("GET", f"{base}/{admin_queue}?api-version=2021-05")
        check("admin delete queue", delete_status == [200] and gone == 404)

        # 16. purge - the emulator-native message purge on the JSON management API
        # (issue #36): every message goes, the queue itself stays.
        mgmt_base = os.environ.get("SMOKE_MANAGEMENT", "http://localhost:5300")
        purge_queue = f"smoke-purge-python-{stamp}"
        empty_queue_xml = (
            '<entry xmlns="http://www.w3.org/2005/Atom"><content type="application/xml">'
            '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>'
            "</content></entry>"
        )
        http("PUT", f"{base}/{purge_queue}?api-version=2021-05", empty_queue_xml.encode())
        with client.get_queue_sender(purge_queue) as purge_sender:
            purge_sender.send_messages(ServiceBusMessage("one"))
            purge_sender.send_messages(ServiceBusMessage("two"))
        cross_site_status, _ = http(
            "DELETE", f"{mgmt_base}/queues/{purge_queue}/messages", origin="https://other-site.example")
        purge_status, purge_body = http("DELETE", f"{mgmt_base}/queues/{purge_queue}/messages")
        with client.get_queue_receiver(purge_queue, max_wait_time=2) as purge_receiver:
            after_purge = purge_receiver.receive_messages(max_message_count=1, max_wait_time=2)
        check("admin purge cross-site", cross_site_status == 403,
              "" if cross_site_status == 403 else f"status {cross_site_status}")
        check(
            "admin purge",
            purge_status == 200 and '"purged":2' in purge_body.replace(" ", "") and not after_purge,
            "" if purge_status == 200 else f"status {purge_status}",
        )
        http("DELETE", f"{base}/{purge_queue}?api-version=2021-05")

        # 17. transfer dlq - a send whose auto-forward target was deleted lands in the
        # source queue's $Transfer/$DeadLetterQueue with a descriptive reason (issue #25).
        fwd_target = f"smoke-fwd-target-{stamp}"
        fwd_source = f"smoke-fwd-{stamp}"
        http("PUT", f"{base}/{fwd_target}?api-version=2021-05", empty_queue_xml.encode())
        fwd_xml = (
            '<entry xmlns="http://www.w3.org/2005/Atom"><content type="application/xml">'
            '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">'
            f"<ForwardTo>{fwd_target}</ForwardTo></QueueDescription></content></entry>"
        )
        http("PUT", f"{base}/{fwd_source}?api-version=2021-05", fwd_xml.encode())
        http("DELETE", f"{base}/{fwd_target}?api-version=2021-05")
        with client.get_queue_sender(fwd_source) as fwd_sender:
            fwd_sender.send_messages(ServiceBusMessage("undeliverable"))
        with client.get_queue_receiver(
            fwd_source, sub_queue=ServiceBusSubQueue.TRANSFER_DEAD_LETTER, max_wait_time=10
        ) as transfer_receiver:
            moved = transfer_receiver.receive_messages(max_message_count=1, max_wait_time=10)
            got = len(moved) == 1 and moved[0].dead_letter_reason == "MessagingEntityNotFound"
            check(
                "transfer dlq",
                got,
                "" if got else ("no message" if not moved else (moved[0].dead_letter_reason or "no reason")),
            )
            if moved:
                transfer_receiver.complete_message(moved[0])
        http("DELETE", f"{base}/{fwd_source}?api-version=2021-05")

        # 18. sql filter - an arithmetic SQL rule routes only matching messages (issue #26).
        filter_topic = f"smoke-filter-{stamp}"

        def atom_entry(description_xml: str) -> bytes:
            return (
                '<entry xmlns="http://www.w3.org/2005/Atom"><content type="application/xml">'
                + description_xml
                + "</content></entry>"
            ).encode()

        http("PUT", f"{base}/{filter_topic}?api-version=2021-05", atom_entry(
            '<TopicDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>'))
        http("PUT", f"{base}/{filter_topic}/subscriptions/flt?api-version=2021-05", atom_entry(
            '<SubscriptionDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>'))
        http("DELETE", f"{base}/{filter_topic}/subscriptions/flt/rules/$Default?api-version=2021-05")
        rule_status, _ = http("PUT", f"{base}/{filter_topic}/subscriptions/flt/rules/high?api-version=2021-05", atom_entry(
            '<RuleDescription xmlns:i="http://www.w3.org/2001/XMLSchema-instance" '
            'xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">'
            '<Filter i:type="SqlFilter"><SqlExpression>priority + 1 >= @threshold</SqlExpression>'
            '<Parameters><KeyValueOfstringanyType><Key>@threshold</Key>'
            '<Value xmlns:d6p1="http://www.w3.org/2001/XMLSchema" i:type="d6p1:int">5</Value>'
            '</KeyValueOfstringanyType></Parameters></Filter></RuleDescription>'))
        with client.get_topic_sender(filter_topic) as filter_sender:
            filter_sender.send_messages(ServiceBusMessage(
                "match", message_id=f"flt-match-{stamp}", application_properties={"priority": 4}))
            filter_sender.send_messages(ServiceBusMessage(
                "miss", message_id=f"flt-miss-{stamp}", application_properties={"priority": 1}))
        with client.get_subscription_receiver(filter_topic, "flt", max_wait_time=10) as filter_receiver:
            filtered = filter_receiver.receive_messages(max_message_count=1, max_wait_time=10)
            if filtered:
                filter_receiver.complete_message(filtered[0])
            extra = filter_receiver.receive_messages(max_message_count=1, max_wait_time=2)
        filter_ok = (
            rule_status == 201
            and len(filtered) == 1
            and filtered[0].message_id == f"flt-match-{stamp}"
            and not extra
        )
        check(
            "sql filter",
            filter_ok,
            "" if filter_ok else f"rule {rule_status}, got {len(filtered)} msg(s), extra {len(extra)}",
        )
        http("DELETE", f"{base}/{filter_topic}?api-version=2021-05")

        # 19. dlq resend - the peek-clone-send recipe the Explorer's Resend rides on
        # (issue #28): dead-letter a message, peek it off the DLQ, send a cleaned copy
        # with a fresh id, receive the copy, and verify the DLQ original stays untouched.
        def prop_keys(msg) -> set:
            return {
                k.decode() if isinstance(k, (bytes, bytearray)) else str(k)
                for k in (msg.application_properties or {})
            }

        resend_queue = f"smoke-resend-{stamp}"
        http("PUT", f"{base}/{resend_queue}?api-version=2021-05", empty_queue_xml.encode())
        resend_ok = False
        resend_detail = "original not peekable from the DLQ"
        with client.get_queue_sender(resend_queue) as resend_sender:
            resend_sender.send_messages(ServiceBusMessage(
                "resend me", message_id=f"resend-orig-{stamp}", application_properties={"attempt": 1}))
            with client.get_queue_receiver(resend_queue, max_wait_time=10) as poison_receiver:
                poison = poison_receiver.receive_messages(max_message_count=1, max_wait_time=10)
                if poison:
                    poison_receiver.dead_letter_message(poison[0], reason="smoke-poison")
            with client.get_queue_receiver(
                resend_queue, sub_queue=ServiceBusSubQueue.DEAD_LETTER, max_wait_time=10
            ) as resend_dlq:
                dead = [
                    m for m in resend_dlq.peek_messages(max_message_count=10, sequence_number=1)
                    if m.message_id == f"resend-orig-{stamp}"
                ]
                if dead:
                    props = {}
                    for k, v in (dead[0].application_properties or {}).items():
                        key = k.decode() if isinstance(k, (bytes, bytearray)) else str(k)
                        if key in ("DeadLetterReason", "DeadLetterErrorDescription", "Diagnostic-Id"):
                            continue
                        props[key] = v
                    resend_sender.send_messages(ServiceBusMessage(
                        str(dead[0]), message_id=f"resend-copy-{stamp}", application_properties=props))
                    with client.get_queue_receiver(resend_queue, max_wait_time=10) as reopened:
                        redelivered = reopened.receive_messages(max_message_count=1, max_wait_time=10)
                        if redelivered:
                            reopened.complete_message(redelivered[0])
                    still_dead = any(
                        m.message_id == f"resend-orig-{stamp}"
                        for m in resend_dlq.peek_messages(max_message_count=10, sequence_number=1)
                    )
                    resend_ok = (
                        len(redelivered) == 1
                        and redelivered[0].message_id == f"resend-copy-{stamp}"
                        and str(redelivered[0]) == "resend me"
                        and "DeadLetterReason" not in prop_keys(redelivered[0])
                        and still_dead
                    )
                    resend_detail = "" if resend_ok else (
                        "copy not received" if not redelivered
                        else "DLQ original vanished" if not still_dead
                        else "copy mismatch"
                    )
        check("dlq resend", resend_ok, resend_detail)
        http("DELETE", f"{base}/{resend_queue}?api-version=2021-05")

        # 20. queue dedup - a duplicate-detection queue silently drops a repeated MessageId
        # within the window (issue #29 hardening): three sends, one shared id, two survivors.
        def drain(receiver) -> int:
            seen = 0
            while True:
                got = receiver.receive_messages(max_message_count=1, max_wait_time=2)
                if not got:
                    return seen
                receiver.complete_message(got[0])
                seen += 1

        dedup_queue = f"smoke-dedup-{stamp}"
        http("PUT", f"{base}/{dedup_queue}?api-version=2021-05", atom_entry(
            '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">'
            "<RequiresDuplicateDetection>true</RequiresDuplicateDetection>"
            "<DuplicateDetectionHistoryTimeWindow>PT10M</DuplicateDetectionHistoryTimeWindow>"
            "</QueueDescription>"))
        with client.get_queue_sender(dedup_queue) as dedup_sender:
            dedup_sender.send_messages(ServiceBusMessage("first", message_id=f"dupq-{stamp}"))
            dedup_sender.send_messages(ServiceBusMessage("retry", message_id=f"dupq-{stamp}"))
            dedup_sender.send_messages(ServiceBusMessage("unique", message_id=f"dupq-other-{stamp}"))
        with client.get_queue_receiver(dedup_queue, max_wait_time=2) as dedup_receiver:
            dedup_seen = drain(dedup_receiver)
        check("queue dedup", dedup_seen == 2, "" if dedup_seen == 2 else f"got {dedup_seen} message(s)")

        # 21. topic dedup - duplicate detection runs at the TOPIC before fan-out (issue
        # #29): a duplicate publish reaches zero subscriptions; each subscription sees
        # exactly one copy.
        dedup_topic = f"smoke-dedup-topic-{stamp}"
        http("PUT", f"{base}/{dedup_topic}?api-version=2021-05", atom_entry(
            '<TopicDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">'
            "<RequiresDuplicateDetection>true</RequiresDuplicateDetection></TopicDescription>"))
        for sub in ("s1", "s2"):
            http("PUT", f"{base}/{dedup_topic}/subscriptions/{sub}?api-version=2021-05", atom_entry(
                '<SubscriptionDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>'))
        with client.get_topic_sender(dedup_topic) as topic_dedup_sender:
            topic_dedup_sender.send_messages(ServiceBusMessage("evt", message_id=f"dupt-{stamp}"))
            topic_dedup_sender.send_messages(ServiceBusMessage("evt-retry", message_id=f"dupt-{stamp}"))
        topic_dedup_ok = True
        topic_dedup_detail = ""
        for sub in ("s1", "s2"):
            with client.get_subscription_receiver(dedup_topic, sub, max_wait_time=2) as sub_receiver:
                got = drain(sub_receiver)
            if got != 1:
                topic_dedup_ok = False
                topic_dedup_detail = f"subscription {sub} got {got} message(s)"
        check("topic dedup", topic_dedup_ok, topic_dedup_detail)
        http("DELETE", f"{base}/{dedup_topic}?api-version=2021-05")

        # 22. batch dedup - one batched envelope with an in-batch duplicate: each inner
        # message is checked individually, so the duplicate is dropped and distinct ids land.
        with client.get_queue_sender(dedup_queue) as batch_sender:
            batch_sender.send_messages([
                ServiceBusMessage("one", message_id=f"dupb-{stamp}"),
                ServiceBusMessage("dup-of-one", message_id=f"dupb-{stamp}"),
                ServiceBusMessage("two", message_id=f"dupb2-{stamp}"),
            ])
        with client.get_queue_receiver(dedup_queue, max_wait_time=2) as batch_receiver:
            batch_seen = drain(batch_receiver)
        check("batch dedup", batch_seen == 2, "" if batch_seen == 2 else f"got {batch_seen} message(s)")
        http("DELETE", f"{base}/{dedup_queue}?api-version=2021-05")

        # 24. lock lost - settling after the lock deadline fails with MessageLockLostError
        # instead of silently succeeding, and the message redelivers (issue #52). Note the
        # Python SDK also pre-checks the deadline client-side; the redelivery assertion is
        # what proves the broker released the expired lock.
        ll_queue = f"smoke-locklost-{stamp}"
        http("PUT", f"{base}/{ll_queue}?api-version=2021-05", atom_entry(
            '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">'
            "<LockDuration>PT5S</LockDuration></QueueDescription>"))
        with client.get_queue_sender(ll_queue) as ll_sender:
            ll_sender.send_messages(ServiceBusMessage("expire me", message_id=f"ll-{stamp}"))
        ll_ok = False
        ll_detail = "no message"
        with client.get_queue_receiver(ll_queue, max_wait_time=10) as ll_receiver:
            ll_got = ll_receiver.receive_messages(max_message_count=1, max_wait_time=10)
            if ll_got:
                time.sleep(7)
                try:
                    ll_receiver.complete_message(ll_got[0])
                    ll_detail = "complete unexpectedly succeeded"
                except Exception as e:  # noqa: BLE001 - asserting on the exception type
                    ll_ok = type(e).__name__ == "MessageLockLostError"
                    ll_detail = "" if ll_ok else type(e).__name__
                ll_redelivered = ll_receiver.receive_messages(max_message_count=1, max_wait_time=10)
                if ll_redelivered:
                    ll_receiver.complete_message(ll_redelivered[0])
                if ll_ok and not ll_redelivered:
                    ll_ok = False
                    ll_detail = "no redelivery"
        check("lock lost", ll_ok, ll_detail)
        http("DELETE", f"{base}/{ll_queue}?api-version=2021-05")

        # 25. topic schedule - schedule_messages against a TOPIC sender (issue #53): the
        # broker holds the publish at the topic and fans it out at the due time; a
        # cancelled schedule never fans out.
        sched_topic = f"smoke-sched-topic-{stamp}"
        http("PUT", f"{base}/{sched_topic}?api-version=2021-05", atom_entry(
            '<TopicDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>'))
        http("PUT", f"{base}/{sched_topic}/subscriptions/s1?api-version=2021-05", atom_entry(
            '<SubscriptionDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>'))
        with client.get_topic_sender(sched_topic) as sched_sender:
            due_seqs = sched_sender.schedule_messages(
                ServiceBusMessage("due soon", message_id=f"ts-{stamp}"),
                datetime.now(timezone.utc) + timedelta(seconds=2))
            cancel_seqs = sched_sender.schedule_messages(
                ServiceBusMessage("never", message_id=f"ts-never-{stamp}"),
                datetime.now(timezone.utc) + timedelta(minutes=5))
            sched_sender.cancel_scheduled_messages(cancel_seqs)
        with client.get_subscription_receiver(sched_topic, "s1", max_wait_time=10) as sched_receiver:
            due = sched_receiver.receive_messages(max_message_count=1, max_wait_time=10)
            if due:
                sched_receiver.complete_message(due[0])
            extra_sched = sched_receiver.receive_messages(max_message_count=1, max_wait_time=2)
            if extra_sched:
                sched_receiver.complete_message(extra_sched[0])
        sched_ok = bool(due_seqs) and bool(due) and str(due[0]) == "due soon" and not extra_sched
        check("topic schedule", sched_ok,
              "" if sched_ok else ("scheduled message never arrived" if not due else "cancelled message leaked"))
        http("DELETE", f"{base}/{sched_topic}?api-version=2021-05")

        # 26. correlation filter - a correlation rule with a numeric application property
        # matches across property-name casing and AMQP numeric width (issue #56): the rule
        # value is a long while the published property is a plain Python int.
        corr_topic = f"smoke-corr-{stamp}"
        http("PUT", f"{base}/{corr_topic}?api-version=2021-05", atom_entry(
            '<TopicDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>'))
        http("PUT", f"{base}/{corr_topic}/subscriptions/cf?api-version=2021-05", atom_entry(
            '<SubscriptionDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>'))
        http("DELETE", f"{base}/{corr_topic}/subscriptions/cf/rules/$Default?api-version=2021-05")
        corr_rule_status, _ = http("PUT", f"{base}/{corr_topic}/subscriptions/cf/rules/prio?api-version=2021-05", atom_entry(
            '<RuleDescription xmlns:i="http://www.w3.org/2001/XMLSchema-instance" '
            'xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">'
            '<Filter i:type="CorrelationFilter"><Properties><KeyValueOfstringanyType><Key>Priority</Key>'
            '<Value xmlns:d6p1="http://www.w3.org/2001/XMLSchema" i:type="d6p1:long">5</Value>'
            '</KeyValueOfstringanyType></Properties></Filter></RuleDescription>'))
        with client.get_topic_sender(corr_topic) as corr_sender:
            corr_sender.send_messages(ServiceBusMessage(
                "corr-match", message_id=f"corr-match-{stamp}", application_properties={"priority": 5}))
            corr_sender.send_messages(ServiceBusMessage(
                "corr-miss", message_id=f"corr-miss-{stamp}", application_properties={"priority": 7}))
        with client.get_subscription_receiver(corr_topic, "cf", max_wait_time=10) as corr_receiver:
            corr_got = corr_receiver.receive_messages(max_message_count=1, max_wait_time=10)
            if corr_got:
                corr_receiver.complete_message(corr_got[0])
            corr_extra = corr_receiver.receive_messages(max_message_count=1, max_wait_time=2)
            if corr_extra:
                corr_receiver.complete_message(corr_extra[0])
        corr_ok = (
            corr_rule_status == 201
            and len(corr_got) == 1
            and corr_got[0].message_id == f"corr-match-{stamp}"
            and not corr_extra
        )
        check(
            "correlation filter",
            corr_ok,
            "" if corr_ok else f"rule {corr_rule_status}, got {len(corr_got)} msg(s), extra {len(corr_extra)}",
        )
        http("DELETE", f"{base}/{corr_topic}?api-version=2021-05")
        # 27. system props - broker-stamped system properties (issue #55): a scheduled
        # message peeks as SCHEDULED; the delivery carries state ACTIVE, the original
        # scheduled enqueue time, the round-tripped partition_key, and
        # enqueued_sequence_number; deferred retrieval reports state DEFERRED.
        sp_queue = f"smoke-sysprops-{stamp}"
        http("PUT", f"{base}/{sp_queue}?api-version=2021-05", atom_entry(
            '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>'))
        sp_when = datetime.now(timezone.utc) + timedelta(seconds=2)
        with client.get_queue_sender(sp_queue) as sp_sender:
            sp_seqs = sp_sender.schedule_messages(
                ServiceBusMessage("sys props", message_id=f"sp-{stamp}", partition_key=f"pk-{stamp}"),
                sp_when)
        sp_ok = False
        sp_detail = "scheduled message never arrived"
        with client.get_queue_receiver(sp_queue, max_wait_time=10) as sp_receiver:
            sp_peeked = next(
                (m for m in sp_receiver.peek_messages(max_message_count=10) if m.message_id == f"sp-{stamp}"),
                None)
            sp_got = sp_receiver.receive_messages(max_message_count=1, max_wait_time=10)
            if sp_got:
                sp_received = sp_got[0]
                sp_receiver.defer_message(sp_received)
                sp_deferred_list = sp_receiver.receive_deferred_messages(sp_received.sequence_number)
                sp_deferred = sp_deferred_list[0] if sp_deferred_list else None
                if sp_deferred:
                    sp_receiver.complete_message(sp_deferred)
                sp_ok = (
                    sp_peeked is not None
                    and sp_peeked.state == ServiceBusMessageState.SCHEDULED
                    and sp_received.state == ServiceBusMessageState.ACTIVE
                    and sp_received.partition_key == f"pk-{stamp}"
                    and sp_received.enqueued_sequence_number == sp_seqs[0]
                    and sp_received.scheduled_enqueue_time_utc is not None
                    and abs((sp_received.scheduled_enqueue_time_utc - sp_when).total_seconds()) < 1
                    and sp_deferred is not None
                    and sp_deferred.state == ServiceBusMessageState.DEFERRED
                )
                sp_detail = "" if sp_ok else (
                    f"peek={sp_peeked.state if sp_peeked else 'miss'} state={sp_received.state}"
                    f" pk={sp_received.partition_key} eseq={sp_received.enqueued_sequence_number}/{sp_seqs[0]}"
                    f" sched={sp_received.scheduled_enqueue_time_utc}"
                    f" deferred={sp_deferred.state if sp_deferred else 'miss'}"
                )
        check("system props", sp_ok, sp_detail)
        http("DELETE", f"{base}/{sp_queue}?api-version=2021-05")

        # 28. batch receive - one receive_messages call returns a multi-message batch, a
        # short queue yields a partial batch, and an empty queue honors max_wait_time.
        br_queue = f"smoke-batch-{stamp}"
        http("PUT", f"{base}/{br_queue}?api-version=2021-05", atom_entry(
            '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>'))
        with client.get_queue_sender(br_queue) as br_sender:
            br_sender.send_messages([
                ServiceBusMessage(f"batch-{i}", message_id=f"br-{i}-{stamp}") for i in range(3)
            ])
        with client.get_queue_receiver(br_queue, max_wait_time=10) as br_receiver:
            br_batch = br_receiver.receive_messages(max_message_count=5, max_wait_time=10)
            for br_msg in br_batch:
                br_receiver.complete_message(br_msg)
            br_empty = br_receiver.receive_messages(max_message_count=5, max_wait_time=2)
        br_ok = (
            len(br_batch) == 3
            and [m.message_id for m in br_batch] == [f"br-{i}-{stamp}" for i in range(3)]
            and not br_empty
        )
        check("batch receive", br_ok, "" if br_ok else f"got {len(br_batch)} then {len(br_empty)}")
        http("DELETE", f"{base}/{br_queue}?api-version=2021-05")

        # 29. hierarchical names - '/' inside queue and topic names, the MassTransit
        # topology: a namespaced topic whose subscription auto-forwards into a namespaced queue.
        hn_topic = f"smoke-hier-{stamp}/Contracts.OrderSubmitted"
        hn_queue = f"smoke-hier-{stamp}/order-service"
        http("PUT", f"{base}/{hn_queue}?api-version=2021-05", atom_entry(
            '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>'))
        http("PUT", f"{base}/{hn_topic}?api-version=2021-05", atom_entry(
            '<TopicDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>'))
        http("PUT", f"{base}/{hn_topic}/subscriptions/order-service?api-version=2021-05", atom_entry(
            '<SubscriptionDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">'
            f"<ForwardTo>{hn_queue}</ForwardTo></SubscriptionDescription>"))
        with client.get_topic_sender(hn_topic) as hn_sender:
            hn_sender.send_messages(ServiceBusMessage("nested", message_id=f"hn-{stamp}"))
        with client.get_queue_receiver(hn_queue, max_wait_time=10) as hn_receiver:
            hn_msgs = hn_receiver.receive_messages(max_message_count=1, max_wait_time=10)
            for hn_msg in hn_msgs:
                hn_receiver.complete_message(hn_msg)
        hn_ok = len(hn_msgs) == 1 and hn_msgs[0].message_id == f"hn-{stamp}" and str(hn_msgs[0]) == "nested"
        check("hierarchical names", hn_ok, "" if hn_ok else "no message")
        http("DELETE", f"{base}/{hn_topic}?api-version=2021-05")
        http("DELETE", f"{base}/{hn_queue}?api-version=2021-05")

        # 30. topic runtime props - topic-level runtime info aggregates across the topic's
        # subscriptions instead of reporting zeros (issue #60): one message fanned out to
        # two subscriptions and dead-lettered on one, plus one scheduled publish held at
        # the topic. The Python admin client cannot target a plaintext emulator (see steps
        # 9-12), so the ATOM XML the SDK would parse is asserted directly.
        rt_topic = f"smoke-runtime-{stamp}"
        http("PUT", f"{base}/{rt_topic}?api-version=2021-05", atom_entry(
            '<TopicDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>'))
        for sub in ("s1", "s2"):
            http("PUT", f"{base}/{rt_topic}/subscriptions/{sub}?api-version=2021-05", atom_entry(
                '<SubscriptionDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>'))
        with client.get_topic_sender(rt_topic) as rt_sender:
            rt_sender.send_messages(ServiceBusMessage("counted", message_id=f"rt-{stamp}"))
            rt_sender.schedule_messages(
                ServiceBusMessage("held"), datetime.now(timezone.utc) + timedelta(hours=1))
        with client.get_subscription_receiver(rt_topic, "s1", max_wait_time=10) as rt_receiver:
            rt_msgs = rt_receiver.receive_messages(max_message_count=1, max_wait_time=10)
            if rt_msgs:
                rt_receiver.dead_letter_message(rt_msgs[0], reason="smoke-runtime")
        rt_status, rt_body = http("GET", f"{base}/{rt_topic}?api-version=2021-05")
        rt_size_match = re.search(r"<SizeInBytes>(\d+)</SizeInBytes>", rt_body)
        rt_size = int(rt_size_match.group(1)) if rt_size_match else 0
        rt_ok = (
            len(rt_msgs) == 1
            and rt_status == 200
            and "<SubscriptionCount>2</SubscriptionCount>" in rt_body
            and ":ActiveMessageCount>1<" in rt_body
            and ":DeadLetterMessageCount>1<" in rt_body
            and ":ScheduledMessageCount>1<" in rt_body
            and rt_size > 0
        )
        check("topic runtime props", rt_ok, "" if rt_ok else f"status {rt_status} size {rt_size}")
        http("DELETE", f"{base}/{rt_topic}?api-version=2021-05")

        # 32. many links - one client holds more than 255 links at once (issue #93): the
        # broker used to cap a connection at 255 and fail every further attach with
        # QuotaExceeded. 260 idle receivers attach on one queue, then a send and a receive
        # on a separate probe queue (links 261 and 262) prove the connection still works.
        # The probe gets its own queue because some SDKs leave credit outstanding on a
        # timed-out receive, so a message on the crowded queue could land on any of the 260.
        ml_queue = f"smoke-links-{stamp}"
        ml_probe = f"smoke-links-{stamp}-probe"
        queue_xml = '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>'
        http("PUT", f"{base}/{ml_queue}?api-version=2021-05", atom_entry(queue_xml))
        http("PUT", f"{base}/{ml_probe}?api-version=2021-05", atom_entry(queue_xml))
        ml_receivers = [client.get_queue_receiver(ml_queue, max_wait_time=1) for _ in range(260)]
        ml_errors = []

        def ml_attach(receiver):
            try:
                receiver.__enter__()
                receiver.receive_messages(max_message_count=1, max_wait_time=1)
            except Exception as ex:  # noqa: BLE001 - recorded, reported by the check
                ml_errors.append(type(ex).__name__)

        with ThreadPoolExecutor(max_workers=32) as pool:
            list(pool.map(ml_attach, ml_receivers))
        with client.get_queue_sender(ml_probe) as ml_sender:
            ml_sender.send_messages(ServiceBusMessage("fits", message_id=f"ml-{stamp}"))
        with client.get_queue_receiver(ml_probe, max_wait_time=10) as ml_receiver:
            ml_msgs = ml_receiver.receive_messages(max_message_count=1, max_wait_time=10)
            for ml_msg in ml_msgs:
                ml_receiver.complete_message(ml_msg)
        with ThreadPoolExecutor(max_workers=32) as pool:
            list(pool.map(lambda receiver: receiver.close(), ml_receivers))
        ml_ok = not ml_errors and len(ml_msgs) == 1 and ml_msgs[0].message_id == f"ml-{stamp}"
        check("many links", ml_ok, "" if ml_ok else (ml_errors[0] if ml_errors else "no message"))
        http("DELETE", f"{base}/{ml_queue}?api-version=2021-05")
        http("DELETE", f"{base}/{ml_probe}?api-version=2021-05")

        # 33. idle receiver - a receiver that took one message out of a larger batch and
        # then sits idle still holds link credit. When the unsettled message's lock expires
        # the broker hands it back to that link, and a client with no receive pending
        # settles it as released. Released must not count as a delivery attempt (issue
        # #99): the next receive gets the message with its delivery count up by one (the
        # lock expiry) and nothing is dead-lettered.
        ir_queue = f"smoke-idle-{stamp}"
        http("PUT", f"{base}/{ir_queue}?api-version=2021-05", atom_entry(
            '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">'
            "<LockDuration>PT5S</LockDuration><MaxDeliveryCount>3</MaxDeliveryCount></QueueDescription>"))
        with client.get_queue_sender(ir_queue) as ir_sender:
            ir_sender.send_messages(ServiceBusMessage("wait for me", message_id=f"ir-{stamp}"))
        with client.get_queue_receiver(ir_queue) as ir_receiver:
            ir_first = ir_receiver.receive_messages(max_message_count=10, max_wait_time=5)
            time.sleep(7)
            ir_again = ir_receiver.receive_messages(max_message_count=10, max_wait_time=10)
            for ir_msg in ir_again:
                ir_receiver.complete_message(ir_msg)
        with client.get_queue_receiver(ir_queue, sub_queue=ServiceBusSubQueue.DEAD_LETTER) as ir_dlq:
            ir_dead = ir_dlq.peek_messages(max_message_count=10)
        ir_ok = (len(ir_first) == 1 and len(ir_again) == 1 and ir_again[0].message_id == f"ir-{stamp}"
                 and ir_again[0].delivery_count == ir_first[0].delivery_count + 1 and not ir_dead)
        check("idle receiver", ir_ok, "" if ir_ok else (
            "dead-lettered" if ir_dead else "no redelivery" if not ir_again else "delivery count"))
        http("DELETE", f"{base}/{ir_queue}?api-version=2021-05")

        # 34. long session handler
        ls_queue = f"smoke-long-session-{stamp}"
        http("PUT", f"{base}/{ls_queue}?api-version=2021-05", atom_entry(
            '<QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">'
            "<LockDuration>PT5S</LockDuration><RequiresSession>true</RequiresSession></QueueDescription>"))
        with client.get_queue_sender(ls_queue) as ls_sender:
            ls_sender.send_messages(ServiceBusMessage("slow work", message_id=f"ls-{stamp}", session_id="ls"))
        with client.get_queue_receiver(ls_queue, session_id="ls") as ls_session:
            ls_msg = ls_session.receive_messages(max_message_count=1, max_wait_time=10)[0]
            for _ in range(2):
                time.sleep(3)
                ls_session.session.renew_lock()
            ls_until = ls_msg.raw_amqp_message.annotations[b"x-opt-locked-until"]
            ls_session.complete_message(ls_msg)
            ls_left = ls_session.peek_messages(max_message_count=10)
        ls_ok = ls_msg.message_id == f"ls-{stamp}" and ls_until == 253402300799999 and not ls_left
        check("long session handler", ls_ok, "" if ls_ok else (
            "message still there" if ls_left else f"locked until {ls_until}"))
        http("DELETE", f"{base}/{ls_queue}?api-version=2021-05")

        # 35. like wildcards
        lw_topic = f"smoke-like-{stamp}"
        http("PUT", f"{base}/{lw_topic}?api-version=2021-05", atom_entry(
            '<TopicDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>'))
        http("PUT", f"{base}/{lw_topic}/subscriptions/like?api-version=2021-05", atom_entry(
            '<SubscriptionDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect"/>'))
        http("DELETE", f"{base}/{lw_topic}/subscriptions/like/rules/$Default?api-version=2021-05")
        http("PUT", f"{base}/{lw_topic}/subscriptions/like/rules/wild?api-version=2021-05", atom_entry(
            '<RuleDescription xmlns:i="http://www.w3.org/2001/XMLSchema-instance" '
            'xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">'
            '<Filter i:type="SqlFilter">'
            "<SqlExpression>code LIKE '%a%a%a%a%a%a%a%a%a%a%b'</SqlExpression></Filter></RuleDescription>"))
        with client.get_topic_sender(lw_topic) as lw_sender:
            lw_sender.send_messages(ServiceBusMessage(
                "miss", message_id=f"lw-miss-{stamp}", application_properties={"code": "a" * 200}))
            lw_sender.send_messages(ServiceBusMessage(
                "match", message_id=f"lw-match-{stamp}", application_properties={"code": "a" * 200 + "b"}))
        with client.get_subscription_receiver(lw_topic, "like", max_wait_time=10) as lw_receiver:
            lw_msgs = lw_receiver.receive_messages(max_message_count=1, max_wait_time=10)
            for lw_msg in lw_msgs:
                lw_receiver.complete_message(lw_msg)
        lw_ok = len(lw_msgs) == 1 and lw_msgs[0].message_id == f"lw-match-{stamp}"
        check("like wildcards", lw_ok, "" if lw_ok else (lw_msgs[0].message_id if lw_msgs else "no message"))
        http("DELETE", f"{base}/{lw_topic}?api-version=2021-05")


try:
    run()
except Exception as e:  # noqa: BLE001 - a smoke test reports, it doesn't crash
    check("EXCEPTION", False, str(e)[:300])

print("\n".join(results))
failed = any(r.startswith("FAIL") for r in results)
print("PYTHON SMOKE: FAILED" if failed else "PYTHON SMOKE: ALL PASS")
sys.exit(1 if failed else 0)
