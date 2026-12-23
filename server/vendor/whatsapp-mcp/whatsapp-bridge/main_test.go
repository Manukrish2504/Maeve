package main

// Maeve patch tests: the webhook reaches an HTTPS endpoint with a self-signed certificate (Core's loopback TLS), and the
// content markers for stickers, voice notes, image-only messages and reactions.

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	waProto "go.mau.fi/whatsmeow/binary/proto"
	waCommon "go.mau.fi/whatsmeow/proto/waCommon"
	"google.golang.org/protobuf/proto"
)

func TestWebhookOverSelfSignedTLS(t *testing.T) {
	got := make(chan InboundEvent, 1)
	var secret, ctype string
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		secret, ctype = r.Header.Get("X-Maeve-Secret"), r.Header.Get("Content-Type")
		body, _ := io.ReadAll(r.Body)
		var ev InboundEvent
		_ = json.Unmarshal(body, &ev)
		w.WriteHeader(http.StatusNoContent)
		got <- ev
	}))
	defer srv.Close()
	webhookURL, webhookSecret = srv.URL+"/api/channels/whatsapp/inbound", "s3cret"
	defer func() { webhookURL, webhookSecret = "", "" }()

	postWebhook(InboundEvent{ID: "M1", ChatJID: "123@lid", ChatName: "Leela", Sender: "123", Content: "[sticker: 😢]", MediaType: "sticker"})
	select {
	case ev := <-got:
		if secret != "s3cret" || ctype != "application/json" {
			t.Fatalf("headers: secret=%q content-type=%q", secret, ctype)
		}
		if ev.ID != "M1" || ev.ChatJID != "123@lid" || ev.ChatName != "Leela" || ev.MediaType != "sticker" || ev.Content != "[sticker: 😢]" {
			t.Fatalf("body: %+v", ev)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("webhook never arrived over TLS")
	}
}

func TestDescribeContentMarkers(t *testing.T) {
	storeDir = t.TempDir()
	store, err := NewMessageStore()
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	_ = store.StoreChat("1@s.whatsapp.net", "x", time.Now())
	_ = store.StoreMessage("T1", "1@s.whatsapp.net", "1", "see you   at\nseven", time.Now(), false, "", "", "", nil, nil, nil, 0)

	cases := []struct {
		name string
		msg  *waProto.Message
		want string
	}{
		{"text", &waProto.Message{Conversation: proto.String("hi")}, "hi"},
		{"static sticker", &waProto.Message{StickerMessage: &waProto.StickerMessage{}}, "[sticker]"},
		{"animated sticker with metadata", &waProto.Message{StickerMessage: &waProto.StickerMessage{IsAnimated: proto.Bool(true), Emojis: proto.String("😢"), AccessibilityLabel: proto.String("crying cat")}}, "[animated sticker: 😢 crying cat]"},
		{"voice note", &waProto.Message{AudioMessage: &waProto.AudioMessage{PTT: proto.Bool(true), Seconds: proto.Uint32(7)}}, "[voice note, 7s]"},
		{"audio file", &waProto.Message{AudioMessage: &waProto.AudioMessage{Seconds: proto.Uint32(65)}}, "[audio, 65s]"},
		{"image only", &waProto.Message{ImageMessage: &waProto.ImageMessage{}}, "[image]"},
		{"image caption", &waProto.Message{ImageMessage: &waProto.ImageMessage{Caption: proto.String("look")}}, "look"},
		{"reaction", &waProto.Message{ReactionMessage: &waProto.ReactionMessage{Key: &waCommon.MessageKey{ID: proto.String("T1")}, Text: proto.String("❤️")}}, "[reacted ❤️ to: see you at seven]"},
		{"reaction unknown target", &waProto.Message{ReactionMessage: &waProto.ReactionMessage{Key: &waCommon.MessageKey{ID: proto.String("nope")}, Text: proto.String("👍")}}, "[reacted 👍 to: a message]"},
		{"reaction removed", &waProto.Message{ReactionMessage: &waProto.ReactionMessage{Key: &waCommon.MessageKey{ID: proto.String("T1")}, Text: proto.String("")}}, ""},
	}
	for _, c := range cases {
		if got := describeContent(store, c.msg); got != c.want {
			t.Errorf("%s: got %q want %q", c.name, got, c.want)
		}
	}
	if mt, fn, u, _, _, _, _ := extractMediaInfo(&waProto.Message{StickerMessage: &waProto.StickerMessage{DirectPath: proto.String("/v/t62/x.enc")}}); mt != "sticker" || fn != "sticker.webp" || u != "https://mmg.whatsapp.net/v/t62/x.enc" {
		t.Errorf("sticker media info: %q %q %q", mt, fn, u)
	}
	// the query is the CDN signature: dropping it made every media download a 403
	if p := extractDirectPathFromURL("https://mmg.whatsapp.net/o1/v/t24/f2/m234/AQN?ccb=9-4&oh=sig&oe=69&_nc_sid=5e03e0&mms3=true"); p != "/o1/v/t24/f2/m234/AQN?ccb=9-4&oh=sig&oe=69&_nc_sid=5e03e0&mms3=true" {
		t.Errorf("direct path: %q", p)
	}
}

// TestWebhookAgainstCore: the bridge's own webhook client against a running Maeve Core (its self-signed loopback certificate and per-boot
// secret). Runs only when MAEVE_E2E_WEBHOOK / MAEVE_E2E_SECRET point at a temp Core; Core answers 204 to an authenticated event.
func TestWebhookAgainstCore(t *testing.T) {
	url, secret := os.Getenv("MAEVE_E2E_WEBHOOK"), os.Getenv("MAEVE_E2E_SECRET")
	if url == "" {
		t.Skip("MAEVE_E2E_WEBHOOK not set")
	}
	post := func(s string) int {
		body, _ := json.Marshal(InboundEvent{ID: "E2E-1", ChatJID: "207700000000123@lid", Sender: "207700000000123", Content: "[sticker]", MediaType: "sticker", Timestamp: time.Now().UTC().Format(time.RFC3339Nano)})
		req, _ := http.NewRequest(http.MethodPost, url, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Maeve-Secret", s)
		resp, err := webhookClient.Do(req)
		if err != nil {
			t.Fatalf("POST over TLS failed: %v", err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	if code := post(secret); code != http.StatusNoContent {
		t.Fatalf("Core answered %d, want 204", code)
	}
	if code := post("wrong"); code != http.StatusUnauthorized {
		t.Fatalf("wrong secret: Core answered %d, want 401", code)
	}
}
