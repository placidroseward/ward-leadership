import test from "node:test";
import assert from "node:assert/strict";
import { currentTexts } from "../src/lib/textQueue.js";

const now = Date.parse("2026-12-26T00:00:00Z");
const appt = (status, outbox, start = "2027-01-03T19:30:00Z") => ({ id: "a", status, start, outbox });
const t = (id, key, kind, sentAt) => ({ id, key, kind, sentAt });
const ids = (a) => currentTexts([a], now).map(x => x.id);

test("a new invite lists every parent with a phone", () => assert.deepEqual(ids(appt("proposed", [t("1", "dad", "invite"), t("2", "mom", "invite")])), ["1", "2"]));
test("rescheduling replaces the old invite", () => assert.deepEqual(ids(appt("proposed", [t("1", "dad", "invite"), t("2", "dad", "invite")])), ["2"]));
test("confirming drops unsent invites", () => assert.deepEqual(ids(appt("confirmed", [t("1", "dad", "invite"), t("2", "dad", "confirm")])), ["2"]));
test("cancelling before a reply leaves no invite to send", () => assert.deepEqual(ids(appt("cancelled", [t("1", "dad", "invite")])), []));
test("cancelling a confirmed interview keeps the cancellation", () => assert.deepEqual(ids(appt("cancelled", [t("1", "dad", "confirm"), t("2", "dad", "cancel")])), ["2"]));
test("nothing for a time that has passed", () => assert.deepEqual(ids(appt("proposed", [t("1", "dad", "invite")], "2026-12-20T19:30:00Z")), []));
