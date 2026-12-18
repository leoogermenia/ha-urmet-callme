import { test } from "node:test";
import assert from "node:assert/strict";
import { scrub } from "./logger.js";

test("scrub masks e-mail addresses, SIP ids and place ids but not the host or the message", () => {
  const out = scrub("starting: email=leonardo@example.it; From: <sip:650198F595A637@sip.urmet.com>;tag=1 URMV697E1A26C809F576-1");
  assert.match(out, /email=\[email:[0-9a-f]{4}\];/);
  assert.match(out, /<sip:\[id:[0-9a-f]{4}\]@sip\.urmet\.com>/);
  assert.match(out, /\[place:[0-9a-f]{4}\]/);
  assert.ok(!/leonardo|650198|URMV697/.test(out));
});

test("scrub: the same value always gets the same tag", () => {
  const a = scrub("a@b.it a@b.it c@d.it").split(" ");
  assert.equal(a[0], a[1]);
  assert.notEqual(a[0], a[2]);
});

test("scrub masks push tokens, digest credentials and instance uuids", () => {
  const out = scrub(
    'Contact: <sip:x@1.2.3.4:5;pn-tok=AAA:BBB;pn-prid=CCC;app-id=123;pn-param=9;transport=tls>;+sip.instance="<urn:uuid:28b0a5ca-0818-684e-9bf3-4e2f367980cc>"\nProxy-Authorization: Digest username="u", response="r"',
  );
  assert.ok(!/AAA|BBB|CCC|28b0a5ca|Digest|response/.test(out));
  assert.match(out, /pn-tok=\[redacted\]/);
  assert.match(out, /Proxy-Authorization: \[redacted\]/);
});

test("scrub masks public IPs, keeps LAN addresses and version numbers", () => {
  const out = scrub("received=93.42.97.81 192.168.20.86 10.132.0.45 172.30.32.1 go2rtc 1.9.14 belle-sip/1.6.1 fw 1.4.0-34 999.1.1.1");
  assert.match(out, /received=\[ip:[0-9a-f]{4}\]/);
  assert.ok(out.includes("192.168.20.86") && out.includes("10.132.0.45") && out.includes("172.30.32.1"));
  assert.ok(out.includes("1.9.14") && out.includes("1.6.1") && out.includes("1.4.0-34"));
});

test("scrub hides the partial password in the account line", () => {
  assert.equal(scrub("SIP account = cfw260216114352 (pw 95***A1) realm sip.urmet.com"), scrub("SIP account = cfw260216114352 (pw ZZ***ZZ) realm sip.urmet.com"));
  assert.ok(scrub("(pw 95***A1)").includes("(pw ***)"));
});

test("scrub masks ids glued to an underscore, as in the talk FIFO path", () => {
  const out = scrub("/tmp/urmet_talk_URMV697E1A26C809F576_1.pcm");
  assert.ok(!out.includes("URMV697E1A26C809F576"));
});
