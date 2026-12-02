package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	_ "github.com/mattn/go-sqlite3"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/appstate"
	"go.mau.fi/whatsmeow/proto/waAICommon"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/store/sqlstore"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	waLog "go.mau.fi/whatsmeow/util/log"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"
)

var outputMu sync.Mutex

func emit(v any)      { outputMu.Lock(); defer outputMu.Unlock(); _ = json.NewEncoder(os.Stdout).Encode(v) }
func fatal(err error) { emit(map[string]any{"event": "fatal", "error": err.Error()}); os.Exit(1) }
func known(jid types.JID) bool {
	return jid == types.NewMetaAIJID || jid == types.MuseJID || jid == types.MetaAIJID
}

// Muse only accepts messages encrypted under a per-chat root secret: each
// message names a root message by ID and is keyed from that message's secret.
// The phone creates the root when the user opens the Muse chat and syncs it to
// linked devices through app state; whatsmeow stores a synced root but cannot
// create one. Without it every send fails with "no active WASA root secret".
func museRootPresent(ctx context.Context, cli *whatsmeow.Client) bool {
	id, err := cli.Store.ChatSettings.GetWASARootSecretID(ctx, types.MuseJID)
	return err == nil && id != ""
}

// WA_TRANSPORT_DEBUG=1 traces the shape of bot traffic to stderr (the gateway
// log): addresses, flags and which message fields are set, never their text.
var debug = os.Getenv("WA_TRANSPORT_DEBUG") == "1"

func trace(kind string, info types.MessageInfo, msg *waE2E.Message, extra map[string]any) {
	fields := []string{}
	if msg != nil {
		msg.ProtoReflect().Range(func(fd protoreflect.FieldDescriptor, _ protoreflect.Value) bool {
			fields = append(fields, string(fd.Name()))
			return true
		})
	}
	line := map[string]any{"debug": kind, "id": info.ID, "chat": info.Chat.String(), "sender": info.Sender.String(),
		"from_me": info.IsFromMe, "type": info.Type, "edit": info.Edit, "fields": fields,
		"target": info.MsgMetaInfo.TargetID, "bot_edit": info.MsgBotInfo.EditType, "bot_edit_target": info.MsgBotInfo.EditTargetID}
	if msg != nil {
		if data, err := protojson.Marshal(msg); err == nil {
			var tree any
			if json.Unmarshal(data, &tree) == nil {
				line["shape"] = redact(tree)
			}
		}
	}
	for k, val := range extra {
		line[k] = val
	}
	b, _ := json.Marshal(line)
	fmt.Fprintln(os.Stderr, string(b))
}

var idLike = regexp.MustCompile(`^[0-9A-F]{16,40}$`)

// GraphQL type names in Muse replies (schema, not content).
var typeName = regexp.MustCompile(`^(?:GenAI|XFB|AI|Bot)[A-Za-z]*$`)

// redact keeps a JSON tree's structure but replaces every string by its length.
func redact(v any) any {
	switch t := v.(type) {
	case map[string]any:
		out := map[string]any{}
		for k, val := range t {
			out[k] = redact(val)
			// Muse puts its reply in base64 JSON (unifiedResponse.data): show its shape too.
			if s, ok := val.(string); ok && k == "data" {
				if raw, err := base64.StdEncoding.DecodeString(s); err == nil {
					var inner any
					if json.Unmarshal(raw, &inner) == nil {
						out[k] = map[string]any{"decoded": redact(inner)}
					}
				}
			}
		}
		return out
	case []any:
		out := make([]any, len(t))
		for i, val := range t {
			out[i] = redact(val)
		}
		return out
	case string:
		// Message IDs are kept so replies can be matched to requests by hand.
		if idLike.MatchString(t) || typeName.MatchString(t) {
			return t
		}
		return fmt.Sprintf("<str %d>", len(t))
	default:
		return v
	}
}

func main() {
	syscall.Umask(0077)
	ctx := context.Background()
	state := os.Getenv("WA_STATE_DIR")
	if state == "" {
		fatal(fmt.Errorf("WA_STATE_DIR required"))
	}
	if err := os.MkdirAll(state, 0700); err != nil {
		fatal(err)
	}
	db, err := sqlstore.New(ctx, "sqlite3", "file:"+filepath.Join(state, "whatsapp.db")+"?_foreign_keys=on", waLog.Noop)
	if err != nil {
		fatal(err)
	}
	defer db.Close()
	device, err := db.GetFirstDevice(ctx)
	if err != nil {
		fatal(err)
	}
	cli := whatsmeow.NewClient(device, waLog.Noop)
	store.SetOSInfo("whatsapp-code", [3]uint32{0, 1, 0})
	cli.ManualHistorySyncDownload = true
	var selected types.JID
	// Z30: every bot chat this connection serves (the default bot first in WA_BOT_JID).
	var serving map[types.JID]bool
	var selectedMu sync.RWMutex
	cli.AddEventHandler(func(evt any) {
		switch v := evt.(type) {
		case *events.Connected:
			go func() {
				c, cancel := context.WithTimeout(ctx, 25*time.Second)
				defer cancel()
				bots, err := cli.GetBotListV2(c)
				choices := []string{}
				chosen := types.EmptyJID
				if err == nil {
					for _, b := range bots {
						if known(b.BotJID) {
							choices = append(choices, b.BotJID.String())
							if chosen.IsEmpty() || b.BotJID == types.MuseJID {
								chosen = b.BotJID
							}
						}
					}
				}
				// Z30: WA_BOT_JID can list several bots, comma-separated, to serve their chats
				// over this one connection; the first is the default for commands that name none.
				extra := []types.JID{}
				if override := os.Getenv("WA_BOT_JID"); override != "" {
					for i, s := range strings.Split(override, ",") {
						j, e := types.ParseJID(strings.TrimSpace(s))
						if e != nil || !known(j) {
							emit(map[string]any{"event": "error", "error": "WA_BOT_JID must list known Meta AI addresses"})
							return
						}
						if i == 0 {
							chosen = j
						} else if j != chosen {
							extra = append(extra, j)
						}
					}
				}
				// An extra bot this device cannot use (Muse before its chat has synced) is skipped,
				// so the other chats still work; its instance reports it unavailable.
				usable := extra[:0]
				for _, j := range extra {
					if j == types.MuseJID && !museRootPresent(c, cli) {
						emit(map[string]any{"event": "warning", "error": "Muse needs its chat secret on this device: open the Muse chat once on the phone so it syncs, then restart."})
						continue
					}
					usable = append(usable, j)
				}
				extra = usable
				// Discovery still returns the retired phone-number address on some
				// accounts. Use Meta AI's current bot address unless explicitly overridden.
				if chosen == types.MetaAIJID && os.Getenv("WA_BOT_JID") == "" {
					chosen = types.NewMetaAIJID
				}
				if chosen.IsEmpty() {
					emit(map[string]any{"event": "error", "error": "No supported Meta AI bot discovered. Set WA_BOT_JID explicitly after checking the account.", "bots": choices})
					return
				}
				if chosen == types.MuseJID && !museRootPresent(c, cli) {
					if os.Getenv("WA_BOT_JID") != "" {
						emit(map[string]any{"event": "error", "error": "Muse needs its chat secret on this device: open the Muse chat once on the phone so it syncs, then restart."})
						return
					}
					chosen = types.NewMetaAIJID
				}
				list := []string{chosen.String()}
				selectedMu.Lock()
				selected = chosen
				serving = map[types.JID]bool{chosen: true}
				for _, j := range extra {
					serving[j] = true
					list = append(list, j.String())
				}
				selectedMu.Unlock()
				emit(map[string]any{"event": "ready", "bot": chosen.String(), "bots": choices, "serving": list})
			}()
		case *events.Disconnected:
			selectedMu.Lock()
			selected = types.EmptyJID
			serving = nil
			selectedMu.Unlock()
			emit(map[string]any{"event": "disconnected"})
		case *events.LoggedOut:
			selectedMu.Lock()
			selected = types.EmptyJID
			serving = nil
			selectedMu.Unlock()
			emit(map[string]any{"event": "logged_out"})
		case *events.UndecryptableMessage:
			if debug {
				trace("undecryptable", v.Info, nil, map[string]any{"unavailable": v.IsUnavailable, "unavailable_type": v.UnavailableType, "fail_mode": v.DecryptFailMode})
			}
		case *events.Message:
			selectedMu.RLock()
			bot := selected
			served := serving[v.Info.Sender.ToNonAD()]
			selectedMu.RUnlock()
			if debug && (v.Info.Chat.Server == types.BotServer || v.Info.Sender.Server == types.BotServer || v.Info.Chat.ToNonAD() == bot) {
				trace("message", v.Info, v.Message, nil)
			}
			if bot.IsEmpty() || v.Info.IsFromMe || !served || v.Info.IsGroup {
				return
			}
			data, e := protojson.Marshal(v.Message)
			if e != nil {
				return
			}
			emit(map[string]any{"event": "message", "bot": v.Info.Sender.ToNonAD().String(), "id": v.Info.ID, "target": v.Info.MsgMetaInfo.TargetID, "edit": v.Info.MsgBotInfo.EditType, "edit_target": v.Info.MsgBotInfo.EditTargetID, "message": json.RawMessage(data)})
		}
	})
	if cli.Store.ID == nil {
		qr, err := cli.GetQRChannel(ctx)
		if err != nil {
			fatal(err)
		}
		if err := cli.Connect(); err != nil {
			fatal(err)
		}
		go func() {
			for item := range qr {
				detail := ""
				if item.Error != nil {
					detail = item.Error.Error()
				}
				emit(map[string]any{"event": "pairing", "status": item.Event, "code": item.Code, "error": detail})
			}
		}()
	} else if err := cli.Connect(); err != nil {
		fatal(err)
	}
	defer cli.Disconnect()
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 4096), 32*1024*1024) // a command may carry an image (base64)
	for scanner.Scan() {
		var cmd struct {
			ID      string `json:"id"`
			Prompt  string `json:"prompt"`
			Session string `json:"session"`
			Caps    string `json:"caps"`
			Bot     string `json:"bot"`
			Op      string `json:"op"`
			Image   string `json:"image"` // base64; sent as an image message with the prompt as its caption
			Mime    string `json:"mime"`
		}
		if err := json.Unmarshal(scanner.Bytes(), &cmd); err != nil {
			emit(map[string]any{"event": "error", "error": "Invalid command JSON"})
			continue
		}
		selectedMu.RLock()
		bot := selected
		unserved := false
		if cmd.Bot != "" {
			// Z30: the chat a command names; it must be one this connection serves.
			if j, e := types.ParseJID(cmd.Bot); e == nil && serving[j] {
				bot = j
			} else {
				unserved = !bot.IsEmpty()
			}
		}
		selectedMu.RUnlock()
		if unserved {
			emit(map[string]any{"event": "error", "id": cmd.ID, "error": "This transport does not serve bot " + cmd.Bot + "."})
			continue
		}
		if bot.IsEmpty() || !cli.IsConnected() || !cli.IsLoggedIn() {
			emit(map[string]any{"event": "error", "id": cmd.ID, "error": "WhatsApp is not ready"})
			continue
		}
		// Delete the bot's chat on every device (whatsmeow's delete-chat app-state patch), so the next
		// prompt starts a new chat. The bots keep their memory within a chat across tasks.
		if cmd.Op == "delete_chat" {
			c, cancel := context.WithTimeout(ctx, 40*time.Second)
			err := cli.SendAppState(c, appstate.BuildDeleteChat(bot, time.Now(), nil, true))
			cancel()
			if err != nil {
				emit(map[string]any{"event": "error", "id": cmd.ID, "error": "delete chat: " + err.Error()})
			} else {
				emit(map[string]any{"event": "chat_deleted", "id": cmd.ID, "bot": bot.String()})
			}
			continue
		}
		if cmd.ID == "" || strings.TrimSpace(cmd.Prompt) == "" || len(cmd.Prompt) > 240000 {
			emit(map[string]any{"event": "error", "id": cmd.ID, "error": "Invalid send request"})
			continue
		}
		c, cancel := context.WithTimeout(ctx, 40*time.Second)
		msg := &waE2E.Message{Conversation: proto.String(cmd.Prompt)}
		// An image a tool returned (Claude Code's Read of a PNG, for example): upload it and send it
		// with the prompt as its caption, so the bot answers the prompt with the image in view.
		if cmd.Image != "" {
			data, derr := base64.StdEncoding.DecodeString(cmd.Image)
			var up whatsmeow.UploadResponse
			if derr == nil {
				uc, ucancel := context.WithTimeout(ctx, 90*time.Second)
				up, derr = cli.Upload(uc, data, whatsmeow.MediaImage)
				ucancel()
			}
			if derr != nil {
				cancel()
				emit(map[string]any{"event": "error", "id": cmd.ID, "error": "image upload: " + derr.Error()})
				continue
			}
			mime := cmd.Mime
			if mime == "" {
				mime = "image/png"
			}
			msg = &waE2E.Message{ImageMessage: &waE2E.ImageMessage{
				Caption: proto.String(cmd.Prompt), Mimetype: proto.String(mime),
				URL: proto.String(up.URL), DirectPath: proto.String(up.DirectPath), MediaKey: up.MediaKey,
				FileEncSHA256: up.FileEncSHA256, FileSHA256: up.FileSHA256, FileLength: proto.Uint64(up.FileLength),
			}}
		}
		// Opt-in experiments. Whether the bot honors them is measured, not assumed.
		meta := &waAICommon.BotMetadata{}
		used := false
		if os.Getenv("WA_BOT_MODE") == "think_hard" {
			meta.BotModeSelectionMetadata = &waAICommon.BotModeSelectionMetadata{
				Mode: []waAICommon.BotModeSelectionMetadata_BotUserSelectionMode{waAICommon.BotModeSelectionMetadata_THINK_HARD_MODE},
			}
			used = true
		}
		// A separate conversation for each message, so earlier chat history
		// cannot steer the reply.
		session := ""
		switch os.Getenv("WA_BOT_SESSION") {
		case "random":
			session = cmd.ID
		case "task":
			// One bot session per Claude Code session: a clean start for each
			// task, with the task's own dialogue kept.
			session = cmd.Session
		}
		if session != "" {
			meta.SessionMetadata = &waAICommon.BotSessionMetadata{
				SessionID:     proto.String(session),
				SessionSource: waAICommon.BotSessionSource_USER_INPUT.Enum(),
			}
			used = true
		}
		// Ask for the premium model; replies report which model answered.
		if os.Getenv("WA_BOT_MODEL") == "premium" {
			meta.ModelMetadata = &waAICommon.BotModelMetadata{ModelType: waAICommon.BotModelMetadata_LLAMA_PROD_PREMIUM.Enum()}
			used = true
		}
		// Declare client capabilities by name. Declaring reasoning support routes
		// replies to Meta AI's CLIPPY backend, which codes far better than the
		// LLAMA_PROD default (docs/EVALUATION.md). WA_BOT_CAPS=none turns it off.
		caps := os.Getenv("WA_BOT_CAPS")
		if cmd.Caps != "" {
			// Per-message override, used by the gateway to fall back when the
			// default backend stops answering.
			caps = cmd.Caps
		}
		if caps == "" {
			caps = "RICH_RESPONSE_UR_REASONING"
		}
		if caps != "none" {
			declared := &waAICommon.BotCapabilityMetadata{}
			for _, name := range strings.Split(caps, ",") {
				if v, ok := waAICommon.BotCapabilityMetadata_BotCapabilityType_value[strings.TrimSpace(name)]; ok {
					declared.Capabilities = append(declared.Capabilities, waAICommon.BotCapabilityMetadata_BotCapabilityType(v))
				}
			}
			if len(declared.Capabilities) > 0 {
				meta.CapabilityMetadata = declared
				used = true
			}
		}
		if os.Getenv("WA_BOT_THREAD") == "incognito" {
			meta.BotThreadInfo = &waAICommon.AIThreadInfo{ClientInfo: &waAICommon.AIThreadInfo_AIThreadClientInfo{
				Type: waAICommon.AIThreadInfo_AIThreadClientInfo_INCOGNITO.Enum(),
			}}
			used = true
		}
		if used {
			msg.MessageContextInfo = &waE2E.MessageContextInfo{BotMetadata: meta}
		}
		_, err := cli.SendMessage(c, bot, msg, whatsmeow.SendRequestExtra{ID: cmd.ID})
		cancel()
		if err != nil {
			emit(map[string]any{"event": "error", "id": cmd.ID, "error": err.Error()})
		} else {
			if debug {
				fmt.Fprintf(os.Stderr, "{\"debug\":\"sent\",\"id\":%q}\n", cmd.ID)
			}
			emit(map[string]any{"event": "sent", "id": cmd.ID})
		}
	}
	if err := scanner.Err(); err != nil {
		fatal(err)
	}
}
