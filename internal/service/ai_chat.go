package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Zijinn/ReFlow/internal/aiprovider"
	"github.com/Zijinn/ReFlow/internal/domain"
	"github.com/Zijinn/ReFlow/internal/storage"
)

func (s *AIService) PrepareChat(ctx context.Context, entryID, profileID, sessionID, message string) (domain.AIChatSession, AIChatPayload, error) {
	record, err := s.resolveProfile(ctx, profileID)
	if err != nil {
		return domain.AIChatSession{}, AIChatPayload{}, err
	}
	if _, err := storage.GetAIEntryContent(ctx, s.db, domain.DefaultProfileID, entryID); err != nil {
		return domain.AIChatSession{}, AIChatPayload{}, err
	}

	session, userID, err := s.saveQuestion(ctx, record.Profile.ID, sessionID, entryID, "article", message)
	if err != nil {
		return domain.AIChatSession{}, AIChatPayload{}, err
	}
	return session, AIChatPayload{EntryID: entryID, AIProfileID: record.Profile.ID, SessionID: session.ID, UserMessageID: userID}, nil
}

func (s *AIService) PrepareLibraryChat(ctx context.Context, entryIDs []string, profileID, sessionID, message string) (domain.AIChatSession, AIChatPayload, error) {
	record, err := s.resolveProfile(ctx, profileID)
	if err != nil {
		return domain.AIChatSession{}, AIChatPayload{}, err
	}

	cleaned := chatIDs(entryIDs, 20)
	if len(cleaned) == 0 {
		return domain.AIChatSession{}, AIChatPayload{}, errors.New("at least one library entry is required")
	}
	for _, id := range cleaned {
		if _, err := storage.GetAIEntryContent(ctx, s.db, domain.DefaultProfileID, id); err != nil {
			return domain.AIChatSession{}, AIChatPayload{}, err
		}
	}
	session, userID, err := s.saveQuestion(ctx, record.Profile.ID, sessionID, "", "library", message)
	if err != nil {
		return domain.AIChatSession{}, AIChatPayload{}, err
	}
	return session, AIChatPayload{EntryIDs: cleaned, AIProfileID: record.Profile.ID, SessionID: session.ID, UserMessageID: userID}, nil
}

// PreparePaperChat validates a question against the research paper workspace.
// It mirrors PrepareLibraryChat but resolves every ID through
// storage.GetResearchPaper, so it answers from real paper state rather than RSS
// entries and structurally cannot accept an article list.
func (s *AIService) PreparePaperChat(ctx context.Context, paperIDs []string, profileID, sessionID, message string) (domain.AIChatSession, AIResearchPayload, error) {
	record, err := s.resolveProfile(ctx, profileID)
	if err != nil {
		return domain.AIChatSession{}, AIResearchPayload{}, err
	}

	cleaned := chatIDs(paperIDs, maxResearchChatPapers)
	if len(cleaned) == 0 {
		return domain.AIChatSession{}, AIResearchPayload{}, errors.New("at least one research paper is required")
	}
	for _, id := range cleaned {
		if _, err := storage.GetResearchPaper(ctx, s.db, domain.DefaultProfileID, id); err != nil {
			return domain.AIChatSession{}, AIResearchPayload{}, err
		}
	}
	session, _, err := s.saveQuestion(ctx, record.Profile.ID, sessionID, "", "paper workspace", message)
	if err != nil {
		return domain.AIChatSession{}, AIResearchPayload{}, err
	}
	return session, AIResearchPayload{AIProfileID: record.Profile.ID, SessionID: session.ID, PaperIDs: cleaned}, nil
}

func chatIDs(ids []string, limit int) []string {
	clean := make([]string, 0, min(limit, len(ids)))
	seen := make(map[string]bool, cap(clean))
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" || seen[id] {
			continue
		}
		clean = append(clean, id)
		seen[id] = true
		if len(clean) == limit {
			break
		}
	}
	return clean
}

// Each public entry point verifies its own object type. Only after that do
// they share message validation, profile binding and persistence.
func (s *AIService) saveQuestion(ctx context.Context, profileID, sessionID, entryID, subject, message string) (domain.AIChatSession, string, error) {
	message = strings.TrimSpace(message)
	if message == "" {
		return domain.AIChatSession{}, "", errors.New("chat message is required")
	}
	if utf8.RuneCountInString(message) > maxChatMessageRunes {
		return domain.AIChatSession{}, "", fmt.Errorf("chat message exceeds %d characters", maxChatMessageRunes)
	}
	var session domain.AIChatSession
	var err error
	if sessionID == "" {
		session, err = storage.CreateAIChatSession(ctx, s.db, domain.DefaultProfileID, profileID, entryID, truncateRunes(message, 80))
	} else {
		session, err = storage.GetAIChatSession(ctx, s.db, domain.DefaultProfileID, sessionID)
		if err == nil && !matchesChatTarget(session, profileID, entryID) {
			return domain.AIChatSession{}, "", fmt.Errorf("chat session does not match the %s and AI profile", subject)
		}
	}
	if err != nil {
		return domain.AIChatSession{}, "", err
	}
	user, err := storage.AddAIChatMessage(ctx, s.db, session.ID, "user", message, "completed", "", nil, nil)
	if err != nil {
		return domain.AIChatSession{}, "", err
	}
	session.Messages = append(session.Messages, user)
	return session, user.ID, nil
}

func matchesChatTarget(session domain.AIChatSession, profileID, entryID string) bool {
	if session.AIProfileID == nil || *session.AIProfileID != profileID {
		return false
	}
	if session.EntryID == nil {
		return entryID == ""
	}
	return entryID != "" && *session.EntryID == entryID
}

// PrepareDigest builds a one-shot daily progress briefing over the whole
// research workspace. It opens a fresh chat session (no user turn) so the
// assistant answer is read back through the existing getAIChat contract.
func (s *AIService) PrepareDigest(ctx context.Context, profileID, language string) (domain.AIChatSession, AIResearchPayload, error) {
	record, err := s.resolveProfile(ctx, profileID)
	if err != nil {
		return domain.AIChatSession{}, AIResearchPayload{}, err
	}
	language = strings.TrimSpace(language)
	if language == "" {
		language = "auto"
	}
	if len(language) > 40 {
		return domain.AIChatSession{}, AIResearchPayload{}, errors.New("AI language is too long")
	}
	papers, err := s.listAllResearchPapers(ctx)
	if err != nil {
		return domain.AIChatSession{}, AIResearchPayload{}, err
	}
	if len(papers) == 0 {
		return domain.AIChatSession{}, AIResearchPayload{}, errors.New("no research papers to summarize")
	}
	session, err := storage.CreateAIChatSession(ctx, s.db, domain.DefaultProfileID, record.Profile.ID, "", "Daily progress digest")
	if err != nil {
		return domain.AIChatSession{}, AIResearchPayload{}, err
	}
	return session, AIResearchPayload{AIProfileID: record.Profile.ID, SessionID: session.ID, Digest: true, Language: language}, nil
}

func (s *AIService) listAllResearchPapers(ctx context.Context) ([]domain.ResearchPaper, error) {
	papers := make([]domain.ResearchPaper, 0, maxResearchDigestPapers)
	for _, kind := range []string{domain.ResearchKindResearch, domain.ResearchKindSubmitted, domain.ResearchKindPublished} {
		items, err := storage.ListResearchPapers(ctx, s.db, domain.DefaultProfileID, kind)
		if err != nil {
			return nil, err
		}
		papers = append(papers, items...)
		if len(papers) >= maxResearchDigestPapers {
			break
		}
	}
	if len(papers) > maxResearchDigestPapers {
		papers = papers[:maxResearchDigestPapers]
	}
	return papers, nil
}

// researchTagNames maps tag ids to the labels the user chose, so the paper
// envelope can carry a readable <tag> instead of an opaque id.
func (s *AIService) researchTagNames(ctx context.Context) (map[string]string, error) {
	tags, err := storage.ListResearchTags(ctx, s.db, domain.DefaultProfileID)
	if err != nil {
		return nil, err
	}
	names := make(map[string]string, len(tags))
	for _, tag := range tags {
		names[tag.ID] = tag.Name
	}
	return names, nil
}

func (s *AIService) RunChat(ctx context.Context, jobID string, payload AIChatPayload) (domain.AIChatSession, error) {
	exists, err := storage.AIChatAssistantExistsForJob(ctx, s.db, jobID)
	if err != nil {
		return domain.AIChatSession{}, err
	}
	if exists {
		return storage.GetAIChatSession(ctx, s.db, domain.DefaultProfileID, payload.SessionID)
	}
	record, err := s.resolveProfile(ctx, payload.AIProfileID)
	if err != nil {
		return domain.AIChatSession{}, err
	}
	session, err := storage.GetAIChatSession(ctx, s.db, domain.DefaultProfileID, payload.SessionID)
	if err != nil {
		return domain.AIChatSession{}, err
	}
	var messages []aiprovider.Message
	if payload.EntryID != "" {
		content, contentErr := storage.GetAIEntryContent(ctx, s.db, domain.DefaultProfileID, payload.EntryID)
		if contentErr != nil {
			return domain.AIChatSession{}, contentErr
		}
		if session.EntryID == nil || *session.EntryID != payload.EntryID {
			return domain.AIChatSession{}, errors.New("chat session article mismatch")
		}
		messages = chatMessages(content, session.Messages)
	} else {
		if session.EntryID != nil {
			return domain.AIChatSession{}, errors.New("chat session library mismatch")
		}
		contents := make([]storage.AIEntryContent, 0, len(payload.EntryIDs))
		for _, entryID := range payload.EntryIDs {
			content, contentErr := storage.GetAIEntryContent(ctx, s.db, domain.DefaultProfileID, entryID)
			if contentErr != nil {
				return domain.AIChatSession{}, contentErr
			}
			contents = append(contents, content)
		}
		messages = libraryChatMessages(contents, session.Messages)
	}
	return s.completeChat(ctx, record, payload.EntryID, payload.SessionID, jobID, messages)
}

// RunResearch answers a paper-workspace job: either a question about the
// selected papers or the daily progress digest. It reuses the chat-session
// storage and the ai.chat read path, so the client polls getJob then
// getAIChat exactly as it does for article and library chats.
func (s *AIService) RunResearch(ctx context.Context, jobID string, payload AIResearchPayload) (domain.AIChatSession, error) {
	exists, err := storage.AIChatAssistantExistsForJob(ctx, s.db, jobID)
	if err != nil {
		return domain.AIChatSession{}, err
	}
	if exists {
		return storage.GetAIChatSession(ctx, s.db, domain.DefaultProfileID, payload.SessionID)
	}
	record, err := s.resolveProfile(ctx, payload.AIProfileID)
	if err != nil {
		return domain.AIChatSession{}, err
	}
	session, err := storage.GetAIChatSession(ctx, s.db, domain.DefaultProfileID, payload.SessionID)
	if err != nil {
		return domain.AIChatSession{}, err
	}
	if session.EntryID != nil {
		return domain.AIChatSession{}, errors.New("research chat session does not target the paper workspace")
	}
	papers, err := s.loadResearchPapers(ctx, payload.PaperIDs)
	if err != nil {
		return domain.AIChatSession{}, err
	}
	if len(papers) == 0 {
		return domain.AIChatSession{}, errors.New("no research papers to summarize")
	}
	var messages []aiprovider.Message
	tagNames, err := s.researchTagNames(ctx)
	if err != nil {
		return domain.AIChatSession{}, err
	}
	if payload.Digest {
		messages = researchDigestMessages(papers, tagNames, payload.Language)
	} else {
		messages = researchChatMessages(papers, tagNames, session.Messages)
	}
	return s.completeChat(ctx, record, "", payload.SessionID, jobID, messages)
}

// loadResearchPapers reads the papers a research job should reason over: the
// listed IDs when present (paper chat), otherwise the whole workspace (digest).
func (s *AIService) loadResearchPapers(ctx context.Context, paperIDs []string) ([]domain.ResearchPaper, error) {
	if len(paperIDs) == 0 {
		return s.listAllResearchPapers(ctx)
	}
	seen := make(map[string]struct{}, len(paperIDs))
	papers := make([]domain.ResearchPaper, 0, len(paperIDs))
	for _, raw := range paperIDs {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		paper, err := storage.GetResearchPaper(ctx, s.db, domain.DefaultProfileID, id)
		if err != nil {
			return nil, err
		}
		papers = append(papers, paper)
		if len(papers) == maxResearchChatPapers {
			break
		}
	}
	return papers, nil
}

func (s *AIService) GetChat(ctx context.Context, sessionID string) (domain.AIChatSession, error) {
	return storage.GetAIChatSession(ctx, s.db, domain.DefaultProfileID, sessionID)
}

func (s *AIService) completeChat(ctx context.Context, record storage.AIProfileRecord, entryID, sessionID, jobID string, messages []aiprovider.Message) (domain.AIChatSession, error) {
	settings, err := decodeAISettings(record.SettingsJSON)
	if err != nil {
		return domain.AIChatSession{}, err
	}
	provider, err := s.provider(record)
	if err != nil {
		return domain.AIChatSession{}, err
	}
	response, err := provider.Complete(ctx, aiprovider.Request{Model: record.Profile.Model, Messages: messages, Temperature: settings.Temperature})
	if err != nil {
		_ = storage.MarkAIProfileFailure(context.Background(), s.db, record.Profile.ID, aiprovider.ErrorCode(err), aiprovider.PublicMessage(err))
		return domain.AIChatSession{}, err
	}
	usage := domain.AIUsage{InputTokens: response.Usage.InputTokens, OutputTokens: response.Usage.OutputTokens, TotalTokens: response.Usage.TotalTokens}
	if _, err := storage.SaveAIChatAssistantAndUsage(ctx, s.db, domain.DefaultProfileID, record.Profile.ID,
		entryID, sessionID, jobID, record.Profile.Provider, record.Profile.Model, response.Content, usage); err != nil {
		return domain.AIChatSession{}, err
	}
	_ = storage.MarkAIProfileSuccess(ctx, s.db, record.Profile.ID, time.Now().UTC())
	return storage.GetAIChatSession(ctx, s.db, domain.DefaultProfileID, sessionID)
}
