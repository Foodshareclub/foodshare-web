# TLS PQC Key Exchange — Verification & Fallback Policy (RFC 10024 groups)

**Status:** verified 2026-12-18 (probe run twice, stable). Card `t_33d7c77c`.
**Scope:** client-facing FoodShare endpoints. Both terminate TLS at the Cloudflare
edge (proxied records + Cloudflare Tunnel); origins behind the tunnels serve plain
HTTP, so the estate has no origin-side TLS configuration surface for key exchange —
negotiation is Cloudflare-managed and was measured, not configured.

## Measured state

Method: Go `crypto/tls` probe (Go 1.27.3, stdlib only, source at the bottom).
Each curve set is a fresh TLS 1.2/1.3 connection. Offering **only**
X25519MLKEM768 (RFC 10024 group 4588 / 0x11EC) is the decisive test: with no other
group offered, a successful handshake means the edge negotiated the hybrid
post-quantum group — there was nothing else to pick.

Result 2026-12-18 — all successful handshakes: TLS 1.3, `TLS_AES_128_GCM_SHA256`,
ALPN `h2`, edge cert CN=`foodshare.club` (issuer WE1, not after 2027-03-01):

| Host                 | mlkem-only | x25519-only | p384-only | p256-only | go-default |
| -------------------- | ---------- | ----------- | --------- | --------- | ---------- |
| `api.foodshare.club` | **OK**     | OK          | OK        | OK        | OK         |
| `foodshare.club`     | **OK**     | OK          | OK        | OK        | OK         |
| `www.foodshare.club` | **OK**     | OK          | OK        | OK        | OK         |
| `web.foodshare.club` | FAIL       | FAIL        | FAIL      | FAIL      | FAIL       |

- `web.foodshare.club` fails every group: stale A record (130.61.130.172, :443 TLS
  dead) — the DNS re-point is operator-gated, tracked on card `t_b06a1b28`. The app's
  web hostname is `foodshare.club` (hardcoded in the iOS app); `web.foodshare.club`
  is out of PQC scope until that flip lands.
- Client coverage: Chrome/Edge 131+, Firefox 132+, and Safari 26+ offer
  X25519MLKEM768 by default; older clients fall back to classical ECDHE — measured
  working on all three hosts above.

## Fallback policy

1. **Client-facing leg (Cloudflare edge):** hybrid X25519MLKEM768 first, classical
   fallback. Vendor-managed — no estate config exists or is needed. Re-measure with
   the probe after any Cloudflare account/zone change.
2. **Any endpoint where we control TLS ourselves** (future non-tunneled or
   direct-origin services): preference order
   `X25519MLKEM768 → P-384 → X25519 → P-256`.
   Rationale: Mozilla's current guidance keeps X25519MLKEM768 first and promotes
   **P-384 over X25519/P-256** where hybrid is unavailable (P-384 works even on
   TLS 1.2-only servers); inside the hybrid, X25519 remains the recommended
   classical partner (Chrome, Edge, and Firefox all). nginx on OpenSSL ≥ 3.5:
   `ssl_ecdh_curve X25519MLKEM768:secp384r1:X25519:prime256v1;`
3. **App clients:** iOS/Android ride the platform TLS stack; current platforms
   negotiate the hybrid, older stacks fall back to X25519/P-256 (measured working).

## Re-measurement

Save the probe below as `main.go` in an empty directory, `go mod init pqc-probe`,
then `go run .` (stdlib only, Go ≥ 1.24). Expect `OK` for every host except
`web.foodshare.club` until `t_b06a1b28` lands.

```go
// pqc-probe: measures TLS key-exchange negotiation on FoodShare endpoints.
// A handshake that offers ONLY X25519MLKEM768 and succeeds proves the server
// negotiated the hybrid post-quantum group (there was no other group to pick).
package main

import (
	"crypto/tls"
	"fmt"
	"net"
	"os"
	"strings"
	"time"
)

type probe struct {
	name   string
	curves []tls.CurveID
}

func tlsVerName(v uint16) string {
	switch v {
	case tls.VersionTLS13:
		return "TLS1.3"
	case tls.VersionTLS12:
		return "TLS1.2"
	case tls.VersionTLS11:
		return "TLS1.1"
	default:
		return fmt.Sprintf("0x%04x", v)
	}
}

func run(host string, p probe) string {
	cfg := &tls.Config{
		ServerName:       host,
		MinVersion:       tls.VersionTLS12,
		MaxVersion:       tls.VersionTLS13,
		CurvePreferences: p.curves,
		NextProtos:       []string{"h2", "http/1.1"},
	}
	d := &net.Dialer{Timeout: 10 * time.Second}
	start := time.Now()
	conn, err := tls.DialWithDialer(d, "tcp", host+":443", cfg)
	if err != nil {
		return fmt.Sprintf("%-14s FAIL  %-60v", p.name, strings.ReplaceAll(err.Error(), "\n", " "))
	}
	defer conn.Close()
	st := conn.ConnectionState()
	certs := ""
	if len(st.PeerCertificates) > 0 {
		c := st.PeerCertificates[0]
		iss := ""
		if len(c.Issuer.CommonName) > 0 {
			iss = c.Issuer.CommonName
		} else {
			for _, o := range c.Issuer.Organization {
				iss = o
				break
			}
		}
		certs = fmt.Sprintf("cert=%s issuer=%q notafter=%s", c.Subject.CommonName, iss, c.NotAfter.Format("2006-01-02"))
	}
	return fmt.Sprintf("%-14s OK    %-7s cipher=%-25s alpn=%-8s %s rtt=%s",
		p.name, tlsVerName(st.Version), tls.CipherSuiteName(st.CipherSuite), st.NegotiatedProtocol, certs, time.Since(start).Round(time.Millisecond))
}

func main() {
	hosts := []string{
		"api.foodshare.club",
		"foodshare.club",
		"www.foodshare.club",
		"web.foodshare.club",
	}
	probes := []probe{
		{"mlkem-only", []tls.CurveID{tls.X25519MLKEM768}},
		{"x25519-only", []tls.CurveID{tls.X25519}},
		{"p384-only", []tls.CurveID{tls.CurveP384}},
		{"p256-only", []tls.CurveID{tls.CurveP256}},
		{"go-default", nil},
	}
	exit := 0
	for _, h := range hosts {
		fmt.Printf("== %s ==\n", h)
		for _, p := range probes {
			line := run(h, p)
			fmt.Println(line)
			if strings.Contains(line, "FAIL") && h != "web.foodshare.club" {
				exit = 1
			}
		}
	}
	os.Exit(exit)
}
```

## References

- RFC 10024 — Post-Quantum Traditional (PQ/T) Hybrid Key Agreement Mechanisms for
  TLS 1.3 (Aug 2026): X25519MLKEM768 = 4588 (0x11EC), SecP256r1MLKEM768 = 4587,
  SecP384r1MLKEM1024 = 4589. <https://www.rfc-editor.org/rfc/rfc10024.html>
- Mozilla — Accelerating Mozilla's post-quantum cryptography transition (P-384
  promoted over X25519/P-256 where hybrid is unavailable):
  <https://blog.mozilla.org/en/mozilla/post-quantum-transition/>
- Same dir: `CLOUDFLARE-TUNNEL-OUTAGE-RUNBOOK.md`, `CLOUDFLARE-TUNNEL-FAILOVER-RUNBOOK.md`
