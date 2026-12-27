import test from "node:test";
import assert from "node:assert/strict";
import { textHref, callHref, isMacComputer } from "../src/lib/phoneLinks.js";

const mac = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15", maxTouchPoints: 0 };
const ipad = { ...mac, maxTouchPoints: 5 };
const iphone = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", maxTouchPoints: 5 };
const windows = { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", maxTouchPoints: 0 };

test("a Mac opens Messages, not FaceTime", () => {
  assert.ok(isMacComputer(mac));
  for (const p of ["(801) 555-0100", "1-801-555-0100", "+1 801 555 0100"]) assert.equal(textHref(p, "Hi", mac), "imessage:+18015550100");
});
test("iPhone and iPad keep the sms link with the message filled in", () => {
  for (const nav of [iphone, ipad]) assert.equal(textHref("801-555-0100", "Hi & bye", nav), "sms:8015550100?&body=Hi%20%26%20bye");
  assert.equal(textHref("801-555-0100", "", iphone), "sms:8015550100");
});
test("call links", () => assert.equal(callHref("(801) 555-0100"), "tel:8015550100"));
test("Windows gets the standard sms link", () => assert.equal(textHref("801-555-0100", "Hi & bye", windows), "sms:8015550100?body=Hi%20%26%20bye"));
