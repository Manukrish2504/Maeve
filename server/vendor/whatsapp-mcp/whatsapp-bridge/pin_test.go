package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"testing"
)

// The webhook client talks only to the certificate it was pinned to.
func TestWebhookPin(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	defer srv.Close()
	sum := sha256.Sum256(srv.Certificate().RawSubjectPublicKeyInfo)
	post := func() error {
		resp, err := webhookClient.Post(srv.URL, "application/json", bytes.NewReader([]byte("{}")))
		if err == nil {
			resp.Body.Close()
		}
		return err
	}
	defer func(old string) { webhookSPKI = old }(webhookSPKI)

	webhookSPKI = base64.StdEncoding.EncodeToString(sum[:])
	if err := post(); err != nil {
		t.Fatalf("pinned certificate refused: %v", err)
	}
	webhookClient.CloseIdleConnections()
	webhookSPKI = base64.StdEncoding.EncodeToString(make([]byte, 32))
	if err := post(); err == nil {
		t.Fatal("a certificate with another key was accepted")
	}
}
