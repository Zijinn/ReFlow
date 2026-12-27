package service

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Zijinn/ReFlow/internal/aiprovider"
	"github.com/Zijinn/ReFlow/internal/domain"
	feedcore "github.com/Zijinn/ReFlow/internal/feed"
	"github.com/Zijinn/ReFlow/internal/secretbox"
	"github.com/Zijinn/ReFlow/internal/storage"
	"github.com/google/uuid"
)

var (
	ErrAIPrivacyApprovalRequired = errors.New("remote content privacy approval is required")
	ErrAIProfileDisabled         = errors.New("AI profile is disabled")
	// ErrAIMetadataUnparseable marks a provider answer that carries no usable
	// bibliographic fields; the route maps it to a stable 422.
	ErrAIMetadataUnparseable = errors.New("AI metadata response did not contain usable fields")
)

const (
	maxAIArticleRunes = 60000
	// Abstract excerpt sent with academic tagging. Journal abstracts run a few
	// hundred characters, so this holds a full one without shipping a body.
	maxAIAbstractRunes  = 1500
	maxChatMessageRunes = 4000
	maxChatHistory      = 20
	maxAcademicTags     = 5
	maxAcademicTagRunes = 48

	// Research workspace context limits. A paper chat is capped like the library
	// chat; the daily digest reads the whole workspace, so it takes more papers
	// but a tighter per-paper budget to keep the prompt bounded.
	maxResearchChatPapers   = 20
	maxResearchDigestPapers = 100
	maxResearchNotesRunes   = 600
	maxResearchStageNames   = 6

	// Metadata fill is a small synchronous completion over one pasted
	// reference, so it gets a short raw budget, a hard per-field cap and its
	// own request timeout instead of the job queue.
	maxMetadataFillRunes  = 2000
	maxMetadataFieldRunes = 500
	maxMetadataAuthors    = 30
	metadataFillTimeout   = 60 * time.Second
)

type AISettings struct {
	Temperature *float64 `json:"temperature,omitempty"`
}

type AIProfileInput struct {
	Provider              string
	Name                  string
	Endpoint              string
	Model                 string
	APIKey                string
	Settings              AISettings
	Enabled               *bool
	AllowPrivateNetwork   bool
	RemoteContentApproved bool
	IsDefault             bool
}

type AIProfileUpdate struct {
	Name                  *string
	Endpoint              *string
	Model                 *string
	APIKey                *string
	Settings              *AISettings
	Enabled               *bool
	AllowPrivateNetwork   *bool
	RemoteContentApproved *bool
	IsDefault             *bool
}

type AIOperationPayload struct {
	EntryID     string `json:"entry_id"`
	AIProfileID string `json:"ai_profile_id"`
	Operation   string `json:"operation"`
	Language    string `json:"language"`
	InputHash   string `json:"input_hash"`
}

type AIChatPayload struct {
	EntryID       string   `json:"entry_id"`
	EntryIDs      []string `json:"entry_ids,omitempty"`
	AIProfileID   string   `json:"ai_profile_id"`
	SessionID     string   `json:"session_id"`
	UserMessageID string   `json:"user_message_id"`
}

// AIResearchPayload drives the paper-workspace AI features, which share the
// async job + chat-session plumbing but answer from research papers instead of
// RSS entries. When Digest is true the run produces the daily progress briefing
// and PaperIDs may be empty (the whole workspace is read); otherwise it answers
// the session's last user message against the listed papers.
type AIResearchPayload struct {
	AIProfileID string   `json:"ai_profile_id"`
	SessionID   string   `json:"session_id"`
	PaperIDs    []string `json:"paper_ids,omitempty"`
	Digest      bool     `json:"digest,omitempty"`
	Language    string   `json:"language"`
}

type aiClientFactory func(allowPrivate bool) *http.Client

type AIService struct {
	db            *sql.DB
	box           *secretbox.Box
	clientFactory aiClientFactory
}

func NewAIService(db *sql.DB, box *secretbox.Box) *AIService {
	return newAIService(db, box, func(allowPrivate bool) *http.Client {
		policy := feedcore.DefaultURLPolicy()
		policy.AllowPrivate = allowPrivate
		return aiprovider.SecureHTTPClient(policy)
	})
}

func newAIService(db *sql.DB, box *secretbox.Box, factory aiClientFactory) *AIService {
	return &AIService{db: db, box: box, clientFactory: factory}
}

const magpieEndpoint = "http://127.0.0.1:3425/v1"

func SupportedAIProviders() map[string]string {
	return map[string]string{"openai_compatible": "OpenAI compatible", "ollama": "Ollama", "magpie": "Magpie"}
}

type AIModelsInput struct {
	Provider            string `json:"provider"`
	Endpoint            string `json:"endpoint"`
	APIKey              string `json:"api_key,omitempty"`
	ProfileID           string `json:"profile_id,omitempty"`
	AllowPrivateNetwork bool   `json:"allow_private_network"`
}

func (s *AIService) ListModels(ctx context.Context, input AIModelsInput) ([]string, error) {
	if _, ok := SupportedAIProviders()[input.Provider]; !ok {
		return nil, errors.New("unsupported AI provider")
	}
	if err := validateRemoteTransport(input.Endpoint, input.AllowPrivateNetwork); err != nil {
		return nil, err
	}
	if input.Provider == "magpie" {
		if input.Endpoint != magpieEndpoint || !input.AllowPrivateNetwork {
			return nil, errors.New("Magpie requires its local gateway")
		}
		return aiprovider.ListModels(ctx, "openai_compatible", magpieEndpoint, "magpie-reflow", s.clientFactory(true))
	}
	key := strings.TrimSpace(input.APIKey)
	allowPrivate := input.AllowPrivateNetwork
	if key == "" && input.ProfileID != "" {
		record, err := storage.GetAIProfileRecord(ctx, s.db, domain.DefaultProfileID, input.ProfileID)
		if err != nil {
			return nil, err
		}
		// Compare before URL normalization; never widen a saved key's network scope.
		if record.Profile.Provider != input.Provider || record.Profile.Endpoint != input.Endpoint {
			return nil, errors.New("AI provider and endpoint must match the saved profile")
		}
		key, err = s.decryptAPIKey(record)
		if err != nil {
			return nil, errors.New("saved AI credential unavailable")
		}
		if key != "" {
			allowPrivate = allowPrivate && record.Profile.AllowPrivateNetwork
		}
	}
	return aiprovider.ListModels(ctx, input.Provider, input.Endpoint, key, s.clientFactory(allowPrivate))
}

func (s *AIService) ListProfiles(ctx context.Context) ([]domain.AIProfile, error) {
	return storage.ListAIProfiles(ctx, s.db, domain.DefaultProfileID)
}

func (s *AIService) CreateProfile(ctx context.Context, input AIProfileInput) (domain.AIProfile, error) {
	provider, name, endpoint, model, settingsJSON, err := validateAIProfile(input.Provider, input.Name, input.Endpoint, input.Model, input.Settings)
	if err != nil {
		return domain.AIProfile{}, err
	}
	if err := validateRemoteTransport(endpoint, input.AllowPrivateNetwork); err != nil {
		return domain.AIProfile{}, err
	}
	if s.box == nil {
		return domain.AIProfile{}, errors.New("credential encryption is not configured")
	}
	profileID := uuid.NewString()
	encryptedKey, err := s.encryptAPIKey(profileID, input.APIKey)
	if err != nil {
		return domain.AIProfile{}, err
	}
	enabled := true
	if input.Enabled != nil {
		enabled = *input.Enabled
	}
	return storage.CreateAIProfile(ctx, s.db, storage.CreateAIProfileParams{
		ID: profileID, ProfileID: domain.DefaultProfileID, Provider: provider, Name: name,
		Endpoint: endpoint, Model: model, EncryptedAPIKey: encryptedKey, SettingsJSON: settingsJSON,
		Enabled: enabled, AllowPrivateNetwork: input.AllowPrivateNetwork,
		RemoteContentApproved: input.RemoteContentApproved, IsDefault: input.IsDefault,
	})
}

func (s *AIService) UpdateProfile(ctx context.Context, profileID string, input AIProfileUpdate) (domain.AIProfile, error) {
	record, err := storage.GetAIProfileRecord(ctx, s.db, domain.DefaultProfileID, profileID)
	if err != nil {
		return domain.AIProfile{}, err
	}
	name, endpoint, model := record.Profile.Name, record.Profile.Endpoint, record.Profile.Model
	settings := AISettings{}
	if err := json.Unmarshal([]byte(record.SettingsJSON), &settings); err != nil {
		return domain.AIProfile{}, fmt.Errorf("decode AI settings: %w", err)
	}
	if input.Name != nil {
		name = *input.Name
	}
	if input.Endpoint != nil {
		endpoint = *input.Endpoint
	}
	if input.Model != nil {
		model = *input.Model
	}
	if input.Settings != nil {
		settings = *input.Settings
	}
	_, name, endpoint, model, settingsJSON, err := validateAIProfile(record.Profile.Provider, name, endpoint, model, settings)
	if err != nil {
		return domain.AIProfile{}, err
	}
	allowPrivate := record.Profile.AllowPrivateNetwork
	if input.AllowPrivateNetwork != nil {
		allowPrivate = *input.AllowPrivateNetwork
	}
	if err := validateRemoteTransport(endpoint, allowPrivate); err != nil {
		return domain.AIProfile{}, err
	}
	patch := storage.AIProfilePatch{
		Name: input.Name, Endpoint: input.Endpoint, Model: input.Model, Enabled: input.Enabled,
		AllowPrivateNetwork: input.AllowPrivateNetwork, RemoteContentApproved: input.RemoteContentApproved,
		IsDefault: input.IsDefault,
	}
	if input.Name != nil {
		patch.Name = &name
	}
	if input.Endpoint != nil {
		patch.Endpoint = &endpoint
	}
	if input.Model != nil {
		patch.Model = &model
	}
	if input.Settings != nil {
		patch.SettingsJSON = &settingsJSON
	}
	if input.APIKey != nil {
		patch.EncryptedAPIKey, err = s.encryptAPIKey(profileID, *input.APIKey)
		if err != nil {
			return domain.AIProfile{}, err
		}
		patch.SetEncryptedAPIKey = true
	}
	return storage.UpdateAIProfile(ctx, s.db, domain.DefaultProfileID, profileID, patch)
}

func (s *AIService) DeleteProfile(ctx context.Context, profileID string) error {
	return storage.DeleteAIProfile(ctx, s.db, domain.DefaultProfileID, profileID)
}

func (s *AIService) UsageTotals(ctx context.Context) (domain.AIUsage, error) {
	return storage.GetAIUsageTotals(ctx, s.db, domain.DefaultProfileID)
}

func (s *AIService) PrepareOperation(ctx context.Context, entryID, profileID, operation, language string) (*domain.AIResult, AIOperationPayload, error) {
	record, err := s.resolveProfile(ctx, profileID)
	if err != nil {
		return nil, AIOperationPayload{}, err
	}
	operation, language, err = validateAIOperation(operation, language)
	if err != nil {
		return nil, AIOperationPayload{}, err
	}
	content, err := storage.GetAIEntryContent(ctx, s.db, domain.DefaultProfileID, entryID)
	if err != nil {
		return nil, AIOperationPayload{}, err
	}
	inputHash := aiInputHash(record, operation, language, content)
	if cached, err := storage.GetAIResult(ctx, s.db, domain.DefaultProfileID, entryID, operation, language, inputHash); err == nil {
		if operation == "academic_tags" {
			if err := s.applyAcademicTags(ctx, entryID, cached.ResultText); err != nil {
				return nil, AIOperationPayload{}, err
			}
		}
		return &cached, AIOperationPayload{}, nil
	} else if !errors.Is(err, storage.ErrNotFound) {
		return nil, AIOperationPayload{}, err
	}
	return nil, AIOperationPayload{
		EntryID: entryID, AIProfileID: record.Profile.ID, Operation: operation,
		Language: language, InputHash: inputHash,
	}, nil
}

func (s *AIService) RunOperation(ctx context.Context, jobID string, payload AIOperationPayload) (domain.AIResult, error) {
	record, err := s.resolveProfile(ctx, payload.AIProfileID)
	if err != nil {
		return domain.AIResult{}, err
	}
	content, err := storage.GetAIEntryContent(ctx, s.db, domain.DefaultProfileID, payload.EntryID)
	if err != nil {
		return domain.AIResult{}, err
	}
	inputHash := aiInputHash(record, payload.Operation, payload.Language, content)
	if cached, err := storage.GetAIResult(ctx, s.db, domain.DefaultProfileID, payload.EntryID, payload.Operation, payload.Language, inputHash); err == nil {
		if payload.Operation == "academic_tags" {
			if err := s.applyAcademicTags(ctx, payload.EntryID, cached.ResultText); err != nil {
				return domain.AIResult{}, err
			}
		}
		return cached, nil
	} else if !errors.Is(err, storage.ErrNotFound) {
		return domain.AIResult{}, err
	}
	provider, err := s.provider(record)
	if err != nil {
		return domain.AIResult{}, err
	}
	messages := operationMessages(payload.Operation, payload.Language, content)
	settings, err := decodeAISettings(record.SettingsJSON)
	if err != nil {
		return domain.AIResult{}, err
	}
	response, err := provider.Complete(ctx, aiprovider.Request{Model: record.Profile.Model, Messages: messages, Temperature: settings.Temperature})
	if err != nil {
		_ = storage.MarkAIProfileFailure(context.Background(), s.db, record.Profile.ID, aiprovider.ErrorCode(err), aiprovider.PublicMessage(err))
		return domain.AIResult{}, err
	}
	if payload.Operation == "academic_tags" {
		if _, err := parseAcademicTags(response.Content); err != nil {
			return domain.AIResult{}, err
		}
	}
	usage := domain.AIUsage{InputTokens: response.Usage.InputTokens, OutputTokens: response.Usage.OutputTokens, TotalTokens: response.Usage.TotalTokens}
	result, _, err := storage.SaveAIResultAndUsage(ctx, s.db, storage.SaveAIResultParams{
		ProfileID: domain.DefaultProfileID, AIProfileID: record.Profile.ID, EntryID: payload.EntryID,
		JobID: jobID, Operation: payload.Operation, Language: payload.Language, InputHash: inputHash,
		ResultText: response.Content, Provider: record.Profile.Provider, Model: record.Profile.Model, Usage: usage,
	})
	if err != nil {
		return domain.AIResult{}, err
	}
	if payload.Operation == "academic_tags" {
		if err := s.applyAcademicTags(ctx, payload.EntryID, result.ResultText); err != nil {
			return domain.AIResult{}, err
		}
	}
	_ = storage.MarkAIProfileSuccess(ctx, s.db, record.Profile.ID, time.Now().UTC())
	return result, nil
}

func (s *AIService) applyAcademicTags(ctx context.Context, entryID, raw string) error {
	tags, err := parseAcademicTags(raw)
	if err != nil {
		return err
	}
	return storage.AddEntryTagsByName(ctx, s.db, domain.DefaultProfileID, entryID, tags)
}

func (s *AIService) ListResults(ctx context.Context, entryID string) ([]domain.AIResult, error) {
	return storage.ListAIResults(ctx, s.db, domain.DefaultProfileID, entryID)
}

func (s *AIService) resolveProfile(ctx context.Context, profileID string) (storage.AIProfileRecord, error) {
	var record storage.AIProfileRecord
	var err error
	if profileID == "" {
		record, err = storage.GetDefaultAIProfileRecord(ctx, s.db, domain.DefaultProfileID)
	} else {
		record, err = storage.GetAIProfileRecord(ctx, s.db, domain.DefaultProfileID, profileID)
	}
	if err != nil {
		return storage.AIProfileRecord{}, err
	}
	if !record.Profile.Enabled {
		return storage.AIProfileRecord{}, ErrAIProfileDisabled
	}
	if (record.Profile.Provider == "magpie" || requiresRemoteApproval(record.Profile.Endpoint)) && !record.Profile.RemoteContentApproved {
		return storage.AIProfileRecord{}, ErrAIPrivacyApprovalRequired
	}
	return record, nil
}

func (s *AIService) provider(record storage.AIProfileRecord) (aiprovider.Provider, error) {
	if err := validateRemoteTransport(record.Profile.Endpoint, record.Profile.AllowPrivateNetwork); err != nil {
		return nil, err
	}
	if record.Profile.Provider == "magpie" {
		if record.Profile.Endpoint != magpieEndpoint || !record.Profile.AllowPrivateNetwork {
			return nil, errors.New("Magpie requires its local gateway")
		}
		client := *s.clientFactory(true)
		client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		return aiprovider.New("openai_compatible", magpieEndpoint, record.Profile.Model, "magpie-reflow", &client)
	}
	apiKey, err := s.decryptAPIKey(record)
	if err != nil {
		return nil, err
	}
	return aiprovider.New(record.Profile.Provider, record.Profile.Endpoint, record.Profile.Model, apiKey, s.clientFactory(record.Profile.AllowPrivateNetwork))
}

func (s *AIService) encryptAPIKey(profileID, apiKey string) ([]byte, error) {
	if apiKey == "" {
		return nil, nil
	}
	encrypted, err := s.box.Seal([]byte(apiKey), aiAssociatedData(profileID))
	if err != nil {
		return nil, fmt.Errorf("encrypt AI API key: %w", err)
	}
	return encrypted, nil
}

func (s *AIService) decryptAPIKey(record storage.AIProfileRecord) (string, error) {
	if len(record.EncryptedAPIKey) == 0 {
		return "", nil
	}
	if s.box == nil {
		return "", errors.New("credential encryption is not configured")
	}
	plaintext, err := s.box.Open(record.EncryptedAPIKey, aiAssociatedData(record.Profile.ID))
	if err != nil {
		return "", fmt.Errorf("decrypt AI API key: %w", err)
	}
	return string(plaintext), nil
}

func validateAIProfile(provider, name, endpoint, model string, settings AISettings) (string, string, string, string, string, error) {
	provider = strings.ToLower(strings.TrimSpace(provider))
	labels := SupportedAIProviders()
	label, exists := labels[provider]
	if !exists {
		return "", "", "", "", "", fmt.Errorf("unsupported AI provider %q", provider)
	}
	name = strings.TrimSpace(name)
	if name == "" {
		name = label
	}
	if len(name) > 120 {
		return "", "", "", "", "", errors.New("AI profile name is too long")
	}
	endpoint = strings.TrimRight(strings.TrimSpace(endpoint), "/")
	if provider == "magpie" && endpoint != magpieEndpoint {
		return "", "", "", "", "", errors.New("Magpie requires its local gateway")
	}
	parsed, err := url.Parse(endpoint)
	if err != nil || parsed.Host == "" || parsed.User != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return "", "", "", "", "", errors.New("AI endpoint must be an HTTP or HTTPS URL without embedded credentials")
	}
	model = strings.TrimSpace(model)
	if model == "" || len(model) > 200 {
		return "", "", "", "", "", errors.New("AI model is required and must be at most 200 characters")
	}
	if settings.Temperature != nil && (*settings.Temperature < 0 || *settings.Temperature > 2) {
		return "", "", "", "", "", errors.New("AI temperature must be between 0 and 2")
	}
	settingsBody, err := json.Marshal(settings)
	if err != nil {
		return "", "", "", "", "", err
	}
	return provider, name, endpoint, model, string(settingsBody), nil
}

func validateAIOperation(operation, language string) (string, string, error) {
	operation = strings.ToLower(strings.TrimSpace(operation))
	switch operation {
	case "summary", "title_translation", "translation", "key_points", "academic_tags":
	default:
		return "", "", errors.New("AI operation must be summary, title_translation, translation, key_points, or academic_tags")
	}
	language = strings.TrimSpace(language)
	if language == "" {
		language = "auto"
	}
	if len(language) > 40 {
		return "", "", errors.New("AI language is too long")
	}
	if (operation == "translation" || operation == "title_translation") && language == "auto" {
		return "", "", errors.New("translation requires a target language")
	}
	return operation, language, nil
}

func decodeAISettings(raw string) (AISettings, error) {
	var settings AISettings
	if err := json.Unmarshal([]byte(raw), &settings); err != nil {
		return AISettings{}, fmt.Errorf("decode AI settings: %w", err)
	}
	return settings, nil
}

func aiInputHash(record storage.AIProfileRecord, operation, language string, content storage.AIEntryContent) string {
	canonicalURL, articleContent := content.CanonicalURL, truncateRunes(content.Content, maxAIArticleRunes)
	switch operation {
	case "title_translation":
		canonicalURL, articleContent = "", ""
	case "academic_tags":
		// Keyed on the same excerpt the envelope sends, so cached tags are
		// reused only when the abstract is unchanged.
		canonicalURL, articleContent = "", truncateRunes(content.Content, maxAIAbstractRunes)
	}
	value := strings.Join([]string{record.Profile.ID, record.Profile.Provider, record.Profile.Endpoint,
		record.Profile.Model, record.SettingsJSON, operation, language, content.Title, canonicalURL,
		articleContent}, "\x00")
	digest := sha256.Sum256([]byte(value))
	return hex.EncodeToString(digest[:])
}

func parseAcademicTags(raw string) ([]string, error) {
	value := strings.TrimSpace(raw)
	if strings.HasPrefix(value, "```") {
		lines := strings.Split(value, "\n")
		if len(lines) >= 3 && strings.HasPrefix(lines[0], "```") && strings.TrimSpace(lines[len(lines)-1]) == "```" {
			value = strings.TrimSpace(strings.Join(lines[1:len(lines)-1], "\n"))
		}
	}
	var tags []string
	if err := json.Unmarshal([]byte(value), &tags); err != nil {
		var object struct {
			Tags []string `json:"tags"`
		}
		if objectErr := json.Unmarshal([]byte(value), &object); objectErr != nil {
			return nil, errors.New("AI academic tags must be a JSON array of strings")
		}
		tags = object.Tags
	}
	cleaned := make([]string, 0, len(tags))
	seen := make(map[string]struct{}, len(tags))
	for _, rawTag := range tags {
		tag := strings.TrimSpace(strings.Trim(rawTag, "#\"'"))
		key := strings.ToLower(tag)
		if tag == "" || utf8.RuneCountInString(tag) > maxAcademicTagRunes {
			continue
		}
		if _, duplicate := seen[key]; duplicate {
			continue
		}
		seen[key] = struct{}{}
		cleaned = append(cleaned, tag)
		if len(cleaned) == maxAcademicTags {
			break
		}
	}
	if len(cleaned) == 0 {
		return nil, errors.New("AI academic tags response did not contain usable tags")
	}
	return cleaned, nil
}

func aiAssociatedData(profileID string) []byte { return []byte("reflow:ai-profile:" + profileID) }

func requiresRemoteApproval(endpoint string) bool {
	parsed, err := url.Parse(endpoint)
	if err != nil {
		return true
	}
	host := strings.Trim(parsed.Hostname(), "[]")
	if strings.EqualFold(host, "localhost") {
		return false
	}
	ip := net.ParseIP(host)
	return ip == nil || !ip.IsLoopback()
}

func truncateRunes(value string, limit int) string {
	if limit <= 0 || utf8.RuneCountInString(value) <= limit {
		return value
	}
	runes := []rune(value)
	return string(runes[:limit])
}
