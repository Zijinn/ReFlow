package domain

import (
	"net/url"
	"regexp"
	"strings"
)

// Only accept an article's own DOI link. A URL mentioned in an abstract, a
// redirect parameter or a citation may belong to another paper.
var (
	journalDOI         = regexp.MustCompile(`(?i)^10\.[0-9]{4,9}/[^[:space:]?#]+$`)
	openAlexSourcePath = regexp.MustCompile(`^/openalex/S[0-9]+/?$`)
)

func ArticleDOI(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.User != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return ""
	}
	var path string
	switch strings.ToLower(u.Hostname()) {
	case "doi.org", "dx.doi.org", "www.doi.org":
		path = strings.TrimPrefix(u.Path, "/")
	case "link.springer.com":
		if !strings.HasPrefix(u.Path, "/article/") {
			return ""
		}
		path = strings.TrimPrefix(u.Path, "/article/")
	default:
		return ""
	}
	if !journalDOI.MatchString(path) {
		return ""
	}
	return strings.ToLower(path)
}

// A bridge is not itself an academic publisher. Only match its verifiable
// source/route, never the user's folder name or arbitrary URL substrings.
func isJournalSource(u *url.URL) bool {
	if u.User != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return false
	}
	switch strings.ToLower(u.Hostname()) {
	case "rsshub.app", "rsshub.rssforever.com":
		return openAlexSourcePath.MatchString(u.Path)
	case "ideas.repec.org":
		return strings.HasPrefix(u.Path, "/s/") && strings.HasSuffix(u.Path, ".html")
	case "aisel.aisnet.org":
		return u.Path == "/misq/recent.rss" || strings.TrimSuffix(u.Path, "/") == "/misq"
	case "econtheory.org", "www.econtheory.org":
		return u.Path == "/ojs/rss/article.rss"
	case "sage.cnpereading.com":
		return strings.HasPrefix(u.Path, "/toc/")
	}
	return false
}
