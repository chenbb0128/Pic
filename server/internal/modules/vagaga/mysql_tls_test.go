package vagaga

import (
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestPaidanDatabaseRejectsUnusableCertificatePin(t *testing.T) {
	for _, tc := range []struct{ pin, mode string }{
		{"bad", "true"}, {strings.Repeat("ab", 32), "preferred"},
	} {
		t.Setenv("PAIDAN_MYSQL_TLS_CERT_SHA256", tc.pin)
		db, err := OpenDatabase("test@tcp(localhost:3306)/test?tls=" + tc.mode)
		if err == nil {
			db.Close()
			t.Fatal("accepted an invalid pin or optional TLS")
		}
	}
}

func TestPaidanDatabaseChecksPinnedPeer(t *testing.T) {
	server := httptest.NewTLSServer(nil)
	defer server.Close()
	leaf := server.Certificate()
	state := tls.ConnectionState{PeerCertificates: []*x509.Certificate{leaf}}
	settings, err := pinnedDatabaseTLS(fmt.Sprintf("%x", sha256.Sum256(leaf.Raw)))
	if err != nil || settings.VerifyConnection(state) != nil {
		t.Fatal("valid pinned peer was rejected", err)
	}
	wrong, err := pinnedDatabaseTLS(strings.Repeat("ab", 32))
	if err != nil || wrong.VerifyConnection(state) == nil {
		t.Fatal("wrong peer was accepted", err)
	}
	expired := *leaf
	expired.NotAfter = time.Now().Add(-time.Hour)
	if settings.VerifyConnection(tls.ConnectionState{PeerCertificates: []*x509.Certificate{&expired}}) == nil {
		t.Fatal("expired certificate accepted")
	}
}
