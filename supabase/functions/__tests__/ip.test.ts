/**
 * IP literal parsing and public-address classification.
 *
 * The signup location lookup gates external provider calls on these helpers.
 * These cases pin canonical IPv4/IPv6 forms, compressed and embedded IPv6,
 * malformed inputs and each non-public range so a regression is visible in
 * one table rather than through a network stub.
 */

import { assert, assertEquals } from "@std/assert";
import { classifyIp, isPublicIp, parseIPv4, parseIPv6 } from "../_shared/ip.ts";

Deno.test("ip: parseIPv4 accepts canonical dotted quads and rejects malformed forms", () => {
  assertEquals(parseIPv4("0.0.0.0"), [0, 0, 0, 0]);
  assertEquals(parseIPv4("255.255.255.255"), [255, 255, 255, 255]);
  assertEquals(parseIPv4("8.8.8.8"), [8, 8, 8, 8]);
  const malformed = [
    "",
    "1.2.3",
    "1.2.3.4.5",
    "256.1.1.1",
    "01.2.3.4",
    "1.2.3.04",
    "1.2.3.-1",
    "1.2.3.4 ",
    " 1.2.3.4",
    "1.2.3.4:80",
    "a.b.c.d",
  ];
  for (const value of malformed) {
    assertEquals(parseIPv4(value), null, `expected ${value} to be invalid`);
  }
});

Deno.test("ip: parseIPv6 handles compression and IPv4 embedding and rejects malformed forms", () => {
  assertEquals(parseIPv6("::"), [0, 0, 0, 0, 0, 0, 0, 0]);
  assertEquals(parseIPv6("::1"), [0, 0, 0, 0, 0, 0, 0, 1]);
  assertEquals(
    parseIPv6("2001:db8::1"),
    [0x2001, 0x0db8, 0, 0, 0, 0, 0, 1],
  );
  assertEquals(
    parseIPv6("1:2:3:4:5:6:7:8"),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  assertEquals(
    parseIPv6("::ffff:192.0.2.128"),
    [0, 0, 0, 0, 0, 0xffff, 0xc000, 0x0280],
  );
  assertEquals(
    parseIPv6("1:2:3:4:5:6:1.2.3.4"),
    [1, 2, 3, 4, 5, 6, 0x0102, 0x0304],
  );
  const malformed = [
    "",
    "1:2:3",
    "1:2:3:4:5:6:7",
    "1:2:3:4:5:6:7:8:9",
    "1::2::3",
    "1:2:3:4:5:6:7:8::",
    "::::",
    ":::",
    "2001:db8:::1",
    "fe80::1%eth0",
    "[::1]",
    "1:2:3:4:5:6:7:gggg",
    "::ffff:999.1.1.1",
    "::ffff:192.168.01.1",
    "1:2:3:4:5:6:7:8 ",
    "12345::",
  ];
  for (const value of malformed) {
    assertEquals(parseIPv6(value), null, `expected ${value} to be invalid`);
  }
});

Deno.test("ip: classifies public and non-public addresses", () => {
  const nonPublic = [
    "0.0.0.0",
    "0.255.255.255",
    "10.0.0.1",
    "100.64.0.1",
    "100.127.255.255",
    "127.0.0.1",
    "127.255.255.255",
    "169.254.1.1",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.1",
    "192.0.2.1",
    "192.31.196.1",
    "192.52.193.1",
    "192.88.99.1",
    "192.168.1.1",
    "192.175.48.1",
    "198.18.0.1",
    "198.19.255.255",
    "198.51.100.23",
    "203.0.113.10",
    "224.0.0.1",
    "239.255.255.255",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "100::1",
    "2001::1",
    "2001:2::1",
    "2001:db8::1",
    "2001:db8:ffff::1",
    "3fff::1",
    "3fff:0fff::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fec0::1",
    "ff02::1",
    "::ffff:10.0.0.1",
    "::ffff:127.0.0.1",
    "::ffff:192.168.1.1",
    "::10.0.0.1",
    "64:ff9b::10.0.0.1",
  ];
  for (const value of nonPublic) {
    assert(!isPublicIp(value), `expected ${value} to be non-public`);
    assertEquals(classifyIp(value), "non_public", value);
  }

  const publicIps = [
    "1.1.1.1",
    "8.8.8.8",
    "8.8.4.4",
    "93.184.216.34",
    "2001:4860:4860::8888",
    "2606:4700:4700::1111",
    "::ffff:8.8.8.8",
    "64:ff9b::8.8.8.8",
  ];
  for (const value of publicIps) {
    assert(isPublicIp(value), `expected ${value} to be public`);
    assertEquals(classifyIp(value), "public", value);
  }

  assertEquals(classifyIp(""), "missing");
  assertEquals(classifyIp("not-an-ip"), "invalid");
  assertEquals(classifyIp("1:2:3"), "invalid");
  assert(!isPublicIp("not-an-ip"));
});
