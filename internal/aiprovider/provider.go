package aiprovider

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	feedcore "github.com/Zijinn/ReFlow/internal/feed"
)

type Message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type Request struct {
	Model       string
	Messages    []Message
	Temperature *float64
}

type Usage struct {
	InputTokens  int `json:"input_tokens"`
	OutputTokens int `json:"output_tokens"`
	TotalTokens  int `json:"total_tokens"`
}

type Response struct {
	Content string
	Usage   Usage
}

type Provider interface {
	Complete(ctx context.Context, request Request) (Response, error)
}

type Error struct {
	Code       string
	StatusCode int
	Retryable  bool
	Err        error
}

func (e *Error) Error() string {
	if e.StatusCode > 0 {
		return fmt.Sprintf("%s (HTTP %d): %v", e.Code, e.StatusCode, e.Err)
	}
	return fmt.Sprintf("%s: %v", e.Code, e.Err)
}

func (e *Error) Unwrap() error { return e.Err }

func ErrorCode(err error) string {
	var providerError *Error
	if errors.As(err, &providerError) {
		return providerError.Code
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return "cancelled"
	}
	return "ai_failed"
}

func Retryable(err error) bool {
	var providerError *Error
	return errors.As(err, &providerError) && providerError.Retryable
}

// PublicMessage returns a stable explanation without the provider response body.
// The body may contain internal prompts, request IDs, or data from a private
// endpoint reached through the private-network opt-in.
func PublicMessage(err error) string {
	var providerError *Error
	if !errors.As(err, &providerError) {
		return "AI request failed"
	}
	switch providerError.Code {
	case "authentication_error":
		return "The AI provider rejected the API key."
	case "rate_limited":
		return "The AI provider rate limit was reached."
	case "network_error":
		return "The AI provider could not be reached."
	case "invalid_response":
		return "The AI provider returned an invalid response."
	case "http_error":
		if providerError.StatusCode > 0 {
			return fmt.Sprintf("The AI provider returned HTTP %d.", providerError.StatusCode)
		}
		return "The AI provider returned an error."
	default:
		return "AI request failed"
	}
}

func New(provider, endpoint, model, apiKey string, client *http.Client) (Provider, error) {
	provider = strings.ToLower(strings.TrimSpace(provider))
	endpoint = strings.TrimRight(strings.TrimSpace(endpoint), "/")
	parsed, err := url.Parse(endpoint)
	if err != nil || parsed.Host == "" || parsed.User != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return nil, errors.New("AI endpoint must be an HTTP or HTTPS URL without embedded credentials")
	}
	if strings.TrimSpace(model) == "" {
		return nil, errors.New("AI model is required")
	}
	if client == nil {
		client = &http.Client{Timeout: 90 * time.Second}
	}
	base := baseClient{endpoint: endpoint, model: strings.TrimSpace(model), apiKey: strings.TrimSpace(apiKey), http: client}
	switch provider {
	case "openai_compatible":
		return &openAIProvider{baseClient: base}, nil
	case "ollama":
		return &ollamaProvider{baseClient: base}, nil
	default:
		return nil, fmt.Errorf("unsupported AI provider %q", provider)
	}
}

func SecureHTTPClient(policy feedcore.URLPolicy) *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.DialContext = policy.DialContext
	transport.ResponseHeaderTimeout = 20 * time.Second
	return &http.Client{
		Timeout:   90 * time.Second,
		Transport: transport,
		CheckRedirect: func(request *http.Request, via []*http.Request) error {
			if len(via) >= 8 {
				return errors.New("too many redirects")
			}
			return policy.Validate(request.Context(), request.URL)
		},
	}
}

func providerHTTPError(status int, cause error) error {
	failure := &Error{Code: "http_error", StatusCode: status, Retryable: status >= 500, Err: cause}
	switch status {
	case http.StatusUnauthorized, http.StatusForbidden:
		failure.Code = "authentication_error"
	case http.StatusTooManyRequests:
		failure.Code, failure.Retryable = "rate_limited", true
	}
	return failure
}

const maxModelListBytes = 2 << 20

func ListModels(ctx context.Context, provider, endpoint, apiKey string, client *http.Client) ([]string, error) {
	target, err := modelsEndpoint(provider, endpoint)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, errors.New("invalid AI endpoint")
	}
	req.Header.Set("Accept", "application/json")
	if apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+apiKey)
	}
	if client == nil {
		client = SecureHTTPClient(feedcore.DefaultURLPolicy())
	}
	// Even a same-host redirect could send the key to a different service.
	lookup := *client
	lookup.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := lookup.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, context.DeadlineExceeded
		}
		return nil, &Error{Code: "network_error", Err: errors.New("model lookup failed")}
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, providerHTTPError(resp.StatusCode, errors.New("model lookup rejected"))
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxModelListBytes+1))
	if errors.Is(err, context.DeadlineExceeded) {
		return nil, context.DeadlineExceeded
	}
	invalid := &Error{Code: "invalid_response", Err: errors.New("invalid model list")}
	if err != nil || len(body) > maxModelListBytes {
		return nil, invalid
	}
	return parseModelList(body, provider, apiKey, invalid)
}

func modelsEndpoint(provider, endpoint string) (string, error) {
	base, err := url.Parse(strings.TrimSpace(endpoint))
	if err != nil || base.Hostname() == "" || base.User != nil || (base.Scheme != "http" && base.Scheme != "https") || base.RawQuery != "" || base.ForceQuery || base.Fragment != "" {
		return "", errors.New("AI models require an HTTP or HTTPS base URL without credentials, query or fragment")
	}
	path := strings.TrimRight(base.EscapedPath(), "/")
	base.Path, base.RawPath = "", ""
	var target string
	switch provider {
	case "openai_compatible":
		target = base.String() + strings.TrimSuffix(path, "/chat/completions") + "/models"
	case "ollama":
		target = base.String() + strings.TrimSuffix(path, "/api/chat") + "/api/tags"
	default:
		return "", errors.New("unsupported AI provider")
	}

	return target, nil
}

func parseModelList(body []byte, provider, apiKey string, invalid error) ([]string, error) {
	var result struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
		Models []struct {
			Name  string `json:"name"`
			Model string `json:"model"`
		} `json:"models"`
	}
	if json.Unmarshal(body, &result) != nil || (provider == "openai_compatible" && result.Data == nil) || (provider == "ollama" && result.Models == nil) {
		return nil, invalid
	}
	items := make([]string, 0)
	seen := make(map[string]bool)
	add := func(name string) {
		name = strings.TrimSpace(name)
		if name != "" && !seen[name] && (apiKey == "" || !strings.Contains(name, apiKey)) {
			seen[name] = true
			items = append(items, name)
		}
	}
	if provider == "openai_compatible" {
		for _, m := range result.Data {
			add(m.ID)
		}
	} else {
		for _, m := range result.Models {
			if strings.TrimSpace(m.Name) == "" {
				add(m.Model)
			} else {
				add(m.Name)
			}
		}
	}
	return items, nil
}

type baseClient struct {
	endpoint string
	model    string
	apiKey   string
	http     *http.Client
}

func (c baseClient) postJSON(ctx context.Context, route string, requestBody, responseBody any) error {
	body, err := json.Marshal(requestBody)
	if err != nil {
		return fmt.Errorf("encode AI request: %w", err)
	}
	target := c.endpoint
	if route != "" && !strings.HasSuffix(target, route) {
		target += route
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, target, bytes.NewReader(body))
	if err != nil {
		return err
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("Content-Type", "application/json")
	if c.apiKey != "" {
		request.Header.Set("Authorization", "Bearer "+c.apiKey)
	}
	response, err := c.http.Do(request)
	if err != nil {
		return &Error{Code: "network_error", Retryable: !errors.Is(err, context.Canceled), Err: err}
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		message, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
		cause := errors.New(strings.TrimSpace(string(message)))
		if cause.Error() == "" {
			cause = errors.New(http.StatusText(response.StatusCode))
		}
		return providerHTTPError(response.StatusCode, cause)
	}
	decoder := json.NewDecoder(io.LimitReader(response.Body, 10<<20))
	if err := decoder.Decode(responseBody); err != nil {
		return &Error{Code: "invalid_response", Err: err}
	}
	return nil
}
